// Integration tests for:
//   POST /api/devices/claim/validate
//   POST /api/vehicles  (associação com número de série e código secreto)
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createClaimableDevice, createTestDevice, createTestVehicle,
  cleanupTestUser, cleanupTestDevice, cleanupAuditLogs,
  httpRequest, registerVehicle, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";

const SUFFIX = "vdr-" + Date.now();
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;
const WRONG_CODE = "0000-0000-0000-0000";

const TS = String(Date.now()).slice(-8);
const S_FREE = `SX-FREE-${TS}`;
const S_TAKEN = `SX-TAKEN-${TS}`;

let token: string;
let userId: number;
let freeCode: string;

before(async () => {
  await startServer();
  const user = await createActiveTestUser(SUFFIX);
  token = generateToken(user.id);
  userId = user.id;

  freeCode = (await createClaimableDevice(S_FREE)).code;

  const vehicle = await createTestVehicle(user.id, SUFFIX + "-taken");
  await createTestDevice(vehicle.id, S_TAKEN);
});

after(async () => {
  await cleanupTestDevice(S_FREE).catch(() => {});
  await cleanupTestDevice(S_TAKEN).catch(() => {});
  await cleanupAuditLogs({ userIds: [userId] });
  await cleanupTestUser(EMAIL);
  await stopServer();
});

function validate(body: unknown, auth = true) {
  return httpRequest({
    method: "POST",
    path: "/api/devices/claim/validate",
    headers: auth ? authHeader(token) : {},
    body,
  });
}

describe("POST /api/devices/claim/validate", () => {
  test("T01: sem autenticação devolve 401", async () => {
    const res = await validate({ deviceSerial: S_FREE, claimCode: freeCode }, false);
    assert.equal(res.status, 401);
  });

  test("T02: sem número de série devolve 400", async () => {
    const res = await validate({ claimCode: freeCode });
    assert.equal(res.status, 400);
  });

  test("T03: sem código devolve 400", async () => {
    const res = await validate({ deviceSerial: S_FREE });
    assert.equal(res.status, 400);
  });

  test("T04: número de série com formato inválido devolve 400", async () => {
    const res = await validate({ deviceSerial: "AB", claimCode: freeCode });
    assert.equal(res.status, 400);
  });

  test("T05: dispositivo inexistente e código errado dão a mesma resposta", async () => {
    const missing = await validate({ deviceSerial: "NAOEXISTE-XXXX", claimCode: WRONG_CODE });
    const wrong = await validate({ deviceSerial: S_FREE, claimCode: WRONG_CODE });
    assert.equal(missing.status, 403);
    assert.equal(wrong.status, 403);
    assert.deepEqual(missing.body, wrong.body, "as respostas não podem revelar se o dispositivo existe");
  });

  test("T06: dispositivo já associado sem código conhecido não revela o estado", async () => {
    const res = await validate({ deviceSerial: S_TAKEN, claimCode: WRONG_CODE });
    assert.equal(res.status, 403);
    assert.equal((res.body as { code: string }).code, "CLAIM_INVALID");
  });

  test("T07: série e código corretos devolvem 200 sem expor dados internos", async () => {
    const res = await validate({ deviceSerial: S_FREE, claimCode: freeCode });
    assert.equal(res.status, 200);
    assert.deepEqual((res.body as { device: unknown }).device, { serial: S_FREE });
  });

  test("T07b: validar não consome o código", async () => {
    const device = await testPrisma.device.findUnique({ where: { serial: S_FREE } });
    assert.equal(device?.claimCodeUsedAt, null);
    assert.equal(device?.vehicleId, null);
  });
});

describe("POST /api/vehicles (associação atómica)", () => {
  const PLATE_BASE = `T${SUFFIX.replace(/\W/g, "").slice(-6).toUpperCase()}`.substring(0, 10);

  function createVehicle(body: Record<string, unknown>) {
    return registerVehicle({
      headers: authHeader(token),
      body: { brand: "Ford", model: "Focus", ...body },
    });
  }

  test("T08: sem número de série devolve 400", async () => {
    const res = await createVehicle({ plate: PLATE_BASE + "A", claimCode: freeCode });
    assert.equal(res.status, 400);
  });

  test("T08b: só com o número de série é recusado (o problema crítico da auditoria)", async () => {
    const res = await createVehicle({ plate: PLATE_BASE + "A", deviceSerial: S_FREE });
    assert.equal(res.status, 400);
    const device = await testPrisma.device.findUnique({ where: { serial: S_FREE } });
    assert.equal(device?.vehicleId, null, "o dispositivo não pode ficar associado");
  });

  test("T09: código errado devolve 403 e não cria veículo", async () => {
    const plate = PLATE_BASE + "B";
    const res = await createVehicle({ plate, deviceSerial: S_FREE, claimCode: WRONG_CODE });
    assert.equal(res.status, 403);
    assert.equal(await testPrisma.vehicle.count({ where: { plate } }), 0);
  });

  test("T10: dispositivo inexistente devolve a mesma resposta genérica", async () => {
    const res = await createVehicle({ plate: PLATE_BASE + "C", deviceSerial: "NAOEXISTE-ZZZ", claimCode: WRONG_CODE });
    assert.equal(res.status, 403);
  });

  test("T11: série e código corretos criam o veículo e associam o dispositivo", async () => {
    const plate = PLATE_BASE + "D";
    const res = await registerVehicle({
      headers: authHeader(token),
      body: { brand: "Renault", model: "Clio", plate, deviceSerial: S_FREE, claimCode: freeCode },
    });
    assert.equal(res.status, 201);
    const body = res.body as { vehicle: { id: number; plate: string } };
    assert.equal(body.vehicle.plate, plate);

    const device = await testPrisma.device.findUnique({ where: { serial: S_FREE } });
    assert.equal(device?.vehicleId, body.vehicle.id);
    assert.ok(device?.claimCodeUsedAt, "o código fica marcado como utilizado");
  });

  test("T12: o mesmo código não pode voltar a ser usado", async () => {
    const res = await createVehicle({ plate: PLATE_BASE + "E", deviceSerial: S_FREE, claimCode: freeCode });
    assert.equal(res.status, 409);
    assert.equal((res.body as { code: string }).code, "DEVICE_ALREADY_ASSOCIATED");
  });
});
