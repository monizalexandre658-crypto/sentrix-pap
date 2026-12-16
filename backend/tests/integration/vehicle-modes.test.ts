/**
 * Motor de modos (etapa 3) — MD1–MD14. Só sentrix_test (helpers.ts).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, cleanupAuditLogs, httpRequest, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import {
  VehicleModeService, validateModeRequest, buildModeEmail, distanceM, zoneReentryRadiusM,
} from "../../src/services/mode/vehicle-mode.service.js";

const RUN = "md" + Date.now().toString(36);
const PIN = "482910";
const emails: string[] = [];
const userIds: number[] = [];
let other: { token: string };

interface Fx { userId: number; vehicleId: number; deviceId: number; token: string; deviceToken: string; plate: string }
async function fixture(tag: string): Promise<Fx> {
  const suffix = `${RUN}-${tag}`;
  const user = await createActiveTestUser(suffix, PIN);
  emails.push(user.email); userIds.push(user.id);
  const vehicle = await createTestVehicle(user.id, suffix);
  const device = await createTestDevice(vehicle.id, `SX-MD-${suffix}`.substring(0, 30));
  const deviceToken = await provisionDevice(device.id);
  return { userId: user.id, vehicleId: vehicle.id, deviceId: device.id, token: generateToken(user.id), deviceToken, plate: vehicle.plate };
}

const getMode = (f: Fx, token = f.token) => httpRequest({ method: "GET", path: `/api/vehicles/${f.vehicleId}/mode`, headers: authHeader(token) });
const putMode = (f: Fx, body: unknown, token = f.token) =>
  httpRequest({ method: "PUT", path: `/api/vehicles/${f.vehicleId}/mode`, headers: authHeader(token), body });
const deviceMode = (f: Fx, body: unknown = {}) =>
  httpRequest({ method: "POST", path: "/api/telemetry/mode", headers: authHeader(f.deviceToken), body });
const modeEvents = (f: Fx) => testPrisma.vehicleEvent.findMany({ where: { vehicleId: f.vehicleId, type: "MODE_CHANGED" }, orderBy: { id: "asc" } });
const zoneEvents = (f: Fx) => testPrisma.vehicleEvent.findMany({
  where: { vehicleId: f.vehicleId, type: { in: ["GEOFENCE_EXIT", "GEOFENCE_ENTRY"] } }, orderBy: { id: "asc" },
});
const outboxFor = (f: Fx) => testPrisma.outboxEmail.findMany({ where: { userId: f.userId }, orderBy: { id: "asc" } });

// Centro da zona e pontos a distâncias conhecidas (para norte: 1° de latitude ≈ 111 195 m).
const C = { latitude: 41.15, longitude: -8.61 };
const north = (m: number) => ({ latitude: C.latitude + m / 111_195, longitude: C.longitude });
const WORKSHOP_ZONE = { mode: "WORKSHOP", durationMin: 120, zone: { ...C, radiusM: 500 }, pin: PIN };

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
  const o = await createActiveTestUser(`${RUN}-other`);
  emails.push(o.email); userIds.push(o.id);
  other = { token: generateToken(o.id) };
});

after(async () => {
  await cleanupAuditLogs({ userIds });
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Modo do veículo (dono)", () => {
  test("MD1: sem linha → PROTECTED versão 0; sem sessão 401; veículo alheio 404", async () => {
    const f = await fixture("a");
    const r = await getMode(f);
    assert.equal(r.status, 200);
    assert.equal(r.body.mode, "PROTECTED");
    assert.equal(r.body.label, "Protegido");
    assert.equal(r.body.version, 0);
    assert.equal(r.body.expiresAt, null);
    assert.equal(r.body.theftActive, false);
    assert.equal(r.body.device.inSync, true);
    assert.equal((await httpRequest({ method: "GET", path: `/api/vehicles/${f.vehicleId}/mode` })).status, 401);
    assert.equal((await getMode(f, other.token)).status, 404);
    assert.equal((await putMode(f, { mode: "LONG_ABSENCE" }, other.token)).status, 404);
    // Num veículo alheio o PIN nem chega a ser verificado: 404, e nenhuma tentativa gasta.
    const alien = await putMode(f, { ...WORKSHOP_ZONE, pin: "000000" }, other.token);
    assert.equal(alien.status, 404);
    assert.equal(await testPrisma.auditLog.count({ where: { action: "PIN_CHECK", vehicleId: f.vehicleId } }), 0);
  });

  test("MD2: Oficina sem PIN ou com PIN errado → 403 e auditoria; nada muda", async () => {
    const f = await fixture("b");
    const { pin: _p, ...noPin } = WORKSHOP_ZONE;
    const r1 = await putMode(f, noPin);
    assert.equal(r1.status, 403);
    assert.equal(r1.body.code, "PIN_REJECTED");
    const r2 = await putMode(f, { ...WORKSHOP_ZONE, pin: "000000" });
    assert.equal(r2.status, 403);
    assert.equal((await getMode(f)).body.mode, "PROTECTED");
    assert.equal((await modeEvents(f)).length, 0);
    const audits = await testPrisma.auditLog.count({ where: { action: "PIN_CHECK", outcome: "REJECTED", vehicleId: f.vehicleId } });
    assert.equal(audits, 2);
  });

  test("MD3: Oficina com PIN → versão 1, prazo, zona, evento MODE_CHANGED e auditoria", async () => {
    const f = await fixture("c");
    const t0 = Date.now();
    const r = await putMode(f, WORKSHOP_ZONE);
    assert.equal(r.status, 200);
    assert.equal(r.body.changed, true);
    assert.equal(r.body.mode, "WORKSHOP");
    assert.equal(r.body.version, 1);
    assert.deepEqual(r.body.zone, { ...C, radiusM: 500 });
    const exp = Date.parse(r.body.expiresAt);
    assert.ok(Math.abs(exp - (t0 + 120 * 60_000)) < 30_000);
    assert.equal(r.body.device.inSync, false);
    const ev = await modeEvents(f);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].source, "USER");
    const m = ev[0].metadata as Record<string, unknown>;
    assert.equal(m.from, "PROTECTED");
    assert.equal(m.to, "WORKSHOP");
    assert.equal(m.version, 1);
    assert.equal(await testPrisma.auditLog.count({ where: { action: "VEHICLE_MODE_CHANGED", outcome: "OK", vehicleId: f.vehicleId } }), 1);
  });

  test("MD4: validação do pedido", () => {
    const bad = [
      undefined, [], { mode: "OFF" }, { mode: "WORKSHOP" }, { mode: "WORKSHOP", durationMin: 9 },
      { mode: "WORKSHOP", durationMin: 7 * 24 * 60 + 1 }, { mode: "WORKSHOP", durationMin: 60.5 },
      { mode: "WORKSHOP", durationMin: 60, zone: { ...C, radiusM: 50 } },
      { mode: "WORKSHOP", durationMin: 60, zone: { latitude: 91, longitude: 0, radiusM: 500 } },
      { mode: "WORKSHOP", durationMin: 60, zone: { latitude: "41", longitude: 0, radiusM: 500 } },
      { mode: "LONG_ABSENCE", zone: { ...C, radiusM: 500 } }, { mode: "LONG_ABSENCE", durationMin: 91 * 24 * 60 },
      { mode: "PROTECTED", durationMin: 60 },
    ];
    for (const b of bad) assert.equal(validateModeRequest(b).ok, false, JSON.stringify(b));
    const good = [
      { mode: "PROTECTED" }, { mode: "LONG_ABSENCE" }, { mode: "LONG_ABSENCE", durationMin: 60 * 24 * 14 },
      { mode: "WORKSHOP", durationMin: 10 }, { mode: "WORKSHOP", durationMin: 40 }, { mode: "LONG_ABSENCE", durationMin: 3 * 24 * 60 },
      { mode: "WORKSHOP", durationMin: 7 * 24 * 60, zone: { ...C, radiusM: 20_000 } },
    ];
    for (const g of good) assert.equal(validateModeRequest(g).ok, true, JSON.stringify(g));
  });

  test("MD5: Ausência longa e Protegido não pedem PIN; Protegido repetido não muda a versão", async () => {
    const f = await fixture("d");
    const r1 = await putMode(f, { mode: "LONG_ABSENCE" });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.version, 1);
    assert.equal(r1.body.expiresAt, null);
    const r2 = await putMode(f, { mode: "PROTECTED" });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.version, 2);
    const r3 = await putMode(f, { mode: "PROTECTED" });
    assert.equal(r3.body.changed, false);
    assert.equal(r3.body.version, 2);
    assert.equal((await modeEvents(f)).length, 2);
    // Sair da Oficina para Protegido também não pede PIN.
    assert.equal((await putMode(f, WORKSHOP_ZONE)).status, 200);
    assert.equal((await putMode(f, { mode: "PROTECTED" })).status, 200);
  });

  test("MD6: roubo ativo → Oficina recusada (409, mesmo com PIN certo); Ausência longa aceite", async () => {
    const f = await fixture("e");
    await testPrisma.vehicleEvent.create({ data: { vehicleId: f.vehicleId, type: "THEFT_BUTTON", source: "USER" } });
    const r = await putMode(f, WORKSHOP_ZONE);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "THEFT_ACTIVE");
    const a = await putMode(f, { mode: "LONG_ABSENCE" });
    assert.equal(a.status, 200);
    assert.equal(a.body.theftActive, true);
  });
});

describe("Modo no dispositivo", () => {
  test("MD7: o dispositivo recebe o modo, diz a versão aplicada e o dono vê-a em sincronia", async () => {
    const f = await fixture("f");
    let d = await deviceMode(f);
    assert.equal(d.status, 200);
    assert.deepEqual([d.body.mode, d.body.version, d.body.expiresAt, d.body.sensitive, d.body.theftActive], ["PROTECTED", 0, null, false, false]);
    await putMode(f, { mode: "LONG_ABSENCE" });
    d = await deviceMode(f, { appliedVersion: 0 });
    assert.equal(d.body.mode, "LONG_ABSENCE");
    assert.equal(d.body.version, 1);
    assert.equal(d.body.sensitive, true);
    assert.equal((await getMode(f)).body.device.inSync, false);
    await deviceMode(f, { appliedVersion: 1 });
    const g = await getMode(f);
    assert.equal(g.body.device.appliedVersion, 1);
    assert.equal(g.body.device.inSync, true);
    // Versão maior do que a atual: ignorada.
    await deviceMode(f, { appliedVersion: 99 });
    assert.equal((await getMode(f)).body.device.appliedVersion, 1);
    assert.equal((await deviceMode(f, { appliedVersion: -1 })).status, 422);
    assert.equal((await deviceMode(f, { appliedVersion: "1" })).status, 422);
    assert.equal((await httpRequest({ method: "POST", path: "/api/telemetry/mode", body: {} })).status, 401);
  });

  test("MD8: roubo ativo → sensível no dispositivo mesmo em Protegido", async () => {
    const f = await fixture("g");
    await testPrisma.vehicleEvent.create({ data: { vehicleId: f.vehicleId, type: "THEFT_BUTTON", source: "USER" } });
    const d = await deviceMode(f);
    assert.equal(d.body.mode, "PROTECTED");
    assert.equal(d.body.theftActive, true);
    assert.equal(d.body.sensitive, true);
  });
});

describe("Fim do prazo", () => {
  test("MD9: prazo vencido → Protegido, evento SYSTEM, email; idempotente", async () => {
    const f = await fixture("h");
    await putMode(f, WORKSHOP_ZONE);
    const later = new VehicleModeService({ prisma: testPrisma, now: () => new Date(Date.now() + 121 * 60_000) });
    assert.equal(await later.expireIfDue(f.vehicleId), true);
    assert.equal(await later.expireIfDue(f.vehicleId), false);
    const s = await testPrisma.vehicleModeState.findUniqueOrThrow({ where: { vehicleId: f.vehicleId } });
    assert.equal(s.mode, "PROTECTED");
    assert.equal(s.version, 2);
    assert.equal(s.expiresAt, null);
    assert.equal(s.zoneRadiusM, null);
    const ev = await modeEvents(f);
    assert.equal(ev.length, 2);
    assert.equal(ev[1].source, "SYSTEM");
    assert.equal((ev[1].metadata as Record<string, unknown>).reason, "EXPIRED");
    const out = await outboxFor(f);
    assert.equal(out.length, 1);
    assert.match(out[0].subject, /modo Oficina terminou/);
    // Antes do prazo nada acontece.
    await putMode(f, WORKSHOP_ZONE);
    const before = new VehicleModeService({ prisma: testPrisma, now: () => new Date(Date.now() + 60 * 60_000) });
    assert.equal(await before.expireIfDue(f.vehicleId), false);
  });

  test("MD10: prazo vencido aplicado quando o dispositivo ou o dono perguntam (sem esperar pelo processo periódico)", async () => {
    const f = await fixture("i");
    await putMode(f, { mode: "LONG_ABSENCE", durationMin: 60 });
    await testPrisma.vehicleModeState.update({ where: { vehicleId: f.vehicleId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const d = await deviceMode(f);
    assert.equal(d.body.mode, "PROTECTED");
    assert.equal(d.body.version, 2);
    assert.equal(d.body.sensitive, false);
    assert.equal((await getMode(f)).body.mode, "PROTECTED");
    assert.equal((await outboxFor(f)).length, 1);
    // expireAllDue apanha os que faltam.
    const g = await fixture("i2");
    await putMode(g, { mode: "LONG_ABSENCE", durationMin: 60 });
    const later = new VehicleModeService({ prisma: testPrisma, now: () => new Date(Date.now() + 61 * 60_000) });
    assert.ok((await later.expireAllDue()) >= 1);
    assert.equal((await testPrisma.vehicleModeState.findUniqueOrThrow({ where: { vehicleId: g.vehicleId } })).mode, "PROTECTED");
  });
});

describe("Zona da oficina", () => {
  test("MD11: saída, sem repetição, margem no regresso, entrada; posições de antes do modo ignoradas", async () => {
    const f = await fixture("j");
    const svc = new VehicleModeService({ prisma: testPrisma });
    const tBefore = new Date(Date.now() - 60_000);
    await putMode(f, WORKSHOP_ZONE);
    const now = () => new Date();
    assert.equal(await svc.checkZone(f.vehicleId, { ...north(2000), measuredAt: tBefore }), null);   // antes do modo
    assert.equal(await svc.checkZone(f.vehicleId, { ...north(300), measuredAt: now() }), null);
    assert.equal(await svc.checkZone(f.vehicleId, { ...north(1000), measuredAt: now() }), "EXIT");
    assert.equal(await svc.checkZone(f.vehicleId, { ...north(1200), measuredAt: now() }), null);    // sem repetir
    assert.equal(await svc.checkZone(f.vehicleId, { ...north(480), measuredAt: now() }), null);     // dentro do raio, fora da margem
    assert.equal(await svc.checkZone(f.vehicleId, { ...north(100), measuredAt: now() }), "ENTRY");
    const ev = await zoneEvents(f);
    assert.deepEqual(ev.map((e) => e.type), ["GEOFENCE_EXIT", "GEOFENCE_ENTRY"]);
    assert.equal(ev[0].source, "SERVER");
    const m = ev[0].metadata as Record<string, unknown>;
    assert.equal(m.radiusM, 500);
    assert.ok(Math.abs((m.distanceM as number) - 1000) < 5);
    const out = await outboxFor(f);
    assert.equal(out.length, 1);
    assert.match(out[0].subject, /saiu da zona da oficina/);
    assert.equal(zoneReentryRadiusM(500), 450);
    assert.equal(zoneReentryRadiusM(100), 75);
    assert.ok(Math.abs(distanceM(C.latitude, C.longitude, north(1000).latitude, north(1000).longitude) - 1000) < 1);
  });

  test("MD12: as posições recebidas (/location e /sync) ativam a zona; sem zona ou fora da Oficina nada acontece", async () => {
    const f = await fixture("k");
    await putMode(f, WORKSHOP_ZONE);
    const ts = () => new Date().toISOString();
    const loc = await httpRequest({
      method: "POST", path: "/api/telemetry/location", headers: authHeader(f.deviceToken),
      body: { positionId: `${RUN}-k1`, deviceTimestamp: ts(), ...north(2000), accuracy: 5 },
    });
    assert.equal(loc.status, 201);
    assert.deepEqual((await zoneEvents(f)).map((e) => e.type), ["GEOFENCE_EXIT"]);
    const sync = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", headers: authHeader(f.deviceToken),
      body: { positions: [
        { positionId: `${RUN}-k2`, deviceTimestamp: new Date(Date.now() - 5000).toISOString(), ...north(3000), accuracy: 5 },
        { positionId: `${RUN}-k3`, deviceTimestamp: ts(), ...north(50), accuracy: 5 },
      ] },
    });
    assert.equal(sync.status, 207);
    assert.deepEqual((await zoneEvents(f)).map((e) => e.type), ["GEOFENCE_EXIT", "GEOFENCE_ENTRY"]);

    const g = await fixture("k2");
    await putMode(g, { mode: "WORKSHOP", durationMin: 60, pin: PIN });                 // sem zona
    const svc = new VehicleModeService({ prisma: testPrisma });
    assert.equal(await svc.checkZone(g.vehicleId, { ...north(5000), measuredAt: new Date() }), null);
    await putMode(g, { mode: "LONG_ABSENCE" });
    assert.equal(await svc.checkZone(g.vehicleId, { ...north(5000), measuredAt: new Date() }), null);
    assert.equal((await zoneEvents(g)).length, 0);
  });

  test("MD13: fim do prazo fora da zona → o email avisa; checkZone nunca lança", async () => {
    const f = await fixture("l");
    await putMode(f, WORKSHOP_ZONE);
    const svc = new VehicleModeService({ prisma: testPrisma });
    await svc.checkZone(f.vehicleId, { ...north(1500), measuredAt: new Date() });
    const later = new VehicleModeService({ prisma: testPrisma, now: () => new Date(Date.now() + 121 * 60_000) });
    await later.expireIfDue(f.vehicleId);
    const out = await outboxFor(f);
    assert.equal(out.length, 2);
    assert.match(out[1].htmlBody, /fora da zona/);
    const broken = new VehicleModeService({ prisma: { vehicleModeState: { findUnique: async () => { throw new Error("BD em baixo"); } } } as never });
    assert.equal(await broken.checkZone(f.vehicleId, { ...north(1500), measuredAt: new Date() }), null);
  });

  test("MD14: emails escapam os dados do dono e do veículo", () => {
    const v = { plate: "AA-00-<b>", brand: "<script>x</script>", model: "M&M", ownerName: "Ana \"<img src=x>\"" };
    for (const kind of ["EXPIRED", "ZONE_EXIT"] as const) {
      const { html } = buildModeEmail(kind, v, { at: new Date("2026-11-17T09:00:00Z"), mode: "WORKSHOP", outsideZone: true, distanceM: 812.4, radiusM: 500 });
      assert.ok(!html.includes("<script>"));
      assert.ok(!html.includes("<img"));
      assert.ok(html.includes("M&amp;M"));
      assert.ok(html.includes("17/11/26, 09:00"));
    }
  });
});
