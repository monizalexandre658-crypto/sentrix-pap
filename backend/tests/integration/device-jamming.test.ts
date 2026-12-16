/**
 * Bloqueio de sinal registado pelo dispositivo (JAMMING_SUSPECTED / JAMMING_CLEARED) — JM1–JM11.
 * Só sentrix_test (helpers.ts).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import {
  notifyJammingIfLikely, buildJammingEmail, isLikelyJamming, isParkedGnssLoss, JAMMING_ALERT_DEDUP_MS,
} from "../../src/services/telemetry/jamming-alert.service.js";

const RUN = "jm" + Date.now().toString(36);
const emails: string[] = [];
const deviceIds: number[] = [];

interface Fx { userId: number; vehicleId: number; deviceId: number; token: string; plate: string }
async function fixture(tag: string): Promise<Fx> {
  const suffix = `${RUN}-${tag}`;
  const user = await createTestUser(suffix);
  emails.push(user.email);
  const vehicle = await createTestVehicle(user.id, suffix);
  const device = await createTestDevice(vehicle.id, `SX-JM-${suffix}`.substring(0, 30));
  deviceIds.push(device.id);
  const token = await provisionDevice(device.id);
  return { userId: user.id, vehicleId: vehicle.id, deviceId: device.id, token, plate: vehicle.plate };
}

let seq = 0;
function jamEvent(type: string, extra: Record<string, unknown> | undefined, atMs = Date.now() - 60_000) {
  seq++;
  return {
    eventId: `${RUN}-ev-${seq}`,
    sequenceNumber: seq,
    deviceTimestamp: new Date(atMs).toISOString(),
    type,
    ...(extra ? { metadata: extra } : {}),
  };
}
const send = (f: Fx, events: unknown[]) => httpRequest({
  method: "POST", path: "/api/telemetry/sync-events", headers: authHeader(f.token), body: { events },
});
const outboxFor = (f: Fx) => testPrisma.outboxEmail.findMany({ where: { userId: f.userId }, orderBy: { id: "asc" } });
const auditsFor = (f: Fx) => testPrisma.auditLog.findMany({
  where: { action: "DEVICE_JAMMING_ALERT", deviceId: f.deviceId }, orderBy: { id: "asc" },
});
const LIKELY = { level: "LIKELY", indicators: ["CELL_INTERFERENCE", "GNSS_ABRUPT_LOSS"], rssiDbm: -50.0, sinrDb: -8.0, csq: 28 };
const SUSPECTED = { level: "SUSPECTED", indicators: ["CELL_ABRUPT_LOSS", "GNSS_ABRUPT_LOSS"] };

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
});

after(async () => {
  await testPrisma.auditLog.deleteMany({ where: { action: "DEVICE_JAMMING_ALERT", deviceId: { in: deviceIds } } });
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Eventos de bloqueio de sinal do dispositivo", () => {
  test("JM1: JAMMING_SUSPECTED com nível LIKELY → inserido, um email ao dono e auditoria QUEUED", async () => {
    const f = await fixture("a");
    const ev = jamEvent("JAMMING_SUSPECTED", LIKELY);
    const r = await send(f, [ev]);
    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 1);
    const row = await testPrisma.vehicleEvent.findFirst({ where: { vehicleId: f.vehicleId, type: "JAMMING_SUSPECTED" } });
    assert.ok(row);
    assert.equal(row.source, "DEVICE");
    const meta = row.metadata as { eventId: string; extra: { level: string; indicators: string[] } };
    assert.equal(meta.eventId, ev.eventId);
    assert.equal(meta.extra.level, "LIKELY");
    assert.deepEqual(meta.extra.indicators, ["CELL_INTERFERENCE", "GNSS_ABRUPT_LOSS"]);
    const out = await outboxFor(f);
    assert.equal(out.length, 1);
    assert.match(out[0].subject, /provável bloqueio de sinal/);
    assert.ok(out[0].subject.includes(f.plate));
    const audits = await auditsFor(f);
    assert.deepEqual(audits.map((a) => a.outcome), ["QUEUED"]);
    assert.equal(audits[0].userId, f.userId);
  });

  test("JM2: SUSPECTED e JAMMING_CLEARED → inseridos, sem email nem auditoria", async () => {
    const f = await fixture("b");
    const r = await send(f, [
      jamEvent("JAMMING_SUSPECTED", SUSPECTED),
      jamEvent("JAMMING_CLEARED", { maxLevel: "LIKELY", indicators: ["CELL_INTERFERENCE"], durationSec: 310 }),
    ]);
    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 2);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: f.vehicleId, type: "JAMMING_CLEARED" } }), 1);
    assert.equal((await outboxFor(f)).length, 0);
    assert.equal((await auditsFor(f)).length, 0);
  });

  test("JM3: reenvio do mesmo evento (duplicate) não envia segundo email", async () => {
    const f = await fixture("c");
    const ev = jamEvent("JAMMING_SUSPECTED", LIKELY);
    assert.equal((await send(f, [ev])).body.inserted, 1);
    const again = await send(f, [ev]);
    assert.equal(again.body.duplicate, 1);
    assert.equal((await outboxFor(f)).length, 1);
  });

  test("JM4: segundo LIKELY a menos de 30 min → DEDUPED; um 2 h depois → novo email", async () => {
    const f = await fixture("d");
    const t0 = Date.now() - 3 * 60 * 60_000;
    assert.equal((await send(f, [jamEvent("JAMMING_SUSPECTED", LIKELY, t0)])).body.inserted, 1);
    assert.equal((await send(f, [jamEvent("JAMMING_SUSPECTED", LIKELY, t0 + 10 * 60_000)])).body.inserted, 1);
    assert.equal((await outboxFor(f)).length, 1);
    assert.equal((await send(f, [jamEvent("JAMMING_SUSPECTED", LIKELY, t0 + 2 * 60 * 60_000)])).body.inserted, 1);
    assert.equal((await outboxFor(f)).length, 2);
    assert.deepEqual((await auditsFor(f)).map((a) => a.outcome), ["QUEUED", "DEDUPED", "QUEUED"]);
  });

  test("JM5: dois LIKELY no mesmo pedido → um só email", async () => {
    const f = await fixture("e");
    const t = Date.now() - 5 * 60_000;
    const r = await send(f, [jamEvent("JAMMING_SUSPECTED", LIKELY, t), jamEvent("JAMMING_SUSPECTED", LIKELY, t + 60_000)]);
    assert.equal(r.body.inserted, 2);
    assert.equal((await outboxFor(f)).length, 1);
    assert.deepEqual((await auditsFor(f)).map((a) => a.outcome), ["QUEUED", "DEDUPED"]);
  });

  test("JM6: nível diferente de \"LIKELY\" exato (minúsculas, em falta, não-texto) → sem email", async () => {
    const f = await fixture("f");
    const r = await send(f, [
      jamEvent("JAMMING_SUSPECTED", { level: "likely" }),
      jamEvent("JAMMING_SUSPECTED", { indicators: ["CELL_INTERFERENCE"] }),
      jamEvent("JAMMING_SUSPECTED", { level: ["LIKELY"] }),
      jamEvent("JAMMING_SUSPECTED", undefined),
      jamEvent("JAMMING_CLEARED", { level: "LIKELY" }),
    ]);
    assert.equal(r.body.inserted, 5);
    assert.equal((await outboxFor(f)).length, 0);
  });

  test("JM7: tipo desconhecido continua recusado (INVALID_TYPE)", async () => {
    const f = await fixture("g");
    const r = await send(f, [jamEvent("JAMMING_STARTED", LIKELY)]);
    assert.equal(r.status, 207);
    assert.equal(r.body.invalid, 1);
    assert.equal(r.body.results[0].reason, "INVALID_TYPE");
  });
});

describe("Aviso de bloqueio (serviço)", () => {
  test("JM8: falha ao colocar o email em envio → FAILED na auditoria, sem lançar erro", async () => {
    const f = await fixture("h");
    const outcome = await notifyJammingIfLikely(
      { eventDbId: -1, type: "JAMMING_SUSPECTED", vehicleId: f.vehicleId, deviceId: f.deviceId, occurredAt: new Date(), extra: LIKELY },
      { outbox: { enqueue: async () => { throw new Error("outbox em baixo"); } } },
    );
    assert.equal(outcome, "FAILED");
    assert.deepEqual((await auditsFor(f)).map((a) => a.outcome), ["FAILED"]);
  });

  test("JM9: veículo inexistente → NO_VEHICLE; tipos/níveis não aplicáveis → SKIPPED sem auditoria", async () => {
    const f = await fixture("i");
    const base = { eventDbId: -1, vehicleId: 2_000_000_000, deviceId: f.deviceId, occurredAt: new Date() };
    assert.equal(await notifyJammingIfLikely({ ...base, type: "JAMMING_SUSPECTED", extra: LIKELY }), "NO_VEHICLE");
    assert.equal(await notifyJammingIfLikely({ ...base, type: "JAMMING_SUSPECTED", extra: SUSPECTED }), "SKIPPED");
    assert.equal(await notifyJammingIfLikely({ ...base, type: "GNSS_LOST", extra: LIKELY }), "SKIPPED");
    assert.deepEqual((await auditsFor(f)).map((a) => a.outcome), ["NO_VEHICLE"]);
    assert.equal(isLikelyJamming("JAMMING_SUSPECTED", { level: "LIKELY" }), true);
    assert.equal(isLikelyJamming("JAMMING_CLEARED", { level: "LIKELY" }), false);
  });

  test("JM10: email escapa nome, marca e matrícula; não afirma roubo", () => {
    const { subject, html } = buildJammingEmail(new Date("2026-11-17T09:00:00Z"),
      { plate: "AA-00-<b>", brand: "<script>x</script>", model: "M&M", ownerName: "Ana \"<img src=x>\"" });
    assert.ok(subject.includes("AA-00-<b>"));                      // o assunto é texto simples
    assert.ok(!html.includes("<script>"));
    assert.ok(!html.includes("<img"));
    assert.ok(html.includes("&lt;script&gt;"));
    assert.ok(html.includes("M&amp;M"));
    assert.ok(html.includes("17/11/26, 09:00"));                   // hora de Lisboa (inverno = UTC), formato curto pt-PT
    assert.ok(/provável/.test(html));
    assert.ok(!/foi roubado|roubo confirmado/i.test(html));
  });

  test("JM11: janela de 30 min conta para os dois lados (evento atrasado mais antigo também deduplica)", async () => {
    const f = await fixture("j");
    const t0 = Date.now() - 60 * 60_000;
    assert.equal((await send(f, [jamEvent("JAMMING_SUSPECTED", LIKELY, t0)])).body.inserted, 1);
    // Chega depois, mas aconteceu antes (dentro de 30 min).
    assert.equal((await send(f, [jamEvent("JAMMING_SUSPECTED", LIKELY, t0 - JAMMING_ALERT_DEDUP_MS + 60_000)])).body.inserted, 1);
    assert.equal((await outboxFor(f)).length, 1);
  });

  test("JM12: bloqueador só de GPS com o carro parado e depois levado → email com o texto do GPS", async () => {
    const f = await fixture("k");
    const parked = { level: "LIKELY", indicators: ["GNSS_ABRUPT_LOSS", "GNSS_LOST_PARKED", "MOVED_WITHOUT_GNSS"],
      rssiDbm: -65.0, sinrDb: 15.0, csq: 22, registered: true, gnssLastSats: 9, gnssLostSec: 190 };
    assert.equal((await send(f, [jamEvent("JAMMING_SUSPECTED", parked)])).body.inserted, 1);
    const out = await outboxFor(f);
    assert.equal(out.length, 1);
    assert.match(out[0].subject, /provável bloqueio de sinal/);
    assert.match(out[0].htmlBody, /bloqueio de GPS/);
    assert.match(out[0].htmlBody, /antena/);
    assert.match(out[0].htmlBody, /veículo parado/);
    assert.ok(!/interferência forte/.test(out[0].htmlBody));
    // Só GNSS_LOST_PARKED (ainda parado): SUSPECTED, fica no histórico sem email.
    const g = await fixture("l");
    const susp = { level: "SUSPECTED", indicators: ["GNSS_ABRUPT_LOSS", "GNSS_LOST_PARKED"] };
    assert.equal((await send(g, [jamEvent("JAMMING_SUSPECTED", susp)])).body.inserted, 1);
    assert.equal((await outboxFor(g)).length, 0);
    // O texto da rede mantém-se para o caso de interferência (JM1) e para indicadores que não são lista.
    assert.ok(/interferência forte/.test(buildJammingEmail(new Date(), { plate: "AA-00-AA", brand: "B", model: "M", ownerName: "N" }).html));
    assert.equal(isParkedGnssLoss({ indicators: "MOVED_WITHOUT_GNSS" }), false);
    assert.equal(isParkedGnssLoss({ indicators: ["GNSS_LOST_PARKED"] }), false);
  });
});
