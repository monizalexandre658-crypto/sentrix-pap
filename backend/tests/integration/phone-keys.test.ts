/**
 * Telemóvel do dono como chave, PIN de coação, guardiões e cadeia de avisos — PK1–PK14. Só sentrix_test.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, cleanupAuditLogs, httpRequest, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { sealSecret, openSecret } from "../../src/lib/secret-box.js";
import { deviceKeyId, validateLabel, MAX_ACTIVE_PHONE_KEYS } from "../../src/services/phonekey/phone-key.service.js";
import {
  AlertEscalationService, buildGuardianEmail, ESCALATION_DELAY_MS,
} from "../../src/services/phonekey/alert-escalation.service.js";
import { validateGuardian } from "../../src/services/phonekey/guardian.service.js";

const RUN = "pk" + Date.now().toString(36);
const PIN = "482910";
const DURESS = "735102";
const emails: string[] = [];
const userIds: number[] = [];
let other: { token: string };

interface Fx { userId: number; vehicleId: number; deviceId: number; token: string; deviceToken: string; serial: string; plate: string }
async function fixture(tag: string, withDevice = true): Promise<Fx> {
  const suffix = `${RUN}-${tag}`;
  const user = await createActiveTestUser(suffix, PIN);
  emails.push(user.email); userIds.push(user.id);
  const vehicle = await createTestVehicle(user.id, suffix);
  const serial = `SX-PK-${suffix}`.substring(0, 30);
  let deviceId = 0, deviceToken = "";
  if (withDevice) {
    const device = await createTestDevice(vehicle.id, serial);
    deviceId = device.id;
    deviceToken = await provisionDevice(device.id);
  }
  return { userId: user.id, vehicleId: vehicle.id, deviceId, token: generateToken(user.id), deviceToken, serial, plate: vehicle.plate };
}

const req = (method: string, path: string, token: string, body?: unknown) => httpRequest({ method, path, headers: authHeader(token), body });
const register = (f: Fx, label = "Telemóvel", pin = PIN, token = f.token) =>
  req("POST", `/api/vehicles/${f.vehicleId}/phone-keys`, token, { label, pin });
const deviceMode = (f: Fx) => req("POST", "/api/telemetry/mode", f.deviceToken, {});
const outboxTo = (to: string) => testPrisma.outboxEmail.findMany({ where: { toAddress: to }, orderBy: { id: "asc" } });

let seq = 0;
function ev(type: string, extra: Record<string, unknown>, atMs = Date.now() - 60_000) {
  seq++;
  return { eventId: `${RUN}-e${seq}`, sequenceNumber: seq, deviceTimestamp: new Date(atMs).toISOString(), type, metadata: extra };
}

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

describe("Cifra dos segredos e identificadores", () => {
  test("PK1: secret-box cifra com etiqueta (adulterar falha) e o identificador do dispositivo é estável", () => {
    const plain = Buffer.alloc(32, 7);
    const a = sealSecret(plain), b = sealSecret(plain);
    assert.notEqual(a, b);                                     // IV aleatório
    assert.ok(!a.includes(plain.toString("base64")));
    assert.deepEqual(openSecret(a), plain);
    const raw = Buffer.from(a.slice(3), "base64"); raw[raw.length - 1] ^= 1;
    assert.throws(() => openSecret(a.slice(0, 3) + raw.toString("base64")));
    assert.throws(() => openSecret("zz:" + a.slice(3)));
    const id = deviceKeyId("SX-0001");
    assert.equal(id.length, 32);
    assert.equal(id, createHash("sha256").update("SXK-DEVICE:SX-0001").digest().subarray(0, 16).toString("hex"));
    assert.notEqual(id, deviceKeyId("SX-0002"));
    assert.equal(validateLabel("  Pixel  "), "Pixel");
    assert.throws(() => validateLabel(""));
    assert.throws(() => validateLabel("<b>"));
    assert.throws(() => validateLabel("x".repeat(41)));
  });
});

describe("Telemóveis-chave", () => {
  test("PK2: registar pede PIN; devolve os segredos uma vez; a lista não os mostra; guardados cifrados", async () => {
    const f = await fixture("a");
    assert.equal((await register(f, "Pixel", "000000")).status, 403);
    assert.equal((await register(f, "Pixel", PIN, other.token)).status, 404);
    assert.equal(await testPrisma.auditLog.count({ where: { action: "PIN_CHECK", vehicleId: f.vehicleId } }), 1);  // só o do dono
    const r = await register(f, "Pixel");
    assert.equal(r.status, 201);
    const k = r.body.phoneKey;
    assert.equal(k.keyIndex, 1);
    assert.equal(k.deviceId, deviceKeyId(f.serial));
    assert.equal(Buffer.from(k.presenceSecret, "base64").length, 32);
    assert.equal(Buffer.from(k.authSecret, "base64").length, 32);
    assert.notEqual(k.presenceSecret, k.authSecret);
    const list = await req("GET", `/api/vehicles/${f.vehicleId}/phone-keys`, f.token);
    assert.equal(list.status, 200);
    assert.equal(list.body.phoneKeys.length, 1);
    assert.equal(list.body.phoneKeys[0].label, "Pixel");
    assert.ok(!JSON.stringify(list.body).includes(k.authSecret));
    const row = await testPrisma.phoneKey.findFirstOrThrow({ where: { vehicleId: f.vehicleId } });
    assert.ok(!row.authSecretEnc.includes(k.authSecret));
    assert.equal(openSecret(row.authSecretEnc).toString("base64"), k.authSecret);
    assert.equal((await req("GET", `/api/vehicles/${f.vehicleId}/phone-keys`, other.token)).status, 404);
  });

  test("PK3: o dispositivo recebe só os ativos com os segredos; revogar tira-o da lista", async () => {
    const f = await fixture("b");
    const a = (await register(f, "A")).body.phoneKey;
    const b = (await register(f, "B")).body.phoneKey;
    let d = await deviceMode(f);
    assert.equal(d.status, 200);
    assert.deepEqual(d.body.phoneKeys.map((p: { index: number }) => p.index), [1, 2]);
    assert.equal(d.body.phoneKeys[0].authSecret, a.authSecret);
    assert.equal(d.body.phoneKeys[1].presenceSecret, b.presenceSecret);
    const rv = await req("POST", `/api/vehicles/${f.vehicleId}/phone-keys/${a.id}/revoke`, f.token, { pin: PIN, stolen: true });
    assert.equal(rv.status, 200);
    assert.equal(rv.body.phoneKey.revokedReason, "STOLEN");
    d = await deviceMode(f);
    assert.deepEqual(d.body.phoneKeys.map((p: { index: number }) => p.index), [2]);
    // Revogar de novo: igual (idempotente). Revogar sem PIN: 403. Chave de outro veículo: 404.
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/phone-keys/${a.id}/revoke`, f.token, { pin: PIN })).body.phoneKey.revokedReason, "STOLEN");
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/phone-keys/${b.id}/revoke`, f.token, { pin: "111111" })).status, 403);
    const g = await fixture("b2");
    assert.equal((await req("POST", `/api/vehicles/${g.vehicleId}/phone-keys/${b.id}/revoke`, g.token, { pin: PIN })).status, 404);
    // Um registo novo nunca reutiliza o número 1.
    assert.equal((await register(f, "C")).body.phoneKey.keyIndex, 3);
  });

  test("PK4: máximo de 4 ativos; sem dispositivo não regista; nome inválido 400", async () => {
    const f = await fixture("c");
    for (let i = 0; i < MAX_ACTIVE_PHONE_KEYS; i++) assert.equal((await register(f, `T${i}`)).status, 201);
    const r = await register(f, "Quinto");
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "LIMIT");
    assert.equal((await register(f, "")).status, 400);
    const n = await fixture("c2", false);
    assert.equal((await register(n, "X")).status, 409);
    // Veículo sem telemóveis: o dispositivo recebe uma lista vazia.
    const e = await fixture("c3");
    assert.deepEqual((await deviceMode(e)).body.phoneKeys, []);
  });
});

describe("PIN de coação", () => {
  test("PK5: definir pede o PIN normal e tem de ser diferente; o PIN normal não pode passar a ser igual", async () => {
    const f = await fixture("d");
    const set = (body: unknown) => req("POST", "/api/security/duress-pin", f.token, body);
    assert.equal((await req("GET", "/api/security/duress-pin", f.token)).body.configured, false);
    assert.equal((await set({ currentPin: "000000", duressPin: DURESS })).status, 403);
    assert.equal((await set({ currentPin: PIN, duressPin: PIN })).status, 400);
    assert.equal((await set({ currentPin: PIN, duressPin: "111111" })).status, 400);       // dígitos repetidos
    assert.equal((await set({ currentPin: PIN, duressPin: DURESS })).status, 200);
    assert.equal((await req("GET", "/api/security/duress-pin", f.token)).body.configured, true);
    const ch = await req("POST", "/api/auth/change-pin", f.token, { currentPin: PIN, newPin: DURESS });
    assert.equal(ch.status, 400);
    assert.match(ch.body.message, /coação/);
  });

  test("PK6: coação no modo Oficina — a app vê Oficina; o dispositivo recebe roubo; guardiões avisados logo", async () => {
    const f = await fixture("e");
    await req("POST", "/api/security/duress-pin", f.token, { currentPin: PIN, duressPin: DURESS });
    const gEmail = `guard-${RUN}-e@sentrix-test.local`;
    assert.equal((await req("POST", "/api/security/guardians", f.token, { name: "Ana", email: gEmail })).status, 201);
    const r = await req("PUT", `/api/vehicles/${f.vehicleId}/mode`, f.token, { mode: "WORKSHOP", durationMin: 60, pin: DURESS });
    assert.equal(r.status, 200);
    assert.equal(r.body.mode, "WORKSHOP");
    assert.equal(r.body.theftActive, false);                                     // nada na resposta
    const view = await req("GET", `/api/vehicles/${f.vehicleId}/mode`, f.token);
    assert.equal(view.body.mode, "WORKSHOP");
    assert.equal(view.body.theftActive, false);                                  // nada na aplicação
    const d = await deviceMode(f);
    assert.equal(d.body.mode, "WORKSHOP");
    assert.equal(d.body.theftActive, true);                                      // o dispositivo fica em roubo
    assert.equal(d.body.sensitive, true);
    const mails = await outboxTo(gEmail);
    assert.equal(mails.length, 1);
    assert.match(mails[0].subject, /alerta/);
    assert.match(mails[0].htmlBody, /coação/);
    assert.equal(await testPrisma.outboxEmail.count({ where: { toAddress: emails[emails.length - 1] } }), 0);   // nada ao dono
    assert.equal((await req("GET", `/api/vehicles/${f.vehicleId}/alerts/pending`, f.token)).body.alerts.length, 0);  // não aparece
    // Nenhuma tentativa de PIN gasta.
    assert.equal(await testPrisma.auditLog.count({ where: { action: "PIN_CHECK", vehicleId: f.vehicleId } }), 0);
    // Terminar: o PIN de coação não serve; o normal sim.
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/duress/clear`, f.token, { pin: DURESS })).status, 403);
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/duress/clear`, f.token, { pin: PIN })).status, 200);
    assert.equal((await deviceMode(f)).body.theftActive, false);
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/duress/clear`, f.token, { pin: PIN })).status, 409);
  });

  test("PK7: coação ao registar um telemóvel — regista (parece normal) e avisa; sem PIN de coação definido, um PIN errado é só errado", async () => {
    const f = await fixture("f");
    await req("POST", "/api/security/duress-pin", f.token, { currentPin: PIN, duressPin: DURESS });
    const r = await register(f, "Ladrão", DURESS);
    assert.equal(r.status, 201);
    assert.equal((await deviceMode(f)).body.theftActive, true);
    assert.equal(await testPrisma.auditLog.count({ where: { action: "DURESS_TRIGGERED", vehicleId: f.vehicleId } }), 1);
    const g = await fixture("f2");
    assert.equal((await register(g, "X", DURESS)).status, 403);
    assert.equal((await deviceMode(g)).body.theftActive, false);
  });
});

describe("Guardiões e cadeia de avisos", () => {
  test("PK8: guardiões — validação, máximo 3, sem duplicados, não o próprio, remover só os seus", async () => {
    const f = await fixture("g");
    const add = (body: unknown, token = f.token) => req("POST", "/api/security/guardians", token, body);
    assert.equal((await add({ name: "", email: "a@b.pt" })).status, 400);
    assert.equal((await add({ name: "A", email: "não-é-email" })).status, 400);
    assert.equal((await add({ name: "<x>", email: "a@b.pt" })).status, 400);
    assert.equal((await add({ name: "Eu", email: emails[emails.length - 1] })).status, 400);
    const ids: number[] = [];
    for (const n of [1, 2, 3]) {
      const r = await add({ name: `G${n}`, email: `G${n}-${RUN}@Sentrix-Test.local` });
      assert.equal(r.status, 201);
      assert.equal(r.body.guardian.email, `g${n}-${RUN}@sentrix-test.local`);        // normalizado
      ids.push(r.body.guardian.id);
    }
    assert.equal((await add({ name: "G4", email: `g4-${RUN}@sentrix-test.local` })).status, 400);
    assert.equal((await req("DELETE", `/api/security/guardians/${ids[0]}`, other.token)).status, 404);
    assert.equal((await req("DELETE", `/api/security/guardians/${ids[0]}`, f.token)).status, 200);
    assert.equal((await add({ name: "G2 outra vez", email: `g2-${RUN}@sentrix-test.local` })).status, 400);
    assert.equal((await req("GET", "/api/security/guardians", f.token)).body.guardians.length, 2);
    assert.throws(() => validateGuardian(null));
  });

  test("PK9: eventos novos aceites; IGNITION_WITHOUT_KEY com alerta → email ao dono e alerta por confirmar", async () => {
    const f = await fixture("h");
    const r = await req("POST", "/api/telemetry/sync-events", f.deviceToken, { events: [
      ev("IGNITION_WITHOUT_KEY", { ownerPresent: true, mode: "PROTECTED", alert: true }),
      ev("PHONE_FORGOTTEN", { mode: "PROTECTED", alert: true }, Date.now() - 50_000),
      ev("RELAY_SUSPECTED", { mode: "PROTECTED", alert: false }, Date.now() - 40_000),
    ] });
    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 3);
    const owner = await testPrisma.outboxEmail.findMany({ where: { userId: f.userId }, orderBy: { id: "asc" } });
    assert.equal(owner.length, 2);                                                // RELAY com alert:false: só histórico
    assert.match(owner[0].subject, /ignição ligada sem a sua chave/);
    assert.match(owner[0].htmlBody, /Confirme na aplicação/);
    assert.ok(!/Confirme na aplicação/.test(owner[1].htmlBody));                // esquecido não entra na cadeia
    const pending = await req("GET", `/api/vehicles/${f.vehicleId}/alerts/pending`, f.token);
    assert.equal(pending.body.alerts.length, 1);
    assert.equal(pending.body.alerts[0].kind, "IGNITION_WITHOUT_KEY");
    assert.equal(pending.body.alerts[0].guardiansNotified, false);
  });

  test("PK10: sem confirmação em 10 min → guardiões; confirmado → não; cada alerta só uma vez", async () => {
    const f = await fixture("i");
    const gEmail = `guard-${RUN}-i@sentrix-test.local`;
    await req("POST", "/api/security/guardians", f.token, { name: "Rui", email: gEmail });
    await req("POST", "/api/telemetry/sync-events", f.deviceToken, { events: [
      ev("PHONE_LEFT_MOVING", { mode: "PROTECTED", alert: true }),
      ev("TAMPER_DETECTED", { source: "TAMPER", mode: "PROTECTED", alert: true }, Date.now() - 30_000),
    ] });
    const [a, b] = (await req("GET", `/api/vehicles/${f.vehicleId}/alerts/pending`, f.token)).body.alerts
      .sort((x: { id: number }, y: { id: number }) => x.id - y.id);
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/alerts/${b.id}/ack`, f.token)).status, 200);
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/alerts/${b.id}/ack`, f.token)).status, 200);   // idempotente
    assert.equal((await req("POST", `/api/vehicles/${f.vehicleId}/alerts/${b.id}/ack`, other.token)).status, 404);
    const early = new AlertEscalationService({ now: () => new Date(Date.now() + ESCALATION_DELAY_MS - 60_000) });
    await early.escalateDue();
    assert.equal((await outboxTo(gEmail)).length, 0);                            // ainda não
    // Dois processos ao mesmo tempo (dois servidores, ou um atraso no relógio): só um envia.
    const late = new AlertEscalationService({ now: () => new Date(Date.now() + ESCALATION_DELAY_MS + 60_000) });
    const late2 = new AlertEscalationService({ now: () => new Date(Date.now() + ESCALATION_DELAY_MS + 60_000) });
    await Promise.all([late.escalateDue(), late2.escalateDue(), late.escalateDue()]);
    await late.escalateDue();
    const mails = await outboxTo(gEmail);
    assert.equal(mails.length, 1);                                               // só o não confirmado, uma vez
    assert.match(mails[0].htmlBody, /deixou o carro enquanto o carro andava/);
    const left = (await req("GET", `/api/vehicles/${f.vehicleId}/alerts/pending`, f.token)).body.alerts;
    assert.equal(left.length, 1);
    assert.equal(left[0].id, a.id);
    assert.equal(left[0].guardiansNotified, true);
    // A reserva é condicional: já escalado (a) ou já confirmado (b) nunca volta a ser reservado.
    assert.equal(await late.claim(a.id), false);
    assert.equal(await late.claim(b.id), false);
  });

  test("PK11: email ao guardião escapa o texto e não afirma um crime", () => {
    const m = buildGuardianEmail("DURESS", new Date("2026-11-21T10:00:00Z"),
      { plate: "AA-00-<b>", brand: "M&M", model: "X", ownerName: "<script>João</script>" }, "Ana <i>");
    assert.ok(!m.html.includes("<script>"));
    assert.ok(m.html.includes("&lt;script&gt;"));
    assert.ok(m.html.includes("M&amp;M"));
    assert.ok(m.html.includes("Ana &lt;i&gt;"));
    assert.match(m.html, /ligue 112/);
    assert.match(m.html, /não confirma um crime/);
    const n = buildGuardianEmail("RELAY_SUSPECTED", new Date(), { plate: "AA", brand: "B", model: "M", ownerName: "Rui" }, "Ana");
    assert.match(n.subject, /não confirmou/);
  });
});
