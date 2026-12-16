/**
 * Imobilizador real (só o arranque) — IM1–IM10.
 * O dono pede com o PIN; a declaração de roubo pede sozinha; o dispositivo recebe o pedido no pedido de modo
 * e confirma o estado do relé; a chave do telemóvel desbloqueia sem rede e retira o pedido no servidor.
 * Só sentrix_test (helpers.ts).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "crypto";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, cleanupAuditLogs, httpRequest, authHeader,
} from "./helpers.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { generateToken } from "../../src/lib/jwt.js";
import { deriveState } from "../../src/services/immobilizer/immobilizer.service.js";

const STAMP = Date.now();
const SUFFIX = `immob-${STAMP}`;
const PIN = "482910";
let token: string;
let userId: number;
let n = 0;

interface Fx { vehicleId: number; deviceToken: string }
async function fixture(withDevice = true): Promise<Fx> {
  const v = await createTestVehicle(userId, `${STAMP}I${++n}`);
  if (!withDevice) return { vehicleId: v.id, deviceToken: "" };
  const d = await createTestDevice(v.id, `SX-IM-${String(STAMP).slice(-6)}${n}`);
  return { vehicleId: v.id, deviceToken: await provisionDevice(d.id) };
}
const api = (method: string, path: string, body?: unknown) =>
  httpRequest({ method: method as "GET", path, headers: authHeader(token), body });
const lock = (f: Fx, pin = PIN) => api("POST", `/api/vehicles/${f.vehicleId}/immobilizer/lock`, { pin });
const unlock = (f: Fx, pin = PIN) => api("POST", `/api/vehicles/${f.vehicleId}/immobilizer/unlock`, { pin });
const status = async (f: Fx) => ((await api("GET", `/api/vehicles/${f.vehicleId}/immobilizer`)).body as { immobilizer: Record<string, unknown> }).immobilizer;
const deviceMode = async (f: Fx, body: Record<string, unknown> = {}) =>
  (await httpRequest({ method: "POST", path: "/api/telemetry/mode", headers: authHeader(f.deviceToken), body })).body as { immobilizer: { lock: boolean; version: number } };
let seq = 0;
const deviceEvent = (f: Fx, type: string, metadata?: Record<string, unknown>) => httpRequest({
  method: "POST", path: "/api/telemetry/sync-events", headers: authHeader(f.deviceToken),
  body: { events: [{ eventId: `${SUFFIX}-e${++seq}`, sequenceNumber: seq, deviceTimestamp: new Date(Date.now() - 1000).toISOString(), type, ...(metadata ? { metadata } : {}) }] },
});

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
  const user = await createActiveTestUser(SUFFIX, PIN);
  userId = user.id;
  token = generateToken(user.id);
});

after(async () => {
  await cleanupAuditLogs({ userIds: [userId] });
  await testPrisma.device.deleteMany({ where: { vehicle: { userId } } });
  await cleanupTestUser(`test-${SUFFIX}@sentrix-test.local`);
  await stopServer();
});

describe("Imobilizador", () => {
  test("IM1: estado mostrado = o que o dispositivo confirmou, cruzado com o pedido", () => {
    assert.equal(deriveState(false, null), "OFFLINE");
    assert.equal(deriveState(true, null), "LOCK_PENDING");
    assert.equal(deriveState(true, false), "LOCK_PENDING");
    assert.equal(deriveState(true, true), "LOCKED");
    assert.equal(deriveState(false, true), "UNLOCK_PENDING");
    assert.equal(deriveState(false, false), "UNLOCKED");
  });

  test("IM2: sem PIN correto não há pedido", async () => {
    const f = await fixture();
    assert.equal((await lock(f, "000000")).status, 403);
    assert.equal((await status(f)).requested, false);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: f.vehicleId, type: "IMMOBILIZER_REQUESTED" } }), 0);
  });

  test("IM3: o dono pede com o PIN → fica à espera; o dispositivo recebe o pedido no pedido de modo", async () => {
    const f = await fixture();
    const r = await lock(f);
    assert.equal(r.status, 200);
    const s = await status(f);
    assert.equal(s.state, "LOCK_PENDING");
    assert.equal(s.reason, "OWNER");
    const m = await deviceMode(f);
    assert.deepEqual(m.immobilizer, { lock: true, version: 1 });
    const ev = await testPrisma.vehicleEvent.findFirst({ where: { vehicleId: f.vehicleId, type: "IMMOBILIZER_REQUESTED" } });
    assert.equal(ev?.source, "USER");
  });

  test("IM4: pedir duas vezes não duplica (mesma versão, um só evento)", async () => {
    const f = await fixture();
    await lock(f); await lock(f);
    assert.equal((await deviceMode(f)).immobilizer.version, 1);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: f.vehicleId, type: "IMMOBILIZER_REQUESTED" } }), 1);
  });

  test("IM5: o dispositivo confirma o relé bloqueado → LOCKED; desbloquear → UNLOCK_PENDING até confirmar", async () => {
    const f = await fixture();
    await lock(f);
    await deviceMode(f, { immobAppliedVersion: 1, immobLocked: true });
    let s = await status(f);
    assert.equal(s.state, "LOCKED");
    assert.equal(s.deviceInSync, true);
    await unlock(f);
    s = await status(f);
    assert.equal(s.state, "UNLOCK_PENDING");
    assert.deepEqual((await deviceMode(f, { immobAppliedVersion: 2, immobLocked: false })).immobilizer, { lock: false, version: 2 });
    assert.equal((await status(f)).state, "UNLOCKED");
  });

  test("IM6: em modo Oficina o dono não pode pedir o bloqueio", async () => {
    const f = await fixture();
    await testPrisma.vehicleModeState.create({ data: { vehicleId: f.vehicleId, mode: "WORKSHOP" } });
    const r = await lock(f);
    assert.equal(r.status, 409);
    assert.equal((r.body as { code: string }).code, "WORKSHOP_MODE");
  });

  test("IM7: veículo sem dispositivo → recusado", async () => {
    const f = await fixture(false);
    const r = await lock(f);
    assert.equal(r.status, 409);
    assert.equal((r.body as { code: string }).code, "NO_DEVICE");
  });

  test("IM8: declarar roubo pede o bloqueio (motivo THEFT); terminar a declaração retira-o", async () => {
    const f = await fixture();
    const d = await api("POST", `/api/vehicles/${f.vehicleId}/theft-declaration`, { confirmed: true, idempotencyKey: randomUUID() });
    assert.equal(d.status, 201);
    let s = await status(f);
    assert.equal(s.requested, true);
    assert.equal(s.reason, "THEFT");
    const ev = await testPrisma.vehicleEvent.findFirst({ where: { vehicleId: f.vehicleId, type: "IMMOBILIZER_REQUESTED" } });
    assert.equal(ev?.source, "SYSTEM");
    assert.equal((await api("POST", `/api/vehicles/${f.vehicleId}/theft-declaration/clear`, { pin: PIN })).status, 200);
    s = await status(f);
    assert.equal(s.requested, false);
  });

  test("IM9: com o pedido do dono em vigor, terminar o roubo não o retira", async () => {
    const f = await fixture();
    await lock(f);
    await api("POST", `/api/vehicles/${f.vehicleId}/theft-declaration`, { confirmed: true, idempotencyKey: randomUUID() });
    assert.equal((await status(f)).reason, "OWNER");
    await api("POST", `/api/vehicles/${f.vehicleId}/theft-declaration/clear`, { pin: PIN });
    assert.equal((await status(f)).requested, true);
  });

  test("IM10: desbloqueio pela chave do telemóvel (sem rede) retira o pedido no servidor", async () => {
    const f = await fixture();
    await lock(f);
    const inserted = (r: { body: unknown }) => (r.body as { inserted: number }).inserted;
    assert.equal(inserted(await deviceEvent(f, "IMMOBILIZER_LOCKED", { source: "RULES" })), 1);
    assert.equal((await status(f)).state, "LOCKED");
    assert.equal(inserted(await deviceEvent(f, "IMMOBILIZER_UNLOCKED", { source: "PHONE_KEY" })), 1);
    const s = await status(f);
    assert.equal(s.requested, false);
    assert.equal(s.state, "UNLOCKED");
    assert.equal((await deviceMode(f)).immobilizer.lock, false);
  });
});
