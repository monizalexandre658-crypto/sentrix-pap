/**
 * Relatório de saúde (heartbeat) e aviso de silêncio ao dono — DH1–DH14.
 * Só sentrix_test (helpers.ts). Chaves Redis: só as deste ficheiro, com o prefixo sentrix_test.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { getRedis } from "../../src/lib/redis.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { healthKey, getReportIntervals } from "../../src/services/telemetry/device-health.store.js";
import { runWatchdog } from "../../src/services/watchdog/device-watchdog.service.js";
import { notifyDeviceSilence, buildSilenceEmail } from "../../src/services/watchdog/device-silence-alert.service.js";
import { validateHeartbeatReport } from "../../src/services/telemetry/telemetry-validation.js";
import { silenceThresholdMs, SILENCE_MARGIN_MS, type WatchdogConfig } from "../../src/config/watchdog.config.js";

const CFG: WatchdogConfig = { commLostThresholdMs: 10 * 60_000, gnssLostThresholdMs: 20 * 60_000, intervalMs: 5 * 60_000 };
const RUN = "dh" + Date.now().toString(36);
const emails: string[] = [];
const deviceIds: number[] = [];

interface Fx { userId: number; vehicleId: number; deviceId: number; token: string; plate: string }
async function fixture(tag: string): Promise<Fx> {
  const suffix = `${RUN}-${tag}`;
  const user = await createTestUser(suffix);
  emails.push(user.email);
  const vehicle = await createTestVehicle(user.id, suffix);
  const device = await createTestDevice(vehicle.id, `SX-DH-${suffix}`.substring(0, 30));
  deviceIds.push(device.id);
  const token = await provisionDevice(device.id);
  return { userId: user.id, vehicleId: vehicle.id, deviceId: device.id, token, plate: vehicle.plate };
}
const ago = (ms: number) => new Date(Date.now() - ms);
const heartbeat = (f: Fx, extra: Record<string, unknown> = {}) => httpRequest({
  method: "POST", path: "/api/telemetry/heartbeat", headers: authHeader(f.token),
  body: { deviceTimestamp: new Date().toISOString(), ...extra },
});
const outboxFor = (f: Fx) => testPrisma.outboxEmail.findMany({ where: { userId: f.userId }, orderBy: { id: "asc" } });
const events = (f: Fx, type: "COMMUNICATION_LOST" | "COMMUNICATION_RECOVERED") =>
  testPrisma.vehicleEvent.count({ where: { vehicleId: f.vehicleId, type } });
// Só os dispositivos deste ficheiro (o watchdog real vê todos os de teste; contamos pelos nossos eventos).
const run = (deps = {}) => runWatchdog(CFG, testPrisma, deps);

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
});

after(async () => {
  const redis = getRedis();
  for (const id of deviceIds) {
    const k = healthKey(id);
    if (k.startsWith("sentrix_test:device_health:")) await redis.unlink(k);
  }
  await testPrisma.auditLog.deleteMany({ where: { action: "DEVICE_SILENCE_ALERT", deviceId: { in: deviceIds } } });
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Relatório de saúde no heartbeat", () => {
  test("DH1: relatório completo → 204 e guardado no Redis (só campos conhecidos)", async () => {
    const f = await fixture("a");
    const health = { supplyMv: 12600, batteryMv: 3900, csq: 18, registered: true, gnssFix: false, gnssSatellites: 0,
      pendingEvents: 3, pendingPositions: 120, storageUsedPct: 7, uptimeSec: 86400, bootCount: 12,
      firmwareVersion: "0.6.0", mode: "PARKED", desconhecido: "ignorado" };
    const r = await heartbeat(f, { reportIntervalSec: 3600, health });
    assert.equal(r.status, 204);
    const stored = JSON.parse((await getRedis().get(healthKey(f.deviceId)))!);
    assert.equal(stored.reportIntervalSec, 3600);
    assert.equal(stored.health.csq, 18);
    assert.equal(stored.health.mode, "PARKED");
    assert.equal("desconhecido" in stored.health, false);
    assert.ok(Math.abs(Date.parse(stored.receivedAt) - Date.now()) < 60_000);
    assert.deepEqual([...(await getReportIntervals([f.deviceId])).entries()], [[f.deviceId, 3600]]);
  });

  test("DH2: heartbeat sem relatório continua aceite (firmware antigo) → 204", async () => {
    const f = await fixture("b");
    assert.equal((await heartbeat(f)).status, 204);
    assert.equal((await getReportIntervals([f.deviceId])).has(f.deviceId), false);
  });

  // O heartbeat tem limite de pedidos por dispositivo: a lista completa é verificada na função de
  // validação usada pelo controlador, e um pedido HTTP real por teste confirma o 422.
  test("DH3: intervalos fora dos limites ou com tipo errado → recusados (e 422 por HTTP)", async () => {
    for (const v of [299, 21601, 1800.5, "3600", -1, null]) {
      assert.equal(validateHeartbeatReport({ reportIntervalSec: v }).ok, false, `reportIntervalSec=${JSON.stringify(v)}`);
    }
    assert.equal(validateHeartbeatReport({ reportIntervalSec: 300 }).ok, true);
    assert.equal(validateHeartbeatReport({ reportIntervalSec: 21600 }).ok, true);
    const f = await fixture("c");
    assert.equal((await heartbeat(f, { reportIntervalSec: 299 })).status, 422);
    assert.equal((await heartbeat(f, { reportIntervalSec: 21600 })).status, 204);
  });

  test("DH4: campos de saúde inválidos → recusados (e 422 por HTTP)", async () => {
    const bad: unknown[] = [null, [], "x", { csq: 100 }, { csq: 1.5 }, { supplyMv: -1 }, { storageUsedPct: 101 },
      { registered: "sim" }, { firmwareVersion: "a b" }, { mode: "<script>" }, { mode: "x".repeat(33) }];
    for (const health of bad) {
      assert.equal(validateHeartbeatReport({ health }).ok, false, `health=${JSON.stringify(health)}`);
    }
    assert.equal(validateHeartbeatReport({ health: { csq: 99, mode: "PARKED", registered: false } }).ok, true);
    const f = await fixture("d");
    const r = await heartbeat(f, { health: { csq: 100 } });
    assert.equal(r.status, 422);
    assert.match(JSON.stringify(r.body), /health\.csq/);
  });
});

describe("Limiar de silêncio por dispositivo", () => {
  test("DH5: limiar = 2 × intervalo + 5 min; sem intervalo → o da configuração", () => {
    assert.equal(SILENCE_MARGIN_MS, 5 * 60_000);
    assert.equal(silenceThresholdMs(3600, 1), 125 * 60_000);
    assert.equal(silenceThresholdMs(1800, 1), 65 * 60_000);
    assert.equal(silenceThresholdMs(undefined, 42), 42);
  });

  test("DH6: intervalo de 30 min e 70 min sem contacto → COMMUNICATION_LOST + 1 email ao dono + auditoria", async () => {
    const f = await fixture("e");
    assert.equal((await heartbeat(f, { reportIntervalSec: 1800 })).status, 204);
    const lastContact = ago(70 * 60_000);
    await testPrisma.device.update({ where: { id: f.deviceId }, data: { lastContactAt: lastContact } });
    const r = await run();
    assert.equal(await events(f, "COMMUNICATION_LOST"), 1);
    assert.ok(r.alertsQueued >= 1 && r.alertsQueued <= r.commLostCreated, `alertsQueued=${r.alertsQueued} commLost=${r.commLostCreated}`);
    const mails = await outboxFor(f);
    assert.equal(mails.length, 1);
    assert.match(mails[0].subject, /deixou de comunicar/);
    assert.ok(mails[0].subject.includes(f.plate));
    assert.equal(mails[0].status, "QUEUED");
    const audit = await testPrisma.auditLog.findMany({ where: { action: "DEVICE_SILENCE_ALERT", deviceId: f.deviceId } });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].outcome, "QUEUED");
    // Aviso informativo: sem aparelhos com notificações, segue por email (regras em push.service.ts).
    assert.deepEqual(audit[0].metadata, { kind: "LOST", level: "INFO", email: true, pushed: 0 });
  });

  test("DH7: intervalo de 1 h e 70 min sem contacto → ainda normal (limiar 125 min)", async () => {
    const f = await fixture("f");
    assert.equal((await heartbeat(f, { reportIntervalSec: 3600 })).status, 204);
    await testPrisma.device.update({ where: { id: f.deviceId }, data: { lastContactAt: ago(70 * 60_000) } });
    await run();
    assert.equal(await events(f, "COMMUNICATION_LOST"), 0);
    assert.equal((await outboxFor(f)).length, 0);
  });

  test("DH8: intervalo de 1 h e 130 min sem contacto → COMMUNICATION_LOST", async () => {
    const f = await fixture("g");
    assert.equal((await heartbeat(f, { reportIntervalSec: 3600 })).status, 204);
    await testPrisma.device.update({ where: { id: f.deviceId }, data: { lastContactAt: ago(130 * 60_000) } });
    await run();
    assert.equal(await events(f, "COMMUNICATION_LOST"), 1);
  });

  test("DH9: sem intervalo declarado → limiar da configuração (10 min nos testes)", async () => {
    const f = await fixture("h");
    await testPrisma.device.update({ where: { id: f.deviceId }, data: { lastContactAt: ago(11 * 60_000) } });
    await run();
    assert.equal(await events(f, "COMMUNICATION_LOST"), 1);
  });

  test("DH10: segundo ciclo do watchdog → sem segundo evento nem segundo email", async () => {
    const f = await fixture("i");
    await testPrisma.device.update({ where: { id: f.deviceId }, data: { lastContactAt: ago(30 * 60_000) } });
    await run();
    await run();
    assert.equal(await events(f, "COMMUNICATION_LOST"), 1);
    assert.equal((await outboxFor(f)).length, 1);
  });

  test("DH11: Redis indisponível para os intervalos → watchdog continua com o limiar da configuração", async () => {
    const f = await fixture("j");
    await testPrisma.device.update({ where: { id: f.deviceId }, data: { lastContactAt: ago(11 * 60_000) } });
    const r = await run({ getIntervals: async () => { throw new Error("redis em baixo (simulado)"); } });
    assert.equal(await events(f, "COMMUNICATION_LOST"), 1);
    assert.ok(r.devicesChecked >= 1);
  });
});

describe("Aviso de regresso e falhas do aviso", () => {
  test("DH12: depois do LOST, o heartbeat cria COMMUNICATION_RECOVERED e um email 'voltou a comunicar'", async () => {
    const f = await fixture("k");
    await testPrisma.device.update({ where: { id: f.deviceId }, data: { lastContactAt: ago(30 * 60_000) } });
    await run();
    assert.equal(await events(f, "COMMUNICATION_LOST"), 1);
    assert.equal((await heartbeat(f, { reportIntervalSec: 3600 })).status, 204);
    assert.equal(await events(f, "COMMUNICATION_RECOVERED"), 1);
    const mails = await outboxFor(f);
    assert.equal(mails.length, 2);
    assert.match(mails[1].subject, /voltou a comunicar/);
    assert.match(mails[1].htmlBody, /sem comunicar/);
    // Heartbeat seguinte: sem novo RECOVERED nem novo email.
    assert.equal((await heartbeat(f)).status, 204);
    assert.equal(await events(f, "COMMUNICATION_RECOVERED"), 1);
    assert.equal((await outboxFor(f)).length, 2);
  });

  test("DH13: falha ao colocar o email em envio → devolve FAILED, auditoria FAILED, não lança", async () => {
    const f = await fixture("l");
    const outcome = await notifyDeviceSilence(
      { kind: "LOST", vehicleId: f.vehicleId, deviceId: f.deviceId, at: new Date() },
      { prisma: testPrisma, outbox: { enqueue: async () => { throw new Error("outbox em baixo (simulado)"); } } },
    );
    assert.equal(outcome, "FAILED");
    const audit = await testPrisma.auditLog.findMany({ where: { action: "DEVICE_SILENCE_ALERT", deviceId: f.deviceId } });
    assert.deepEqual(audit.map((a) => a.outcome), ["FAILED"]);
    assert.equal((await outboxFor(f)).length, 0);
  });

  test("DH14: o email escapa HTML nos dados do veículo e do dono", () => {
    const { subject, html } = buildSilenceEmail(
      { kind: "LOST", vehicleId: 1, deviceId: 1, at: new Date("2026-11-17T10:00:00Z") },
      { plate: "AA-00-AA", brand: "<script>x</script>", model: "M&M", ownerName: "Ana \"<b>\"" },
    );
    assert.match(subject, /AA-00-AA/);
    assert.equal(html.includes("<script>x</script>"), false);
    assert.ok(html.includes("&lt;script&gt;x&lt;/script&gt;"));
    assert.ok(html.includes("M&amp;M"));
    assert.ok(html.includes("Ana &quot;&lt;b&gt;&quot;"));
  });
});
