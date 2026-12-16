// Declaração de roubo de ponta a ponta no backend.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "crypto";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, cleanupAuditLogs, httpRequest, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { resolveActiveSignals } from "../../src/services/trust/trust-signal-resolver.js";

const STAMP = Date.now();
const SUFFIX = `theft-${STAMP}`;
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;
const EMAIL_OTHER = `test-${SUFFIX}-o@sentrix-test.local`;
const PIN = "482910";

let token: string;
let otherToken: string;
let userIds: number[] = [];
let userId: number;
let counter = 0;

const key = () => randomUUID();
const newVehicle = async () => createTestVehicle(userId, `${STAMP}T${++counter}`);

function declare(vehicleId: number, idempotencyKey: string = key(), authToken = token, confirmed: unknown = true) {
  return httpRequest({
    method: "POST",
    path: `/api/vehicles/${vehicleId}/theft-declaration`,
    headers: authHeader(authToken),
    body: { confirmed, idempotencyKey },
  });
}

function clear(vehicleId: number, pin: string, authToken = token) {
  return httpRequest({
    method: "POST",
    path: `/api/vehicles/${vehicleId}/theft-declaration/clear`,
    headers: authHeader(authToken),
    body: { pin },
  });
}

const status = (vehicleId: number, authToken = token) =>
  httpRequest({ method: "GET", path: `/api/vehicles/${vehicleId}/theft-declaration`, headers: authHeader(authToken) });

interface DeclareBody {
  created: boolean;
  notice: string;
  trustState: string | null;
  declaration: {
    id: number;
    declaredAt: string;
    source: string;
    lastKnownLocation: { latitude: number; measuredAt: string | null; source: string | null } | null;
  };
}

before(async () => {
  await startServer();
  const user = await createActiveTestUser(SUFFIX, PIN);
  const other = await createActiveTestUser(`${SUFFIX}-o`);
  userId = user.id;
  userIds = [user.id, other.id];
  token = generateToken(user.id);
  otherToken = generateToken(other.id);
});

after(async () => {
  await cleanupAuditLogs({ userIds });
  await testPrisma.device.deleteMany({ where: { vehicle: { userId } } });
  await cleanupTestUser(EMAIL);
  await cleanupTestUser(EMAIL_OTHER);
  await stopServer();
});

describe("Declarar roubo", () => {
  test("R01: sem sessão devolve 401", async () => {
    const vehicle = await newVehicle();
    const res = await httpRequest({
      method: "POST",
      path: `/api/vehicles/${vehicle.id}/theft-declaration`,
      body: { confirmed: true, idempotencyKey: key() },
    });
    assert.equal(res.status, 401);
  });

  test("R02: veículo de outro utilizador devolve 404 e nada é registado", async () => {
    const vehicle = await newVehicle();
    assert.equal((await declare(vehicle.id, key(), otherToken)).status, 404);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: vehicle.id } }), 0);
  });

  test("R03: sem confirmação ou sem chave devolve 400", async () => {
    const vehicle = await newVehicle();
    assert.equal((await declare(vehicle.id, key(), token, false)).status, 400);
    assert.equal((await declare(vehicle.id, "curta")).status, 400);
  });

  test("R04: regista o evento com a hora e a última localização conhecida", async () => {
    const vehicle = await newVehicle();
    const device = await createTestDevice(vehicle.id, `SX-TH-${String(STAMP).slice(-6)}${counter}`);
    const deviceToken = await provisionDevice(device.id);
    const measuredAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    await httpRequest({
      method: "POST",
      path: "/api/telemetry/sync",
      headers: authHeader(deviceToken),
      body: { positions: [{ positionId: "p1", deviceTimestamp: measuredAt, latitude: 38.5, longitude: -9.2 }] },
    });

    const res = await declare(vehicle.id);
    assert.equal(res.status, 201);
    const body = res.body as DeclareBody;

    assert.equal(body.created, true);
    assert.equal(body.declaration.source, "USER");
    assert.equal(body.declaration.lastKnownLocation?.latitude, 38.5);
    assert.equal(body.declaration.lastKnownLocation?.measuredAt, measuredAt, "preserva a hora real da medição");
    assert.equal(body.trustState, "CRITICO");

    const events = await httpRequest({ method: "GET", path: `/api/vehicles/${vehicle.id}/events`, headers: authHeader(token) });
    const types = (events.body as { events: Array<{ type: string }> }).events.map((e) => e.type);
    assert.ok(types.includes("THEFT_BUTTON"));
    assert.ok(types.includes("TRUST_STATE_CHANGED"));
  });

  test("R05: sem localização regista na mesma, sem inventar coordenadas", async () => {
    const vehicle = await newVehicle();
    const body = (await declare(vehicle.id)).body as DeclareBody;
    assert.equal(body.created, true);
    assert.equal(body.declaration.lastKnownLocation, null);
  });

  test("R06: a mensagem não afirma contacto com a polícia nem imobilização", async () => {
    const vehicle = await newVehicle();
    const { notice } = (await declare(vehicle.id)).body as DeclareBody;
    assert.match(notice, /não foram contactadas/);
    assert.doesNotMatch(notice, /imobiliz/i);
    const row = await testPrisma.vehicle.findUnique({ where: { id: vehicle.id } });
    assert.equal(row?.immobilizerState, "OFFLINE", "a declaração não altera o imobilizador");
  });

  test("R07: repetir o mesmo pedido não duplica o evento", async () => {
    const vehicle = await newVehicle();
    const idempotencyKey = key();
    const first = await declare(vehicle.id, idempotencyKey);
    const second = await declare(vehicle.id, idempotencyKey);
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal((second.body as DeclareBody).created, false);
    assert.equal((first.body as DeclareBody).declaration.id, (second.body as DeclareBody).declaration.id);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: vehicle.id, type: "THEFT_BUTTON" } }), 1);
  });

  test("R08: pedidos simultâneos com chaves diferentes criam um só evento", async () => {
    const vehicle = await newVehicle();
    const results = await Promise.all([declare(vehicle.id), declare(vehicle.id), declare(vehicle.id)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: vehicle.id, type: "THEFT_BUTTON" } }), 1);
  });

  test("R09: a declaração fica na auditoria", async () => {
    const vehicle = await newVehicle();
    await declare(vehicle.id);
    assert.equal(await testPrisma.auditLog.count({ where: { action: "THEFT_DECLARED", vehicleId: vehicle.id, userId } }), 1);
  });

  test("R10: o estado da declaração é consultável só pelo dono", async () => {
    const vehicle = await newVehicle();
    assert.equal((await status(vehicle.id)).body && ((await status(vehicle.id)).body as { active: boolean }).active, false);
    await declare(vehicle.id);
    assert.equal(((await status(vehicle.id)).body as { active: boolean }).active, true);
    assert.equal((await status(vehicle.id, otherToken)).status, 404);
  });

  test("R11: a declaração mantém-se ativa quando a confiança é recalculada", async () => {
    const vehicle = await newVehicle();
    await declare(vehicle.id);
    assert.ok((await resolveActiveSignals(vehicle.id)).includes("THEFT_BUTTON"));
  });
});

