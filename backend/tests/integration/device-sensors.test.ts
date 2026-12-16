/**
 * Eventos dos sensores do veículo (etapa 4) e avisos ao dono — SN1–SN9. Só sentrix_test (helpers.ts).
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
  notifySensorEvent, buildSensorEmail, isSensorAlert, SENSOR_ALERT_TYPES,
} from "../../src/services/telemetry/sensor-alert.service.js";

const RUN = "sn" + Date.now().toString(36);
const emails: string[] = [];
const deviceIds: number[] = [];

interface Fx { userId: number; vehicleId: number; deviceId: number; token: string; plate: string }
async function fixture(tag: string): Promise<Fx> {
  const suffix = `${RUN}-${tag}`;
  const user = await createTestUser(suffix);
  emails.push(user.email);
  const vehicle = await createTestVehicle(user.id, suffix);
  const device = await createTestDevice(vehicle.id, `SX-SN-${suffix}`.substring(0, 30));
  deviceIds.push(device.id);
  return { userId: user.id, vehicleId: vehicle.id, deviceId: device.id, token: await provisionDevice(device.id), plate: vehicle.plate };
}

let seq = 0;
function ev(type: string, extra: Record<string, unknown> | undefined, atMs = Date.now() - 60_000) {
  seq++;
  return { eventId: `${RUN}-e${seq}`, sequenceNumber: seq, deviceTimestamp: new Date(atMs).toISOString(), type, ...(extra ? { metadata: extra } : {}) };
}
const send = (f: Fx, events: unknown[]) =>
  httpRequest({ method: "POST", path: "/api/telemetry/sync-events", headers: authHeader(f.token), body: { events } });
const outboxFor = (f: Fx) => testPrisma.outboxEmail.findMany({ where: { userId: f.userId }, orderBy: { id: "asc" } });
const audits = (f: Fx) => testPrisma.auditLog.findMany({ where: { action: "DEVICE_SENSOR_ALERT", deviceId: f.deviceId }, orderBy: { id: "asc" } });
const ALERT = (o: Record<string, unknown> = {}) => ({ source: "VOLTAGE", supplyMv: 12450, mode: "PROTECTED", alert: true, ...o });

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
});

after(async () => {
  await testPrisma.auditLog.deleteMany({ where: { action: "DEVICE_SENSOR_ALERT", deviceId: { in: deviceIds } } });
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Eventos dos sensores", () => {
  test("SN1: os tipos novos são aceites e guardados com os metadados", async () => {
    const f = await fixture("a");
    const r = await send(f, [
      ev("ACCESS_SUSPECTED", ALERT({ dropMv: 150, baselineMv: 12600 })),
      ev("OBD_SESSION_DETECTED", { level: "HIGH_RISK", services: ["0x10", "0x27"], frames: 4, ignition: false, mode: "PROTECTED", alert: true }),
    ]);
    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 2);
    const obd = await testPrisma.vehicleEvent.findFirstOrThrow({ where: { vehicleId: f.vehicleId, type: "OBD_SESSION_DETECTED" } });
    assert.deepEqual((obd.metadata as { extra: { services: string[] } }).extra.services, ["0x10", "0x27"]);
    assert.equal(obd.source, "DEVICE");
  });

  test("SN2: alert:true → um email por tipo, com auditoria QUEUED", async () => {
    const f = await fixture("b");
    const t = Date.now() - 10 * 60_000;
    const r = await send(f, [
      ev("IGNITION_ON", ALERT(), t),
      ev("POWER_LOST", ALERT(), t + 1000),
      ev("ACCESS_SUSPECTED", ALERT(), t + 2000),
      ev("OBD_SESSION_DETECTED", { level: "HIGH_RISK", services: ["0x27"], mode: "PROTECTED", alert: true }, t + 3000),
    ]);
    assert.equal(r.body.inserted, 4);
    const out = await outboxFor(f);
    assert.equal(out.length, 4);
    assert.ok(out.every((o) => o.subject.includes(f.plate)));
    assert.match(out[0].subject, /ignição foi ligada/);
    assert.match(out[1].subject, /alimentação foi cortada/);
    assert.match(out[2].subject, /possível abertura/);
    assert.match(out[3].subject, /diagnóstico pela ficha OBD/);
    assert.match(out[3].htmlBody, /acesso de segurança/);
    assert.deepEqual((await audits(f)).map((a) => a.outcome), ["QUEUED", "QUEUED", "QUEUED", "QUEUED"]);
  });

  test("SN3: alert:false (ex.: modo Oficina), sem alert, ou tipos sem aviso → sem email nem auditoria", async () => {
    const f = await fixture("c");
    const r = await send(f, [
      ev("IGNITION_ON", ALERT({ mode: "WORKSHOP", alert: false })),
      ev("POWER_LOST", { supplyMv: 300 }),
      ev("ACCESS_SUSPECTED", ALERT({ alert: "true" })),
      ev("IGNITION_OFF", ALERT()),
      ev("POWER_RECOVERED", ALERT()),
    ]);
    assert.equal(r.body.inserted, 5);
    assert.equal((await outboxFor(f)).length, 0);
    assert.equal((await audits(f)).length, 0);
  });

  test("SN4: mesmo tipo a menos de 30 min → DEDUPED; tipos diferentes não se bloqueiam", async () => {
    const f = await fixture("d");
    const t = Date.now() - 3 * 60 * 60_000;
    await send(f, [ev("ACCESS_SUSPECTED", ALERT(), t)]);
    await send(f, [ev("ACCESS_SUSPECTED", ALERT(), t + 5 * 60_000)]);
    await send(f, [ev("ACCESS_SUSPECTED", ALERT(), t - 10 * 60_000)]);      // chega depois, aconteceu antes
    await send(f, [ev("IGNITION_ON", ALERT(), t + 6 * 60_000)]);
    await send(f, [ev("ACCESS_SUSPECTED", ALERT(), t + 2 * 60 * 60_000)]);
    assert.equal((await outboxFor(f)).length, 3);
    assert.deepEqual((await audits(f)).map((a) => a.outcome), ["QUEUED", "DEDUPED", "DEDUPED", "QUEUED", "QUEUED"]);
  });

  test("SN5: um evento com alert:false não conta para a deduplicação", async () => {
    const f = await fixture("e");
    const t = Date.now() - 60 * 60_000;
    await send(f, [ev("IGNITION_ON", ALERT({ alert: false }), t)]);
    await send(f, [ev("IGNITION_ON", ALERT(), t + 60_000)]);
    assert.equal((await outboxFor(f)).length, 1);
  });

  test("SN6: reenvio do mesmo evento (duplicate) não repete o email", async () => {
    const f = await fixture("f");
    const e = ev("POWER_LOST", ALERT());
    await send(f, [e]);
    assert.equal((await send(f, [e])).body.duplicate, 1);
    assert.equal((await outboxFor(f)).length, 1);
  });
});

describe("Acelerómetro e caixa", () => {
  test("SN11: MOVEMENT_DETECTED com alert:true → email com o texto do tipo (pancada, inclinação, reboque)", async () => {
    const f = await fixture("m");
    const t = Date.now() - 3 * 60 * 60_000;
    await send(f, [
      ev("MOVEMENT_DETECTED", { source: "ACCEL", kind: "TILT", tiltDeg: 6.2, mode: "PROTECTED", alert: true }, t),
      ev("MOVEMENT_DETECTED", { source: "ACCEL", kind: "IMPACT", peakMg: 900, mode: "PROTECTED", alert: true }, t + 60 * 60_000),
      ev("MOVEMENT_DETECTED", { source: "ACCEL", kind: "TOW", mode: "PROTECTED", alert: true }, t + 2 * 60 * 60_000),
      ev("MOVEMENT_DETECTED", { source: "ACCEL", kind: "MOTION", mode: "WORKSHOP", alert: false }, t + 2 * 60 * 60_000 + 60_000),
    ]);
    const out = await outboxFor(f);
    assert.equal(out.length, 3);
    assert.match(out[0].subject, /inclinado/);
    assert.match(out[0].htmlBody, /macaco/);
    assert.match(out[1].subject, /pancada/);
    assert.match(out[2].subject, /reboque/);
  });

  test("SN12: TAMPER_DETECTED (caixa aberta) → email; tipo desconhecido de movimento usa o texto geral", async () => {
    const f = await fixture("n");
    await send(f, [
      ev("TAMPER_DETECTED", { source: "CASE_SWITCH", mode: "WORKSHOP", alert: true }),
      ev("MOVEMENT_DETECTED", { source: "ACCEL", kind: "<script>", mode: "PROTECTED", alert: true }),
    ]);
    const out = await outboxFor(f);
    assert.equal(out.length, 2);
    assert.match(out[0].subject, /caixa do dispositivo foi aberta/);
    assert.match(out[1].subject, /mexeu-se/);
    assert.ok(!out[1].htmlBody.includes("<script>"));
  });
});

describe("Sessão OBD só sensível", () => {
  test("SN10: nível SENSITIVE (ex.: sessão estendida) → email sem afirmar acesso de segurança", async () => {
    const f = await fixture("h2");
    await send(f, [ev("OBD_SESSION_DETECTED", { level: "SENSITIVE", services: ["0x10"], mode: "PROTECTED", alert: true })]);
    const out = await outboxFor(f);
    assert.equal(out.length, 1);
    assert.match(out[0].subject, /diagnóstico pela ficha OBD/);
    assert.ok(!out[0].htmlBody.includes("acesso de segurança ou escrita"));
  });
});

describe("Aviso dos sensores (serviço)", () => {
  test("SN7: falha do outbox → FAILED; veículo inexistente → NO_VEHICLE; nunca lança", async () => {
    const f = await fixture("g");
    const base = { eventDbId: -1, type: "IGNITION_ON", vehicleId: f.vehicleId, deviceId: f.deviceId, occurredAt: new Date(), extra: ALERT() };
    assert.equal(await notifySensorEvent(base, { outbox: { enqueue: async () => { throw new Error("em baixo"); } } }), "FAILED");
    assert.equal(await notifySensorEvent({ ...base, vehicleId: 2_000_000_000 }), "NO_VEHICLE");
    assert.equal(await notifySensorEvent({ ...base, type: "JAMMING_SUSPECTED" }), "SKIPPED");
    assert.deepEqual((await audits(f)).map((a) => a.outcome), ["FAILED", "NO_VEHICLE"]);
  });

  test("SN8: isSensorAlert só com alert === true e tipos da lista", () => {
    assert.deepEqual([...SENSOR_ALERT_TYPES], ["IGNITION_ON", "POWER_LOST", "ACCESS_SUSPECTED", "OBD_SESSION_DETECTED", "MOVEMENT_DETECTED", "TAMPER_DETECTED",
      "IGNITION_WITHOUT_KEY", "PHONE_FORGOTTEN", "PHONE_LEFT_MOVING", "RELAY_SUSPECTED", "MOVING_WITHOUT_KEY"]);
    assert.equal(isSensorAlert("IGNITION_ON", { alert: true }), true);
    assert.equal(isSensorAlert("IGNITION_ON", { alert: 1 }), false);
    assert.equal(isSensorAlert("IGNITION_ON", undefined), false);
    assert.equal(isSensorAlert("GNSS_LOST", { alert: true }), false);
  });

  test("SN9: emails escapam os dados; OBD sem acesso de segurança não o afirma", () => {
    const v = { plate: "AA-<b>", brand: "<script>x</script>", model: "M&M", ownerName: "Ana <img src=x>" };
    for (const type of SENSOR_ALERT_TYPES) {
      const { html } = buildSensorEmail(type, new Date("2026-11-17T09:00:00Z"), false, v);
      assert.ok(!html.includes("<script>"));
      assert.ok(!html.includes("<img"));
      assert.ok(html.includes("M&amp;M"));
      assert.ok(html.includes("17/11/26, 09:00"));
    }
    assert.ok(!buildSensorEmail("OBD_SESSION_DETECTED", new Date(), false, v).html.includes("acesso de segurança ou escrita"));
    assert.ok(buildSensorEmail("OBD_SESSION_DETECTED", new Date(), true, v).html.includes("acesso de segurança ou escrita"));
    assert.ok(!/foi roubado|roubo confirmado/i.test(buildSensorEmail("ACCESS_SUSPECTED", new Date(), false, v).html));
    // O tipo de movimento (kind) só muda o texto dos emails de movimento.
    assert.match(buildSensorEmail("ACCESS_SUSPECTED", new Date(), false, v, "TILT").subject, /possível abertura/);
    assert.match(buildSensorEmail("MOVEMENT_DETECTED", new Date(), false, v, "TILT").subject, /inclinado/);
  });
});
