/**
 * Fase B — anomalias físicas do dispositivo e pedido de visita do técnico — AN01–AN11.
 * Só sentrix_test. O scan corre só nos veículos deste ficheiro; os emails ficam na fila (sem envio).
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  authHeader, cleanupTestUser, createActiveTestUser, createTestDevice, createTestVehicle, httpRequest,
  startServer, stopServer, testPrisma,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { getRedis } from "../../src/lib/redis.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { healthKey } from "../../src/services/telemetry/device-health.store.js";
import { deviceAnomalies } from "../../src/services/device-health/device-anomaly.service.js";
import { detectAnomalies } from "../../src/services/device-health/device-anomaly.js";
import { evaluateDiagnostics } from "../../src/services/admin/diagnostics.js";

const STAMP = Date.now();
const PIN = "482910";
const PASSWORD = "Anomalia-Teste-1!";
type Json = Record<string, any>;
const MIN = 60_000;
const HOUR = 60 * MIN;

const users: { id: number; email: string }[] = [];
const vehicleIds: number[] = [];
const deviceIds: number[] = [];
const sent: { to: string; subject: string }[] = [];
const outbox = { enqueue: async (_u: number, _v: number | null, to: string, subject: string) => { sent.push({ to, subject }); return 1; } };

const get = (path: string, token: string) => httpRequest({ method: "GET", path, headers: authHeader(token) });
const post = (path: string, token: string, body: Json = {}) => httpRequest({ method: "POST", path, headers: authHeader(token), body });

interface Fx { userId: number; email: string; token: string; vehicleId: number; deviceId: number; plate: string }
async function fixture(tag: string): Promise<Fx> {
  const u = await createActiveTestUser(`an-${tag}-${STAMP}`, PIN);
  users.push({ id: u.id, email: u.email });
  const v = await createTestVehicle(u.id, `${String(STAMP).slice(-6)}${tag}`);
  vehicleIds.push(v.id);
  const d = await createTestDevice(v.id, `SX-AN-${tag}-${STAMP}`.slice(0, 30));
  deviceIds.push(d.id);
  await testPrisma.device.update({ where: { id: d.id }, data: { lastContactAt: new Date(), tokenHash: `h-${tag}-${STAMP}` } });
  return { userId: u.id, email: u.email, token: generateToken(u.id), vehicleId: v.id, deviceId: d.id, plate: v.plate };
}

async function health(f: Fx, h: Json) {
  await getRedis().set(healthKey(f.deviceId), JSON.stringify({ receivedAt: new Date().toISOString(), reportIntervalSec: 300, health: h }), "EX", 3600);
}
const GOOD = { supplyMv: 12600, batteryMv: 3900, csq: 20, registered: true, gnssFix: true, gnssSatellites: 9, storageUsedPct: 5, pendingEvents: 0, uptimeSec: 86400 };
const scan = (at: Date) => deviceAnomalies.scan(at, outbox, { vehicleIds });
const logs = (f: Fx, action: string) => testPrisma.auditLog.count({ where: { vehicleId: f.vehicleId, action } });

let a: Fx; let b: Fx; let c: Fx; let other: Fx;
let admin: { id: number; token: string };
let tech: { id: number; token: string };
let slots: string[] = [];
let visitId = 0;

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
  a = await fixture("a"); b = await fixture("b"); c = await fixture("c"); other = await fixture("o");
  const created = await createActiveTestUser(`an-admin-${STAMP}`, PIN);
  users.push({ id: created.id, email: created.email });
  const { default: bcrypt } = await import("bcrypt");
  await testPrisma.user.update({ where: { id: created.id }, data: { role: "ADMIN", passwordHash: await bcrypt.hash(PASSWORD, 4) } });
  const keys = await getRedis().keys(`${redisNamespace()}:admin_login:*`);
  if (keys.length) await getRedis().del(...keys);
  const res = await httpRequest({ method: "POST", path: "/api/admin/auth/login", body: { email: created.email, password: PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  admin = { id: created.id, token: (res.body as Json).token };
  const t = await createActiveTestUser(`an-tech-${STAMP}`, PIN);
  users.push({ id: t.id, email: t.email });
  await testPrisma.user.update({ where: { id: t.id }, data: { role: "INSTALLER", name: "Rui Técnico Teste", passwordHash: await bcrypt.hash(PASSWORD, 4) } });
  const ikeys = await getRedis().keys(`${redisNamespace()}:installer_login:*`);
  if (ikeys.length) await getRedis().del(...ikeys);
  const tr = await httpRequest({ method: "POST", path: "/api/installer/auth/login", body: { email: t.email, password: PASSWORD } });
  assert.equal(tr.status, 200, JSON.stringify(tr.body));
  tech = { id: t.id, token: (tr.body as Json).token };
});

after(async () => {
  const redis = getRedis();
  for (const id of deviceIds) await redis.unlink(healthKey(id));
  for (const v of vehicleIds) {
    const k = await redis.keys(`${redisNamespace()}:anomaly_seen:${v}:*`);
    if (k.length) await redis.unlink(...k);
  }
  await testPrisma.serviceVisit.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await testPrisma.auditLog.deleteMany({ where: { OR: [{ vehicleId: { in: vehicleIds } }, { userId: { in: users.map((u) => u.id) } }] } });
  for (const id of deviceIds) await testPrisma.device.deleteMany({ where: { id } });
  for (const u of users) await cleanupTestUser(u.email);
  await stopServer();
});

describe("Regras (sem base de dados)", () => {
  test("AN01: tudo bem → nenhuma anomalia; sem contacto há 25 h → só CONTACT_LOST", () => {
    const now = new Date();
    const ok = evaluateDiagnostics({ now, lastContactAt: now, lastGnssAt: now, provisioned: true, health: { receivedAt: now.toISOString(), reportIntervalSec: 300, health: GOOD }, session: null, sensorEvents: { motion: null, tamper: null, obd: null } });
    assert.deepEqual(detectAnomalies(ok.checks, GOOD), []);
    const old = new Date(now.getTime() - 25 * HOUR);
    const bad = { ...GOOD, supplyMv: 9000 };
    const stale = evaluateDiagnostics({ now, lastContactAt: old, lastGnssAt: old, provisioned: true, health: { receivedAt: old.toISOString(), reportIntervalSec: 300, health: bad }, session: null, sensorEvents: { motion: null, tamper: null, obd: null } });
    assert.deepEqual(detectAnomalies(stale.checks, bad), ["CONTACT_LOST"]);
  });

  test("AN02: sem rede → só NETWORK_UNREGISTERED (o sinal fraco não conta duas vezes); sem posição → GNSS_NO_FIX", () => {
    const now = new Date();
    const h = { ...GOOD, registered: false, csq: 3, gnssFix: false };
    const r = evaluateDiagnostics({ now, lastContactAt: now, lastGnssAt: now, provisioned: true, health: { receivedAt: now.toISOString(), reportIntervalSec: 300, health: h }, session: null, sensorEvents: { motion: null, tamper: null, obd: null } });
    assert.deepEqual(detectAnomalies(r.checks, h).sort(), ["GNSS_NO_FIX", "NETWORK_UNREGISTERED"]);
  });
});

describe("Deteção, aviso único e resolução", () => {
  test("AN03: tensão baixa só abre depois de 15 min; abre uma vez, com um email ao dono", async () => {
    await health(a, { ...GOOD, supplyMv: 9500 });
    await health(b, GOOD); await health(c, GOOD); await health(other, GOOD);
    const t0 = new Date();
    assert.equal((await scan(t0)).opened, 0);
    assert.equal((await scan(new Date(t0.getTime() + 10 * MIN))).opened, 0);
    const r = await scan(new Date(t0.getTime() + 16 * MIN));
    assert.equal(r.opened, 1);
    assert.equal(await logs(a, "DEVICE_ANOMALY_OPENED"), 1);
    assert.deepEqual(sent.filter((m) => m.to === a.email).map((m) => m.subject), [`SentriX: anomalia no dispositivo do ${a.plate}`]);
    // Scans seguintes não repetem nada.
    assert.equal((await scan(new Date(t0.getTime() + 30 * MIN))).opened, 0);
    assert.equal(sent.filter((m) => m.to === a.email).length, 1);
  });

  test("AN04: o dono vê a anomalia na app; outra conta não vê o veículo (404)", async () => {
    const r = await get(`/api/device-health/${a.vehicleId}`, a.token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const body = r.body as Json;
    assert.equal(body.anomalies.length, 1);
    assert.equal(body.anomalies[0].code, "SUPPLY_LOW");
    assert.equal(body.anomalies[0].title, "Problema na alimentação do dispositivo");
    assert.equal(body.visit, null);
    assert.equal((await get(`/api/device-health/${a.vehicleId}`, other.token)).status, 404);
    assert.deepEqual((await get(`/api/device-health/${other.vehicleId}`, other.token)).body, { success: true, anomalies: [], visit: null });
  });

  test("AN05: pedir a visita com dia e hora: dados inválidos → 400; válido → ASS-…, email; segundo pedido → 409", async () => {
    const opts = await get(`/api/device-health/${a.vehicleId}/visit-options`, a.token);
    assert.equal(opts.status, 200, JSON.stringify(opts.body));
    slots = ((opts.body as Json).days as Json[]).flatMap((d) => (d.slots as Json[]).map((x) => x.start as string));
    assert.ok(slots.length > 0, "há vagas");
    const visit = (extra: Json = {}) => ({ slotStart: slots[0], address: "Rua das Flores 10", postalCode: "1000-100", locality: "Lisboa", phone: "+351 912 345 678", notes: "Garagem do prédio.", ...extra });
    assert.equal((await post(`/api/device-health/${a.vehicleId}/visit`, a.token, visit({ postalCode: "1000" }))).status, 400);
    assert.equal((await post(`/api/device-health/${a.vehicleId}/visit`, a.token, visit({ slotStart: "2020-01-01T09:00:00.000Z" }))).status, 400);
    const r1 = await post(`/api/device-health/${a.vehicleId}/visit`, a.token, visit());
    assert.equal(r1.status, 201, JSON.stringify(r1.body));
    assert.match((r1.body as Json).visit.number, /^ASS-\d{4}-\d{6}$/);
    visitId = (r1.body as Json).visit.id;
    const r2 = await post(`/api/device-health/${a.vehicleId}/visit`, a.token, visit({ slotStart: slots[1] ?? slots[0] }));
    assert.equal(r2.status, 409);
    assert.equal((r2.body as Json).code, "VISIT_ACTIVE");
    const status = (await get(`/api/device-health/${a.vehicleId}`, a.token)).body as Json;
    assert.equal(status.visit.status, "REQUESTED");
    assert.deepEqual(status.visit.problems, ["Problema na alimentação do dispositivo"]);
    assert.equal(status.visit.technicianFirstName, null);
    const mails = await testPrisma.outboxEmail.findMany({ where: { userId: a.userId }, select: { subject: true } });
    assert.ok(mails.some((m) => m.subject.startsWith("Pedido de visita do técnico recebido (ASS-")));
  });

  test("AN06: sem anomalia aberta não se pede visita (409); veículo de outro → 404", async () => {
    const body = { slotStart: slots[0], address: "Rua das Flores 10", postalCode: "1000-100", locality: "Lisboa", phone: "912345678" };
    assert.equal((await post(`/api/device-health/${other.vehicleId}/visit`, other.token, body)).status, 409);
    assert.equal((await post(`/api/device-health/${a.vehicleId}/visit`, other.token, body)).status, 404);
    assert.equal((await post(`/api/device-health/visits/${visitId}/cancel`, other.token)).status, 404);
  });

  test("AN07: a administração confirma com um técnico livre (PIN); o cliente vê o técnico e já não cancela", async () => {
    const list = await get("/api/admin/visits", admin.token);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const mine = ((list.body as Json).items as Json[]).find((i) => i.id === visitId)!;
    assert.ok(mine);
    assert.equal(mine.vehicle.id, a.vehicleId);
    assert.deepEqual(mine.problems, ["Problema na alimentação do dispositivo"]);
    assert.equal(mine.installers.find((t: Json) => t.id === tech.id).free, true);
    assert.equal((await post(`/api/admin/visits/${visitId}/confirm`, admin.token, { pin: "000000", installerId: tech.id })).status, 403);
    const ok = await post(`/api/admin/visits/${visitId}/confirm`, admin.token, { pin: PIN, installerId: tech.id });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const status = (await get(`/api/device-health/${a.vehicleId}`, a.token)).body as Json;
    assert.equal(status.visit.status, "CONFIRMED");
    assert.equal(status.visit.technicianFirstName, "Rui");
    assert.equal((await post(`/api/device-health/visits/${visitId}/cancel`, a.token)).status, 409);
    // O técnico ficou ocupado nesse intervalo.
    const again = await post(`/api/admin/visits/${visitId}/confirm`, admin.token, { pin: PIN, installerId: tech.id });
    assert.equal(again.status, 409);
    // O cliente não chega à lista da administração.
    assert.equal((await get("/api/admin/visits", a.token)).status, 401);
  });

  test("AN07b: o técnico vê a visita (com morada e telefone) e dá-a como feita; sai da app do cliente", async () => {
    const mine = await get("/api/installer/service-visits", tech.token);
    assert.equal(mine.status, 200, JSON.stringify(mine.body));
    const v = ((mine.body as Json).items as Json[]).find((i) => i.id === visitId)!;
    assert.equal(v.address, "Rua das Flores 10");
    assert.equal(v.phone, "+351 912 345 678");
    assert.equal((await post(`/api/installer/service-visits/${visitId}/complete`, tech.token, { resultNotes: "" })).status, 400);
    const done = await post(`/api/installer/service-visits/${visitId}/complete`, tech.token, { resultNotes: "Ligação à bateria apertada." });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(((await get(`/api/device-health/${a.vehicleId}`, a.token)).body as Json).visit, null);
    const row = await testPrisma.serviceVisit.findUnique({ where: { id: visitId } });
    assert.equal(row!.status, "DONE");
    assert.equal(row!.resultNotes, "Ligação à bateria apertada.");
  });

  test("AN07c: novo pedido → o cliente cancela; outro → a administração recusa com motivo (email)", async () => {
    const body = { slotStart: slots[0], address: "Rua das Flores 10", postalCode: "1000-100", locality: "Lisboa", phone: "912345678" };
    const r1 = await post(`/api/device-health/${a.vehicleId}/visit`, a.token, body);
    assert.equal(r1.status, 201, JSON.stringify(r1.body));
    assert.equal((await post(`/api/device-health/visits/${(r1.body as Json).visit.id}/cancel`, a.token)).status, 200);
    const r2 = await post(`/api/device-health/${a.vehicleId}/visit`, a.token, body);
    assert.equal(r2.status, 201, JSON.stringify(r2.body));
    const id = (r2.body as Json).visit.id;
    assert.equal((await post(`/api/admin/visits/${id}/decline`, admin.token, { pin: PIN, reason: "" })).status, 400);
    assert.equal((await post(`/api/admin/visits/${id}/decline`, admin.token, { pin: PIN, reason: "Sem técnico nessa zona nesse dia." })).status, 200);
    assert.equal(((await get(`/api/device-health/${a.vehicleId}`, a.token)).body as Json).visit, null);
    const mails = await testPrisma.outboxEmail.findMany({ where: { userId: a.userId }, select: { subject: true } });
    assert.ok(mails.some((m) => m.subject.includes("não confirmado")));
  });

  test("AN08: a tensão volta ao normal → a anomalia fecha sozinha e sai da app", async () => {
    await health(a, GOOD);
    const r = await scan(new Date(Date.now() + 40 * MIN));
    assert.equal(r.resolved, 1);
    assert.equal(await logs(a, "DEVICE_ANOMALY_RESOLVED"), 1);
    assert.deepEqual(((await get(`/api/device-health/${a.vehicleId}`, a.token)).body as Json).anomalies, []);
  });

  test("AN09: volta a falhar no mesmo dia → reabre na app, mas sem segundo email", async () => {
    await health(a, { ...GOOD, supplyMv: 9500 });
    const t = Date.now() + 2 * HOUR;
    await scan(new Date(t));
    assert.equal((await scan(new Date(t + 20 * MIN))).opened, 1);
    assert.equal(await logs(a, "DEVICE_ANOMALY_OPENED"), 2);
    assert.equal(sent.filter((m) => m.to === a.email).length, 1);
    const last = await testPrisma.auditLog.findFirst({ where: { vehicleId: a.vehicleId, action: "DEVICE_ANOMALY_OPENED" }, orderBy: { id: "desc" } });
    assert.equal((last!.metadata as Json).emailed, false);
  });

  test("AN10: sinal muito fraco só avisa ao fim de 6 h (uma garagem não chega)", async () => {
    await health(b, { ...GOOD, csq: 4 });
    const t0 = Date.now();
    await scan(new Date(t0));
    assert.equal((await scan(new Date(t0 + 5 * HOUR))).opened, 0);
    assert.equal(await logs(b, "DEVICE_ANOMALY_OPENED"), 0);
    await health(b, GOOD);
    await scan(new Date(t0 + 5 * HOUR + MIN));
    await health(b, { ...GOOD, csq: 4 });
    // A contagem recomeçou: 5 h depois do regresso ainda não chega.
    assert.equal((await scan(new Date(t0 + 10 * HOUR))).opened, 0);
    assert.equal((await scan(new Date(t0 + 15 * HOUR))).opened, 0);
    assert.equal((await scan(new Date(t0 + 16 * HOUR + MIN))).opened, 1);
    assert.equal(await logs(b, "DEVICE_ANOMALY_OPENED"), 1);
  });

  test("AN11: com roubo declarado (fora do Normal) o scan não avisa nada", async () => {
    await testPrisma.vehicle.update({ where: { id: c.vehicleId }, data: { trustState: "ROUBO_PROVAVEL" } });
    await health(c, { ...GOOD, supplyMv: 9000 });
    const t0 = Date.now();
    await scan(new Date(t0));
    await scan(new Date(t0 + HOUR));
    assert.equal(await logs(c, "DEVICE_ANOMALY_OPENED"), 0);
    assert.equal(sent.filter((m) => m.to === c.email).length, 0);
  });
});