describe("Terminar a declaração", () => {
  test("R12: exige o PIN correto e regista a tentativa falhada", async () => {
    const vehicle = await newVehicle();
    await declare(vehicle.id);
    const res = await clear(vehicle.id, "111222");
    assert.equal(res.status, 403);
    assert.equal(((await status(vehicle.id)).body as { active: boolean }).active, true);
    assert.ok((await testPrisma.auditLog.count({ where: { action: "PIN_CHECK", outcome: "REJECTED", vehicleId: vehicle.id } })) >= 1);
  });

  test("R13: com o PIN correto termina e repõe a confiança", async () => {
    const vehicle = await newVehicle();
    await declare(vehicle.id);
    const res = await clear(vehicle.id, PIN);
    assert.equal(res.status, 200);
    assert.equal((res.body as { trustState: string }).trustState, "NORMAL");
    assert.equal(((await status(vehicle.id)).body as { active: boolean }).active, false);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: vehicle.id, type: "THEFT_CLEARED" } }), 1);
    assert.ok(!(await resolveActiveSignals(vehicle.id)).includes("THEFT_BUTTON"));
  });

  test("R14: sem declaração ativa devolve 409", async () => {
    const vehicle = await newVehicle();
    const res = await clear(vehicle.id, PIN);
    assert.equal(res.status, 409);
  });

  test("R15: outro utilizador não pode terminar a declaração", async () => {
    const vehicle = await newVehicle();
    await declare(vehicle.id);
    assert.equal((await clear(vehicle.id, PIN, otherToken)).status, 404);
  });

  test("R16: repetir uma chave antiga depois de terminar não reabre a declaração", async () => {
    const vehicle = await newVehicle();
    const idempotencyKey = key();
    await declare(vehicle.id, idempotencyKey);
    await clear(vehicle.id, PIN);
    const res = await declare(vehicle.id, idempotencyKey);
    assert.equal(res.status, 200);
    assert.equal(((await status(vehicle.id)).body as { active: boolean }).active, false);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: vehicle.id, type: "THEFT_BUTTON" } }), 1);
  });

  test("R17: depois de terminar é possível declarar um novo roubo", async () => {
    const vehicle = await newVehicle();
    await declare(vehicle.id);
    await clear(vehicle.id, PIN);
    assert.equal((await declare(vehicle.id)).status, 201);
  });

  test("R18: o dispositivo não pode terminar uma declaração", async () => {
    const vehicle = await newVehicle();
    const device = await createTestDevice(vehicle.id, `SX-TC-${String(STAMP).slice(-6)}${counter}`);
    const deviceToken = await provisionDevice(device.id);
    await declare(vehicle.id);
    const res = await httpRequest({
      method: "POST",
      path: "/api/telemetry/sync-events",
      headers: authHeader(deviceToken),
      body: { events: [{ eventId: `e-${STAMP}`, type: "THEFT_CLEARED", deviceTimestamp: new Date().toISOString() }] },
    });
    const { results } = res.body as { results: Array<{ status: string; reason?: string }> };
    assert.equal(results[0].status, "error");
    assert.equal(results[0].reason, "INVALID_TYPE");
    assert.equal(((await status(vehicle.id)).body as { active: boolean }).active, true);
  });

  test("R19: veículo com roubo ativo não pode ser eliminado", async () => {
    const vehicle = await newVehicle();
    await declare(vehicle.id);
    const res = await httpRequest({ method: "DELETE", path: `/api/vehicles/${vehicle.id}`, headers: authHeader(token) });
    assert.equal(res.status, 409);
    assert.ok(await testPrisma.vehicle.findUnique({ where: { id: vehicle.id } }));
  });
});

describe("PIN no imobilizador", () => {
  test("R20: os comandos exigem PIN; sem PIN correto não há comando", async () => {
    const vehicle = await newVehicle();
    const withoutPin = await httpRequest({
      method: "POST",
      path: `/api/vehicles/${vehicle.id}/immobilizer/lock`,
      headers: authHeader(token),
      body: {},
    });
    assert.equal(withoutPin.status, 403);
    assert.equal((withoutPin.body as { code: string }).code, "PIN_REJECTED");
  });
});
