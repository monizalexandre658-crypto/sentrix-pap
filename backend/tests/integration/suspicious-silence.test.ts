/**
 * Silêncio suspeito — SS1–SS9.
 * O dispositivo calou-se quando devia estar acordado (ignição ligada, roubo, coação, bloqueio, caixa aberta):
 * o watchdog avisa ao fim de ~10 min em vez de 2 × intervalo + 5 min.
 * Só sentrix_test (helpers.ts).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice, cleanupTestUser,
} from "./helpers.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { runWatchdog } from "../../src/services/watchdog/device-watchdog.service.js";
import { buildSilenceEmail, type SilenceAlertInput } from "../../src/services/watchdog/device-silence-alert.service.js";
import { assessSuspiciousSilence } from "../../src/services/watchdog/suspicious-silence.js";
import type { WatchdogConfig } from "../../src/config/watchdog.config.js";

// Limiar normal de 125 min (o de produção) e silêncio suspeito de 10 min.
const CFG: WatchdogConfig = {
  commLostThresholdMs: 125 * 60_000, gnssLostThresholdMs: 24 * 60 * 60_000, intervalMs: 5 * 60_000,
  suspiciousSilenceMs: 10 * 60_000,
};
const RUN = "ss" + Date.now().toString(36);
const emails: string[] = [];
const ago = (ms: number) => new Date(Date.now() - ms);
const MIN = 60_000;

interface Fx { userId: number; vehicleId: number; deviceId: number }
async function fixture(tag: string, silentMs: number): Promise<Fx> {
  const suffix = `${RUN}-${tag}`;
  const user = await createTestUser(suffix);
  emails.push(user.email);
  const vehicle = await createTestVehicle(user.id, suffix);
  const device = await createTestDevice(vehicle.id, `SX-SS-${suffix}`.substring(0, 30));
  await provisionDevice(device.id);
  await testPrisma.device.update({ where: { id: device.id }, data: { lastContactAt: ago(silentMs), lastGnssAt: ago(silentMs) } });
  return { userId: user.id, vehicleId: vehicle.id, deviceId: device.id };
}
const event = (f: Fx, type: "IGNITION_ON" | "IGNITION_OFF" | "JAMMING_SUSPECTED" | "JAMMING_CLEARED" | "TAMPER_DETECTED" | "THEFT_BUTTON",
  at: Date, source: "DEVICE" | "USER" = "DEVICE") =>
  testPrisma.vehicleEvent.create({ data: { vehicleId: f.vehicleId, type, source, occurredAt: at } });
const lostEvents = (f: Fx) => testPrisma.vehicleEvent.findMany({ where: { vehicleId: f.vehicleId, type: "COMMUNICATION_LOST" } });

async function runFor(f: Fx) {
  const notified: SilenceAlertInput[] = [];
  await runWatchdog(CFG, testPrisma, {
    getIntervals: async () => new Map(),
    notify: async (input) => { if (input.vehicleId === f.vehicleId) notified.push(input); return "QUEUED"; },
  });
  return notified;
}

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
});

after(async () => {
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Silêncio suspeito", () => {
  test("SS1: ignição ligada e 12 min calado → «Comunicação perdida» urgente, com a razão", async () => {
    const f = await fixture("ign", 12 * MIN);
    await event(f, "IGNITION_ON", ago(20 * MIN));
    const notified = await runFor(f);
    const lost = await lostEvents(f);
    assert.equal(lost.length, 1);
    assert.deepEqual(lost[0].metadata, { suspiciousSilence: true, reason: "IGNITION" });
    assert.equal(notified.length, 1);
    assert.equal(notified[0].suspiciousReason, "IGNITION");
  });

  test("SS2: ignição desligada e 12 min calado → nada (o dispositivo pode estar a dormir)", async () => {
    const f = await fixture("off", 12 * MIN);
    await event(f, "IGNITION_ON", ago(60 * MIN));
    await event(f, "IGNITION_OFF", ago(30 * MIN));
    assert.equal((await runFor(f)).length, 0);
    assert.equal((await lostEvents(f)).length, 0);
  });

  test("SS3: ignição ligada mas só 5 min calado → nada ainda", async () => {
    const f = await fixture("curto", 5 * MIN);
    await event(f, "IGNITION_ON", ago(10 * MIN));
    assert.equal((await runFor(f)).length, 0);
    assert.equal((await lostEvents(f)).length, 0);
  });

  test("SS4: modo Oficina com a ignição ligada → nada (ignição é normal na oficina)", async () => {
    const f = await fixture("oficina", 12 * MIN);
    await testPrisma.vehicleModeState.create({ data: { vehicleId: f.vehicleId, mode: "WORKSHOP" } });
    await event(f, "IGNITION_ON", ago(20 * MIN));
    assert.equal((await runFor(f)).length, 0);
  });

  test("SS5: roubo declarado → aviso mesmo em Oficina e sem ignição", async () => {
    const f = await fixture("roubo", 12 * MIN);
    await testPrisma.vehicleModeState.create({ data: { vehicleId: f.vehicleId, mode: "WORKSHOP" } });
    await event(f, "THEFT_BUTTON", ago(30 * MIN), "USER");
    const notified = await runFor(f);
    assert.equal(notified.length, 1);
    assert.equal(notified[0].suspiciousReason, "THEFT");
  });

  test("SS6: bloqueio de sinal em curso → JAMMING; depois de terminado → nada", async () => {
    const a = await fixture("jam", 12 * MIN);
    await event(a, "JAMMING_SUSPECTED", ago(13 * MIN));
    assert.deepEqual(await assessSuspiciousSilence(testPrisma, a.vehicleId, ago(12 * MIN)), { suspicious: true, reason: "JAMMING" });
    const b = await fixture("jamfim", 12 * MIN);
    await event(b, "JAMMING_SUSPECTED", ago(40 * MIN));
    await event(b, "JAMMING_CLEARED", ago(30 * MIN));
    assert.deepEqual(await assessSuspiciousSilence(testPrisma, b.vehicleId, ago(12 * MIN)), { suspicious: false, reason: null });
  });

  test("SS7: caixa aberta pouco antes do último contacto → TAMPER; aberta há horas → não conta", async () => {
    const a = await fixture("caixa", 12 * MIN);
    await event(a, "TAMPER_DETECTED", ago(15 * MIN));
    assert.equal((await assessSuspiciousSilence(testPrisma, a.vehicleId, ago(12 * MIN))).reason, "TAMPER");
    const b = await fixture("caixavelha", 12 * MIN);
    await event(b, "TAMPER_DETECTED", ago(5 * 60 * MIN));
    assert.equal((await assessSuspiciousSilence(testPrisma, b.vehicleId, ago(12 * MIN))).suspicious, false);
  });

  test("SS8: um «Comunicação perdida» aberto não gera outro na volta seguinte", async () => {
    const f = await fixture("repetido", 12 * MIN);
    await event(f, "IGNITION_ON", ago(20 * MIN));
    await runFor(f);
    const again = await runFor(f);
    assert.equal(again.length, 0);
    assert.equal((await lostEvents(f)).length, 1);
  });

  test("SS9: email do silêncio suspeito diz a situação e não afirma a causa", () => {
    const { subject, html } = buildSilenceEmail(
      { kind: "LOST", vehicleId: 1, deviceId: 1, at: new Date("2026-12-14T21:30:00Z"), suspiciousReason: "IGNITION" },
      { plate: "AA-00-AA", brand: "Marca", model: "Modelo", ownerName: "Ana" });
    assert.match(subject, /situação suspeita/);
    assert.match(html, /com a ignição ligada/);
    assert.match(html, /túnel/);
    const normal = buildSilenceEmail({ kind: "LOST", vehicleId: 1, deviceId: 1, at: new Date() },
      { plate: "AA-00-AA", brand: "Marca", model: "Modelo", ownerName: "Ana" });
    assert.doesNotMatch(normal.subject, /suspeita/);
  });
});
