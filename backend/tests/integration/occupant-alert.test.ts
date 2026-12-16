/**
 * "Ninguém fica para trás" (alguém deixado no carro) e notificações push — OC1–OC12. Só sentrix_test.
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
  OccupantAlertService, parseCabinTemp, parseOwnerOutcome, buildOwnerEmail, buildEmergencyEmail, buildGuardianEmail,
  mapLink, GUARDIANS_AFTER_MS, EMERGENCY_AFTER_MS, EMERGENCY_TEMP_C,
} from "../../src/services/occupant/occupant-alert.service.js";
import { PushService, buildFcmBody, validateToken, type PushMessage } from "../../src/services/push/push.service.js";

const RUN = "oc" + Date.now().toString(36);
const PIN = "482910";
const DURESS = "735102";
const emails: string[] = [];
const userIds: number[] = [];
let other: { token: string };

interface Fx { userId: number; vehicleId: number; deviceId: number; token: string; deviceToken: string; email: string; plate: string }
async function fixture(tag: string, opts: { guardians?: number; emergencyEmail?: boolean } = {}): Promise<Fx> {
  const suffix = `${RUN}-${tag}`;
  const user = await createActiveTestUser(suffix, PIN);
  emails.push(user.email); userIds.push(user.id);
  const vehicle = await createTestVehicle(user.id, suffix);
  const device = await createTestDevice(vehicle.id, `SX-OC-${suffix}`.substring(0, 30));
  const deviceToken = await provisionDevice(device.id);
  for (let i = 1; i <= (opts.guardians ?? 0); i++) {
    await testPrisma.guardian.create({ data: { userId: user.id, name: `Guardiã ${i}`, email: `g${i}-${suffix}@test.sentrix.local` } });
  }
  if (opts.emergencyEmail) {
    await testPrisma.user.update({ where: { id: user.id }, data: { emergencyEmail: `sos-${suffix}@test.sentrix.local` } });
  }
  return { userId: user.id, vehicleId: vehicle.id, deviceId: device.id, token: generateToken(user.id), deviceToken, email: user.email, plate: vehicle.plate };
}

const req = (method: string, path: string, token: string, body?: unknown) => httpRequest({ method, path, headers: authHeader(token), body });
let seq = 0;
function ev(type: string, extra: Record<string, unknown>, atMs = Date.now() - 30_000) {
  seq++;
  return { eventId: `${RUN}-e${seq}`, sequenceNumber: seq, deviceTimestamp: new Date(atMs).toISOString(), type, metadata: extra };
}
const send = (f: Fx, ...events: ReturnType<typeof ev>[]) => req("POST", "/api/telemetry/sync-events", f.deviceToken, { events });
const alertsOf = (f: Fx) => testPrisma.occupantAlert.findMany({ where: { vehicleId: f.vehicleId }, orderBy: { id: "asc" } });
const outboxFor = (userId: number) => testPrisma.outboxEmail.findMany({ where: { userId }, orderBy: { id: "asc" }, select: { toAddress: true, subject: true, htmlBody: true } });
const at = (base: Date, ms: number) => () => new Date(base.getTime() + ms);

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
  const o = await createActiveTestUser(`${RUN}-other`, PIN);
  emails.push(o.email); userIds.push(o.id);
  other = { token: generateToken(o.id) };
});

after(async () => {
  await cleanupAuditLogs({ userIds });
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Regras e mensagens", () => {
  test("OC1: temperatura, resposta do dono, token e corpo do push são validados", () => {
    assert.equal(parseCabinTemp(31.26), 31.3);
    assert.equal(parseCabinTemp("42"), 42);
    for (const bad of [undefined, null, "", "abc", NaN, 150, -60, {}]) assert.equal(parseCabinTemp(bad), null);
    assert.equal(parseOwnerOutcome("RESCUED"), "RESCUED");
    assert.equal(parseOwnerOutcome("FALSE_ALARM"), "FALSE_ALARM");
    assert.equal(parseOwnerOutcome("SENSOR_CLEARED"), null);   // só o dispositivo fecha assim
    assert.throws(() => validateToken("curto"));
    assert.throws(() => validateToken("com espaços no meio do token aaaa"));
    assert.equal(validateToken(`  ${"a".repeat(40)}  `), "a".repeat(40));
    const urgent = buildFcmBody("tok", { title: "T", body: "B", urgent: true, data: { alertId: "1" } });
    assert.equal(urgent.message.android.priority, "HIGH");
    assert.equal(urgent.message.android.notification.channel_id, "sentrix_urgente");
    assert.equal(buildFcmBody("tok", { title: "T", body: "B" }).message.android.priority, "NORMAL");
  });

  test("OC2: os emails dizem o essencial: voltar ao carro, 112, localização e hospital", () => {
    const v = { plate: "AA-00-BB", brand: "Seat", model: "Ibiza", color: "branco", ownerName: "Rita <b>" };
    const o = buildOwnerEmail(v, new Date(), 33.4, false);
    assert.match(o.subject, /^URGENTE/);
    assert.ok(o.html.includes("33,4 °C") && o.html.includes("112") && o.html.includes("Já fui buscar"));
    assert.ok(o.html.includes("Rita &lt;b&gt;"));               // escapado
    assert.match(buildOwnerEmail(v, new Date(), null, true).subject, /atrasado/);
    const loc = { latitude: 41.15, longitude: -8.61, at: new Date() };
    const g = buildGuardianEmail(v, "João", new Date(), 30, loc);
    assert.ok(g.html.includes(mapLink(41.15, -8.61).replace(/&/g, "&")) || g.html.includes("openstreetmap.org"));
    const e = buildEmergencyEmail(v, "João", new Date(), 38, 39.5, loc, { name: "Hospital X", address: "Rua Y", latitude: 41, longitude: -8, distanceKm: 1.24 }, true);
    assert.match(e.subject, /^EMERGÊNCIA/);
    assert.ok(e.html.includes("Ligue 112") && e.html.includes("Hospital X") && e.html.includes("1,2 km") && e.html.includes("39,5 °C"));
    assert.ok(e.html.includes("temperatura dentro do carro chegou a um nível perigoso"));
  });
});

describe("Alerta a partir do dispositivo", () => {
  test("OC3: a proteção vem ligada por defeito; o evento abre o alerta e avisa o dono", async () => {
    const f = await fixture("a");
    const prot = await req("GET", `/api/vehicles/${f.vehicleId}/occupant-protection`, f.token);
    assert.equal(prot.status, 200);
    assert.equal(prot.body.protection.enabled, true);
    const r = await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 27.5, confidence: 90, trigger: "PHONE_AWAY" }));
    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 1);
    const [a] = await alertsOf(f);
    assert.equal(a.step, "OWNER");
    assert.equal(a.cabinTempC, 27.5);
    assert.equal(a.late, false);
    assert.ok(a.ownerNotifiedAt);
    const mail = await outboxFor(f.userId);
    assert.equal(mail.length, 1);
    assert.equal(mail[0].toAddress, f.email);
    assert.match(mail[0].subject, /URGENTE/);
    const act = await req("GET", `/api/vehicles/${f.vehicleId}/occupant-alerts/active`, f.token);
    assert.equal(act.status, 200);
    assert.equal(act.body.alert.id, a.id);
    assert.equal(act.body.alert.step, "OWNER");
    // Outra conta não vê o alerta.
    assert.equal((await req("GET", `/api/vehicles/${f.vehicleId}/occupant-alerts/active`, other.token)).body.alert, null);
    assert.equal((await req("GET", `/api/vehicles/${f.vehicleId}/occupant-protection`, other.token)).status, 404);
  });

  test("OC4: novas leituras atualizam o mesmo alerta (sem novo aviso ao dono)", async () => {
    const f = await fixture("b");
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 26 }));
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 29.2 }), ev("OCCUPANT_LEFT_BEHIND", { tempC: 28 }));
    const list = await alertsOf(f);
    assert.equal(list.length, 1);
    assert.equal(list[0].cabinTempC, 28);
    assert.equal(list[0].maxCabinTempC, 29.2);
    assert.equal((await outboxFor(f.userId)).length, 1);
  });

  test("OC5: escada — 2 min: guardiões e contacto de emergência; 5 min: emergência para todos (uma vez)", async () => {
    const f = await fixture("c", { guardians: 2, emergencyEmail: true });
    await testPrisma.vehicleLocation.create({ data: { vehicleId: f.vehicleId, deviceId: f.deviceId, latitude: 41.1496, longitude: -8.6109, deviceTimestamp: new Date() } });
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 25 }));
    const [a] = await alertsOf(f);
    const findPlace = async (kind: "hospital" | "police") => kind === "hospital"
      ? { name: "Hospital de Teste", address: null, latitude: 41.15500, longitude: -8.61500, distanceKm: 2 }
      : { name: "Esquadra de Teste", address: "Rua da Esquadra, 1", latitude: 41.14700, longitude: -8.60800, distanceKm: 0.6 };
    const pushes: PushMessage[] = [];
    const push = { sendToUser: async (_u: number, m: PushMessage) => { pushes.push(m); return 1; } };

    // Antes dos 2 min nada sobe.
    await new OccupantAlertService({ now: at(a.createdAt, GUARDIANS_AFTER_MS - 5_000), findPlace, push }).tick();
    assert.equal((await testPrisma.occupantAlert.findUniqueOrThrow({ where: { id: a.id } })).step, "OWNER");
    // 2 min: guardiões (2) + contacto de emergência.
    const s2 = new OccupantAlertService({ now: at(a.createdAt, GUARDIANS_AFTER_MS + 1_000), findPlace, push });
    await s2.tick();
    let row = await testPrisma.occupantAlert.findUniqueOrThrow({ where: { id: a.id } });
    assert.equal(row.step, "GUARDIANS");
    let mail = await outboxFor(f.userId);
    const helperMails = mail.filter((m) => m.toAddress !== f.email);
    assert.equal(helperMails.length, 3);
    assert.ok(helperMails.every((m) => /URGENTE/.test(m.subject)));
    assert.ok(helperMails.some((m) => m.toAddress.startsWith("sos-")));
    // Repetir o tick no mesmo minuto não repete avisos.
    await s2.tick();
    assert.equal((await outboxFor(f.userId)).length, mail.length);
    // 5 min: emergência para o dono e para os 3.
    const s5 = new OccupantAlertService({ now: at(a.createdAt, EMERGENCY_AFTER_MS + 1_000), findPlace, push });
    await s5.tick();
    row = await testPrisma.occupantAlert.findUniqueOrThrow({ where: { id: a.id } });
    assert.equal(row.step, "EMERGENCY");
    assert.ok(row.emergencyNotifiedAt);
    mail = await outboxFor(f.userId);
    const emerg = mail.filter((m) => /^EMERGÊNCIA/.test(m.subject));
    assert.equal(emerg.length, 4);
    assert.ok(emerg.every((m) => m.htmlBody.includes("Hospital de Teste") && m.htmlBody.includes("112") && m.htmlBody.includes("41.14960")));
    // O pedido para ligar 112 leva também a esquadra mais próxima, e ambos os locais com as coordenadas.
    assert.ok(emerg.every((m) => m.htmlBody.includes("Esquadra mais próxima") && m.htmlBody.includes("Esquadra de Teste")
      && m.htmlBody.includes("41.14700, -8.60800") && m.htmlBody.includes("41.15500, -8.61500")));
    await s5.tick();
    assert.equal((await outboxFor(f.userId)).filter((m) => /^EMERGÊNCIA/.test(m.subject)).length, 4);
    assert.ok(pushes.some((m) => m.title.startsWith("EMERGÊNCIA") && m.urgent));
    assert.equal(await testPrisma.auditLog.count({ where: { action: "OCCUPANT_ALERT_STEP", vehicleId: f.vehicleId } }), 2);
  });

  test("OC6: calor perigoso salta logo para a emergência", async () => {
    const f = await fixture("d", { guardians: 1 });
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: EMERGENCY_TEMP_C + 3 }));
    const [a] = await alertsOf(f);
    assert.equal(a.step, "EMERGENCY");
    assert.ok(a.guardiansNotifiedAt);
    const emerg = (await outboxFor(f.userId)).filter((m) => /^EMERGÊNCIA/.test(m.subject));
    assert.equal(emerg.length, 2);                               // dono + guardiã
    assert.ok(emerg[0].htmlBody.includes("nível perigoso"));
  });

  test("OC7: o dono responde «Não está ninguém»; quem foi avisado recebe o fim; não responde duas vezes", async () => {
    const f = await fixture("e", { guardians: 1 });
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 24 }));
    const [a] = await alertsOf(f);
    await new OccupantAlertService({ now: at(a.createdAt, GUARDIANS_AFTER_MS + 1_000), push: { sendToUser: async () => 0 } }).tick();
    const path = `/api/vehicles/${f.vehicleId}/occupant-alerts/${a.id}/respond`;
    assert.equal((await req("POST", path, f.token, { outcome: "SENSOR_CLEARED" })).status, 400);
    assert.equal((await req("POST", path, other.token, { outcome: "FALSE_ALARM" })).status, 404);
    assert.equal((await req("POST", path, f.token, { outcome: "FALSE_ALARM" })).status, 200);
    assert.equal((await req("POST", path, f.token, { outcome: "RESCUED" })).status, 404);
    const row = await testPrisma.occupantAlert.findUniqueOrThrow({ where: { id: a.id } });
    assert.equal(row.outcome, "FALSE_ALARM");
    assert.ok(row.resolvedAt);
    const end = (await outboxFor(f.userId)).filter((m) => /situação terminada/.test(m.subject));
    assert.equal(end.length, 1);
    assert.ok(end[0].htmlBody.includes("não estava ninguém"));
    // Terminado: o tick já não sobe e o histórico mostra-o.
    await new OccupantAlertService({ now: at(a.createdAt, EMERGENCY_AFTER_MS * 2), push: { sendToUser: async () => 0 } }).tick();
    assert.equal((await testPrisma.occupantAlert.findUniqueOrThrow({ where: { id: a.id } })).step, "GUARDIANS");
    const hist = await req("GET", `/api/vehicles/${f.vehicleId}/occupant-alerts`, f.token);
    assert.equal(hist.body.alerts[0].outcome, "FALSE_ALARM");
    assert.equal((await req("GET", `/api/vehicles/${f.vehicleId}/occupant-alerts/active`, f.token)).body.alert, null);
  });

  test("OC8: o dispositivo fecha o alerta quando o dono volta (sem avisar guardiões que nada sabiam)", async () => {
    const f = await fixture("f", { guardians: 1 });
    const t0 = Date.now() - 60_000;
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 22 }, t0));
    await send(f, ev("OCCUPANT_CLEARED", { reason: "OWNER_RETURNED" }, t0 + 30_000));
    const [a] = await alertsOf(f);
    assert.equal(a.outcome, "OWNER_RETURNED");
    assert.equal((await outboxFor(f.userId)).filter((m) => /terminada/.test(m.subject)).length, 0);
    // Um CLEARED sem alerta aberto não faz nada; um novo evento abre um alerta novo.
    assert.equal((await send(f, ev("OCCUPANT_CLEARED", { reason: "NO_PRESENCE" }))).status, 207);
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 22 }));
    assert.equal((await alertsOf(f)).length, 2);
  });

  test("OC9: evento muito atrasado (caixa negra) avisa só o dono e nunca escala", async () => {
    const f = await fixture("g", { guardians: 1 });
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 40 }, Date.now() - 25 * 60_000));
    const [a] = await alertsOf(f);
    assert.equal(a.late, true);
    assert.equal(a.step, "OWNER");                               // nem o calor o faz subir
    const mail = await outboxFor(f.userId);
    assert.equal(mail.length, 1);
    assert.match(mail[0].subject, /atrasado/);
    await new OccupantAlertService({ now: at(a.createdAt, EMERGENCY_AFTER_MS * 3), push: { sendToUser: async () => 0 } }).tick();
    assert.equal((await testPrisma.occupantAlert.findUniqueOrThrow({ where: { id: a.id } })).step, "OWNER");
    assert.equal((await outboxFor(f.userId)).length, 1);
  });
});

describe("Leituras repetidas", () => {
  test("OC13: a leitura repetida atualiza o alerta aberto, mas depois da resposta do dono não abre outro", async () => {
    const f = await fixture("k");
    const t0 = Date.now() - 90_000;
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 26 }, t0));
    await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 27.4, repeat: true }, t0 + 60_000));
    const [a] = await alertsOf(f);
    assert.equal(a.cabinTempC, 27.4);
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/occupant-alerts/${a.id}/respond`, f.token, { outcome: "FALSE_ALARM" })).status, 200);
    const r = await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 27.9, repeat: true }));
    assert.equal(r.body.inserted, 1);                            // fica na caixa negra
    assert.equal((await alertsOf(f)).length, 1);                  // mas não volta a acordar ninguém
    assert.equal((await outboxFor(f.userId)).length, 1);
  });
});

describe("Proteção ligada/desligada", () => {
  test("OC10: desligar pede o PIN; ligar não; desligada, o evento fica registado mas não avisa", async () => {
    const f = await fixture("h");
    const path = `/api/vehicles/${f.vehicleId}/occupant-protection`;
    assert.equal((await req("PUT", path, f.token, {})).status, 400);
    assert.equal((await req("PUT", path, f.token, { enabled: false, pin: "000000" })).status, 403);
    assert.equal((await req("PUT", path, other.token, { enabled: false, pin: PIN })).status, 404);
    const off = await req("PUT", path, f.token, { enabled: false, pin: PIN });
    assert.equal(off.status, 200);
    assert.equal(off.body.protection.enabled, false);
    const r = await send(f, ev("OCCUPANT_LEFT_BEHIND", { tempC: 30 }));
    assert.equal(r.body.inserted, 1);                            // o evento fica na caixa negra
    assert.equal((await alertsOf(f)).length, 0);
    assert.equal((await outboxFor(f.userId)).length, 0);
    assert.equal(await testPrisma.auditLog.count({ where: { action: "OCCUPANT_ALERT_IGNORED", vehicleId: f.vehicleId } }), 1);
    const on = await req("PUT", path, f.token, { enabled: true });
    assert.equal(on.body.protection.enabled, true);
  });

  test("OC11: com o PIN de coação parece desligar, mas continua ligada e os guardiões são avisados", async () => {
    const f = await fixture("i", { guardians: 1 });
    const set = await httpRequest({ method: "POST", path: "/api/security/duress-pin", headers: authHeader(f.token), body: { currentPin: PIN, duressPin: DURESS } });
    assert.ok(set.status === 200 || set.status === 204, `duress-pin: ${set.status}`);
    const r = await req("PUT", `/api/vehicles/${f.vehicleId}/occupant-protection`, f.token, { enabled: false, pin: DURESS });
    assert.equal(r.status, 200);
    assert.equal(r.body.protection.enabled, false);              // o que quem obriga vê
    const v = await testPrisma.vehicle.findUniqueOrThrow({ where: { id: f.vehicleId } });
    assert.equal(v.occupantProtection, true);                    // a verdade
    assert.equal(await testPrisma.alertEscalation.count({ where: { vehicleId: f.vehicleId, kind: "DURESS" } }), 1);
  });
});

describe("Notificações push", () => {
  test("OC12: registar/remover token; o envio apaga tokens inválidos; sem FCM não envia nada", async () => {
    const f = await fixture("j");
    const tok = `tok-${RUN}-`.padEnd(60, "x");
    assert.equal((await httpRequest({ method: "POST", path: "/api/push/tokens", headers: authHeader(f.token), body: { token: "x" } })).status, 400);
    const r = await httpRequest({ method: "POST", path: "/api/push/tokens", headers: authHeader(f.token), body: { token: tok } });
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, false);                          // FCM não configurado nos testes
    assert.equal(await testPrisma.pushToken.count({ where: { userId: f.userId } }), 1);

    const bad = `bad-${RUN}-`.padEnd(60, "y");
    await testPrisma.pushToken.create({ data: { userId: f.userId, token: bad } });
    const sent: string[] = [];
    const svc = new PushService({ sender: async (t) => { sent.push(t); return t === bad ? "INVALID_TOKEN" : "SENT"; } });
    assert.equal(await svc.sendToUser(f.userId, { title: "T", body: "B", urgent: true }), 1);
    assert.equal(sent.length, 2);
    assert.equal(await testPrisma.pushToken.count({ where: { token: bad } }), 0);
    assert.equal(await new PushService({ sender: null }).sendToUser(f.userId, { title: "T", body: "B" }), 0);

    // Remover: só o da própria conta.
    await httpRequest({ method: "POST", path: "/api/push/tokens/remove", headers: authHeader(other.token), body: { token: tok } });
    assert.equal(await testPrisma.pushToken.count({ where: { token: tok } }), 1);
    await httpRequest({ method: "POST", path: "/api/push/tokens/remove", headers: authHeader(f.token), body: { token: tok } });
    assert.equal(await testPrisma.pushToken.count({ where: { token: tok } }), 0);
  });
});
