// Segurança da associação: concorrência, reutilização, expiração, tentativas repetidas e exposição do segredo.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createClaimableDevice,
  cleanupTestUser, cleanupTestDevice, cleanupAuditLogs,
  httpRequest, registerVehicle, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import {
  generateClaimCode, normalizeClaimCode, hashClaimCode, claimCodeMatches,
} from "../../src/lib/claim-code.js";

const STAMP = Date.now();
const TS = String(STAMP).slice(-8);
const suffix = (name: string) => `dcs-${name}-${STAMP}`;
const email = (name: string) => `test-${suffix(name)}@sentrix-test.local`;
const serials: string[] = [];
const serial = (name: string) => {
  const value = `SX-${name}-${TS}`;
  serials.push(value);
  return value;
};
const plate = (name: string) => `C${name}${TS.slice(-5)}`;

let tokenA: string;
let tokenB: string;
let tokenLimited: string;
const userIds: number[] = [];

before(async () => {
  await startServer();
  for (const [name, assign] of [
    ["a", (t: string) => (tokenA = t)],
    ["b", (t: string) => (tokenB = t)],
    ["limited", (t: string) => (tokenLimited = t)],
  ] as const) {
    const user = await createActiveTestUser(suffix(name));
    userIds.push(user.id);
    assign(generateToken(user.id));
  }
});

after(async () => {
  for (const value of serials) await cleanupTestDevice(value).catch(() => {});
  await cleanupAuditLogs({ userIds });
  for (const name of ["a", "b", "limited"]) await cleanupTestUser(email(name));
  await stopServer();
});

function claim(token: string, body: Record<string, unknown>) {
  return registerVehicle({
      headers: authHeader(token),
    body: { brand: "Ford", model: "Focus", ...body },
  });
}

describe("Código de associação", () => {
  test("S01: gera códigos com 80 bits, sem repetição e tolerantes a erros de escrita", () => {
    const code = generateClaimCode();
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    assert.notEqual(code, generateClaimCode());
    assert.equal(normalizeClaimCode(code.toLowerCase().replace(/-/g, " ")), code.replace(/-/g, ""));
    assert.equal(normalizeClaimCode("curto"), null);
  });

  test("S02: a comparação aceita o código correto e recusa os outros", () => {
    const normalized = normalizeClaimCode(generateClaimCode())!;
    const hash = hashClaimCode(normalized);
    assert.equal(claimCodeMatches(normalized, hash), true);
    assert.equal(claimCodeMatches(normalizeClaimCode(generateClaimCode())!, hash), false);
  });

  test("S03: o segredo nunca fica em texto simples na base de dados", async () => {
    const device = await createClaimableDevice(serial("HASH"));
    const row = await testPrisma.device.findUnique({ where: { serial: device.serial } });
    assert.ok(row?.claimCodeHash);
    assert.ok(!row.claimCodeHash.includes(device.code.replace(/-/g, "")));
    assert.match(row.claimCodeHash, /^[0-9a-f]{64}$/);
  });
});

describe("Associação", () => {
  test("S04: dois utilizadores em simultâneo: só um fica com o dispositivo", async () => {
    const device = await createClaimableDevice(serial("RACE"));
    const results = await Promise.all([
      claim(tokenA, { plate: plate("RA"), deviceSerial: device.serial, claimCode: device.code }),
      claim(tokenB, { plate: plate("RB"), deviceSerial: device.serial, claimCode: device.code }),
    ]);

    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409]);

    const row = await testPrisma.device.findUnique({ where: { serial: device.serial } });
    const winner = results.find((r) => r.status === 201)!.body as { vehicle: { id: number } };
    assert.equal(row?.vehicleId, winner.vehicle.id);

    const created = await testPrisma.vehicle.count({ where: { plate: { in: [plate("RA"), plate("RB")] } } });
    assert.equal(created, 1, "o pedido perdedor não pode deixar veículo órfão");
  });

  test("S05: matrícula repetida não gasta o código", async () => {
    const first = await createClaimableDevice(serial("PLA"));
    const second = await createClaimableDevice(serial("PLB"));
    const samePlate = plate("PL");

    assert.equal((await claim(tokenA, { plate: samePlate, deviceSerial: first.serial, claimCode: first.code })).status, 201);

    const conflict = await claim(tokenA, { plate: samePlate, deviceSerial: second.serial, claimCode: second.code });
    assert.equal(conflict.status, 409);
    assert.equal((conflict.body as { code: string }).code, "PLATE_TAKEN");

    const row = await testPrisma.device.findUnique({ where: { serial: second.serial } });
    assert.equal(row?.claimCodeUsedAt, null);
    assert.equal(row?.vehicleId, null);

    assert.equal((await claim(tokenA, { plate: plate("PM"), deviceSerial: second.serial, claimCode: second.code })).status, 201);
  });

  test("S06: código expirado é recusado", async () => {
    const device = await createClaimableDevice(serial("EXP"), { expiresAt: new Date(Date.now() - 1000) });
    const res = await claim(tokenA, { plate: plate("EX"), deviceSerial: device.serial, claimCode: device.code });
    assert.equal(res.status, 403);
    assert.equal((res.body as { code: string }).code, "CLAIM_EXPIRED");
  });

  test("S07: dispositivo libertado não volta a aceitar um código já utilizado", async () => {
    const device = await createClaimableDevice(serial("USED"));
    const created = await claim(tokenA, { plate: plate("US"), deviceSerial: device.serial, claimCode: device.code });
    assert.equal(created.status, 201);

    await testPrisma.device.update({ where: { serial: device.serial }, data: { vehicleId: null } });

    const reused = await claim(tokenB, { plate: plate("UT"), deviceSerial: device.serial, claimCode: device.code });
    assert.equal(reused.status, 409);
    assert.equal((reused.body as { code: string }).code, "CLAIM_USED");
  });

  test("S08: dispositivo sem código emitido não pode ser associado", async () => {
    const value = serial("NOCODE");
    await testPrisma.device.create({ data: { serial: value } });
    const res = await claim(tokenA, { plate: plate("NC"), deviceSerial: value, claimCode: generateClaimCode() });
    assert.equal(res.status, 403);
  });

  test("S09: as respostas e a auditoria não contêm o segredo nem o hash", async () => {
    const device = await createClaimableDevice(serial("LEAK"));
    const created = await claim(tokenA, { plate: plate("LK"), deviceSerial: device.serial, claimCode: device.code });
    const list = await httpRequest({ method: "GET", path: "/api/vehicles", headers: authHeader(tokenA) });
    const id = (created.body as { vehicle: { id: number } }).vehicle.id;
    const detail = await httpRequest({ method: "GET", path: `/api/vehicles/${id}`, headers: authHeader(tokenA) });

    const audit = await testPrisma.auditLog.findMany({ where: { userId: { in: userIds } } });
    const row = await testPrisma.device.findUnique({ where: { serial: device.serial } });

    for (const text of [
      JSON.stringify(created.body),
      JSON.stringify(list.body),
      JSON.stringify(detail.body),
      JSON.stringify(audit),
    ]) {
      assert.ok(!text.includes(device.code), "não pode conter o código");
      assert.ok(!text.includes(device.code.replace(/-/g, "")), "não pode conter o código normalizado");
      assert.ok(!text.includes(row!.claimCodeHash!), "não pode conter o hash");
      assert.ok(!text.includes("claimCodeHash"), "não pode expor o campo");
    }
  });

  test("S10: tentativas falhadas e sucesso ficam na auditoria", async () => {
    const device = await createClaimableDevice(serial("AUD"));
    await claim(tokenB, { plate: plate("AU"), deviceSerial: device.serial, claimCode: generateClaimCode() });

    const failures = await testPrisma.auditLog.findMany({
      where: { action: "DEVICE_CLAIM", outcome: "CLAIM_INVALID", userId: { in: userIds } },
    });
    assert.ok(failures.some((row) => (row.metadata as { serial?: string })?.serial === device.serial));

    const success = await testPrisma.auditLog.count({ where: { action: "DEVICE_CLAIM", outcome: "OK", userId: { in: userIds } } });
    assert.ok(success >= 1);
  });

  test("S11: após 10 tentativas falhadas o utilizador fica temporariamente bloqueado", async () => {
    const device = await createClaimableDevice(serial("RATE"));
    let status = 0;
    for (let attempt = 0; attempt < 11; attempt++) {
      const res = await httpRequest({
        method: "POST",
        path: "/api/devices/claim/validate",
        headers: authHeader(tokenLimited),
        body: { deviceSerial: device.serial, claimCode: generateClaimCode() },
      });
      status = res.status;
      if (attempt < 10) assert.equal(status, 403, `tentativa ${attempt + 1}`);
    }
    assert.equal(status, 429);

    const correct = await httpRequest({
      method: "POST",
      path: "/api/devices/claim/validate",
      headers: authHeader(tokenLimited),
      body: { deviceSerial: device.serial, claimCode: device.code },
    });
    assert.equal(correct.status, 429, "o bloqueio aplica-se ao utilizador");

    const other = await httpRequest({
      method: "POST",
      path: "/api/devices/claim/validate",
      headers: authHeader(tokenA),
      body: { deviceSerial: device.serial, claimCode: device.code },
    });
    assert.equal(other.status, 200, "o bloqueio de um utilizador não prejudica o verdadeiro dono");
  });
});
