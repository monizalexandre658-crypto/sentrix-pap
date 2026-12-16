/**
 * Email de emergência e envio dos relatórios do roubo em PDF ao contacto de emergência — TS1–TS9.
 * Só sentrix_test. O envio imediato está desligado nos testes (helpers.ts): os emails ficam na fila (outbox).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma, createActiveTestUser, createTestVehicle,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { validateEmergencyEmail } from "../../src/services/user.service.js";
import { parseAttachments, OutboxService } from "../../src/services/outbox.service.js";
import { EmailService } from "../../src/services/email.service.js";
import { publicAppOrigin, theftPeriod, THEFT_LOOKBACK_MS, SHARE_RESEND_AFTER_MS } from "../../src/services/report/theft-share.service.js";
import { REPORT_MAX_DAYS } from "../../src/services/ledger/event-ledger.service.js";
import { verdictText, eventLabel } from "../../src/lib/report-pdf.js";
import { PinService } from "../../src/services/pin.service.js";

const RUN = "ts" + Date.now().toString(36);
const emails: string[] = [];

interface Fx { userId: number; vehicleId: number; token: string; plate: string; email: string }
async function fixture(tag: string, emergencyEmail: string | null = `contacto-${RUN}-${tag}@sentrix-test.local`): Promise<Fx> {
  const u = await createActiveTestUser(`${RUN}-${tag}`);
  emails.push(u.email);
  if (emergencyEmail) await testPrisma.user.update({ where: { id: u.id }, data: { emergencyEmail } });
  const v = await createTestVehicle(u.id, `${RUN}-${tag}`);
  return { userId: u.id, vehicleId: v.id, token: generateToken(u.id), plate: v.plate, email: u.email };
}
async function declare(f: Fx, atMs = Date.now() - 10 * 60_000) {
  await testPrisma.vehicleEvent.create({ data: {
    vehicleId: f.vehicleId, type: "MOVEMENT_DETECTED", source: "DEVICE", occurredAt: new Date(atMs - 30 * 60_000),
    latitude: 41.15, longitude: -8.61, metadata: { eventId: `${RUN}-mv-${f.vehicleId}` },
  } });
  return testPrisma.vehicleEvent.create({ data: {
    vehicleId: f.vehicleId, type: "THEFT_BUTTON", source: "USER", occurredAt: new Date(atMs), metadata: {},
  } });
}
const share = (f: Fx, token = f.token) =>
  httpRequest({ method: "POST", path: `/api/vehicles/${f.vehicleId}/theft-report/share`, headers: authHeader(token) });

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
});
after(async () => {
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Email de emergência", () => {
  test("TS1: validação — obrigatório, formato, diferente do da conta, normalizado", () => {
    assert.throws(() => validateEmergencyEmail(undefined, "a@b.pt"), /obrigatório/);
    assert.throws(() => validateEmergencyEmail("   ", "a@b.pt"), /obrigatório/);
    assert.throws(() => validateEmergencyEmail("sem-arroba", "a@b.pt"), /inválido/);
    assert.throws(() => validateEmergencyEmail("x@y", "a@b.pt"), /inválido/);
    assert.throws(() => validateEmergencyEmail(`${"a".repeat(250)}@b.pt`, "a@b.pt"), /inválido/);
    assert.throws(() => validateEmergencyEmail(" A@B.pt ", "a@b.pt"), /outra pessoa/);
    // O email da conta pode vir com maiúsculas (Google): também é comparado normalizado.
    assert.throws(() => validateEmergencyEmail("a@b.pt", " A@B.PT "), /outra pessoa/);
    assert.equal(validateEmergencyEmail("  Mae.Silva@Exemplo.PT ", "a@b.pt"), "mae.silva@exemplo.pt");
  });

  test("TS2: POST /api/auth/emergency-email guarda; /me devolve-o e nunca devolve os hashes dos PIN", async () => {
    const f = await fixture("me", null);
    await new PinService().setDuressPin(f.userId, "482910", "135790");   // PIN atual da fixture
    assert.ok((await testPrisma.user.findUnique({ where: { id: f.userId } }))?.duressPinHash);
    let res = await httpRequest({ method: "POST", path: "/api/auth/emergency-email", headers: authHeader(f.token), body: { emergencyEmail: f.email } });
    assert.equal(res.status, 400, "o próprio email não serve");
    res = await httpRequest({ method: "POST", path: "/api/auth/emergency-email", body: { emergencyEmail: "x@y.pt" } });
    assert.equal(res.status, 401);
    res = await httpRequest({ method: "POST", path: "/api/auth/emergency-email", headers: authHeader(f.token), body: { emergencyEmail: " Irmao@Exemplo.pt" } });
    assert.equal(res.status, 200);
    const me = await httpRequest({ method: "GET", path: "/api/auth/me", headers: authHeader(f.token) });
    const u = (me.body as { user: Record<string, unknown> }).user;
    assert.equal(u.emergencyEmail, "irmao@exemplo.pt");
    assert.equal(u.pinHash, undefined);
    assert.equal(u.passwordHash, undefined);
    assert.equal(u.duressPinHash, undefined, "o hash do PIN de coação não sai do servidor");
    assert.equal((res.body as { user: Record<string, unknown> }).user.duressPinHash, undefined);
  });
});

describe("Envio dos relatórios ao contacto de emergência", () => {
  test("TS3: período do roubo — 24 h antes da declaração, no máximo o limite do servidor", () => {
    const now = new Date("2026-11-20T12:00:00Z");
    const p = theftPeriod(new Date("2026-11-20T10:00:00Z"), now);
    assert.equal(p.from.getTime(), Date.parse("2026-11-20T10:00:00Z") - THEFT_LOOKBACK_MS);
    assert.equal(p.to.getTime(), now.getTime());
    const old = theftPeriod(new Date("2026-09-01T00:00:00Z"), now);
    assert.equal(now.getTime() - old.from.getTime(), REPORT_MAX_DAYS * 86_400_000);
  });

  test("TS4: origem do link — PUBLIC_APP_URL, senão CORS_ORIGIN, senão desenvolvimento", () => {
    assert.equal(publicAppOrigin({ PUBLIC_APP_URL: "https://sentrix.pt/", CORS_ORIGIN: "http://x:1" }), "https://sentrix.pt");
    assert.equal(publicAppOrigin({ PUBLIC_APP_URL: "lixo", CORS_ORIGIN: "http://192.168.1.47:5173" }), "http://192.168.1.47:5173");
    assert.equal(publicAppOrigin({ CORS_ORIGIN: "http://a:1,http://b:2" }), "http://localhost:5173", "lista não é uma origem");
    assert.equal(publicAppOrigin({ CORS_ORIGIN: "http://a:1,b.pt" }), "http://localhost:5173", "vírgula: não é uma origem");
    assert.equal(publicAppOrigin({}), "http://localhost:5173");
  });

  test("TS5: sem email de emergência só o dono recebe os PDF; recusas — sem declaração, outro dono, sem sessão", async () => {
    const noEm = await fixture("noem", null);
    await declare(noEm);
    let res = await share(noEm);
    assert.equal(res.status, 202);
    const sentNoEm = await testPrisma.outboxEmail.findMany({ where: { userId: noEm.userId, subject: { contains: "cópia do relatório" } } });
    assert.equal(sentNoEm.length, 1, "só a cópia do dono");
    assert.equal((sentNoEm[0].attachments as unknown[]).length, 2, "com os dois PDF");

    const noDecl = await fixture("nodecl");
    res = await share(noDecl);
    assert.equal(res.status, 409);
    assert.equal((res.body as { code: string }).code, "NO_DECLARATION");

    res = await share(noDecl, noEm.token);
    assert.equal(res.status, 404);
    res = await httpRequest({ method: "POST", path: `/api/vehicles/${noDecl.vehicleId}/theft-report/share` });
    assert.equal(res.status, 401);
    assert.equal(await testPrisma.outboxEmail.count({ where: { userId: noDecl.userId } }), 0);
  });

  test("TS6: envia os dois PDF ao contacto e ao dono, cria o relatório verificável e não repete durante 2 min", async () => {
    const f = await fixture("ok");
    await declare(f);
    const res = await share(f);
    assert.equal(res.status, 202);
    const b = res.body as { status: string; to: string; owner: string; reportToken: string; reportCreated: boolean };
    assert.equal(b.status, "QUEUED");
    assert.equal(b.to, `contacto-${RUN}-ok@sentrix-test.local`);
    assert.equal(b.owner, f.email);
    assert.equal(b.reportCreated, true);

    // Duas mensagens, uma para cada um (nenhum vê o endereço do outro no cabeçalho), com os mesmos dois PDF.
    const rows = await testPrisma.outboxEmail.findMany({ where: { userId: f.userId }, orderBy: { id: "asc" } });
    assert.deepEqual(rows.map((r) => r.toAddress).sort(), [b.to, f.email].sort());
    const toContact = rows.find((r) => r.toAddress === b.to)!;
    const toOwner = rows.find((r) => r.toAddress === f.email)!;
    assert.match(toContact.htmlBody, /indicou-o como contacto de emergência/);
    assert.match(toOwner.subject, /a sua cópia/);
    assert.match(toOwner.htmlBody, new RegExp(b.to.replace(/[.]/g, "\\.")), "o dono vê a quem foi enviado");
    for (const row of rows) {
      assert.match(row.subject, new RegExp(f.plate));
      assert.match(row.htmlBody, new RegExp(`/verificar/${b.reportToken}#h=[0-9a-f]{64}`));
      const att = parseAttachments(row.attachments);
      assert.deepEqual(att.map((a) => a.contentType), ["application/pdf", "application/pdf"]);
      assert.match(att[0].filename, /relatorio-roubo/);
      assert.match(att[1].filename, /relatorio-verificavel/);
      for (const a of att) {
        assert.equal(a.content.subarray(0, 5).toString("latin1"), "%PDF-");
        assert.ok(a.content.length > 5_000 && a.content.length < 400_000, `tamanho ${a.content.length}`);
      }
    }
    assert.deepEqual(parseAttachments(toContact.attachments).map((a) => a.content.length),
      parseAttachments(toOwner.attachments).map((a) => a.content.length), "os mesmos PDF para os dois");

    const report = await testPrisma.occurrenceReport.findUnique({ where: { token: b.reportToken } });
    assert.ok(report);
    const declaredAt = (await testPrisma.vehicleEvent.findFirst({ where: { vehicleId: f.vehicleId, type: "THEFT_BUTTON" } }))!.occurredAt;
    assert.equal(report.periodStart.getTime(), declaredAt.getTime() - THEFT_LOOKBACK_MS);

    const again = await share(f);
    assert.equal(again.status, 200);
    assert.equal((again.body as { status: string }).status, "ALREADY_SENT");
    assert.equal((again.body as { owner: string }).owner, f.email);
    assert.equal(await testPrisma.outboxEmail.count({ where: { userId: f.userId } }), 2, "sem novos emails");
    assert.ok(SHARE_RESEND_AFTER_MS >= 60_000);
  });

  test("TS7: reaproveita o relatório verificável desta declaração; um retirado não conta", async () => {
    const f = await fixture("reuse");
    const decl = await declare(f);
    const mk = await httpRequest({
      method: "POST", path: `/api/vehicles/${f.vehicleId}/reports`, headers: authHeader(f.token),
      body: { from: new Date(decl.occurredAt.getTime() - THEFT_LOOKBACK_MS).toISOString(), to: new Date().toISOString() },
    });
    assert.equal(mk.status, 201);
    const token = (mk.body as { report: { token: string } }).report.token;
    let res = await share(f);
    assert.equal((res.body as { reportToken: string; reportCreated: boolean }).reportToken, token);
    assert.equal((res.body as { reportCreated: boolean }).reportCreated, false);

    // Retirado: o envio seguinte (depois dos 2 min) cria outro.
    await testPrisma.occurrenceReport.updateMany({ where: { token }, data: { revokedAt: new Date() } });
    await testPrisma.auditLog.updateMany({
      where: { action: "THEFT_REPORT_SHARED", vehicleId: f.vehicleId },
      data: { createdAt: new Date(Date.now() - SHARE_RESEND_AFTER_MS - 1000) },
    });
    res = await share(f);
    assert.equal(res.status, 202);
    assert.notEqual((res.body as { reportToken: string }).reportToken, token);
    assert.equal((res.body as { reportCreated: boolean }).reportCreated, true);
  });

  test("TS8: o envio entrega os anexos ao servidor de email (transporte simulado)", async () => {
    const f = await fixture("send");
    await declare(f);
    assert.equal((await share(f)).status, 202);
    const sent: Array<Record<string, unknown>> = [];
    const email = new EmailService().useTransport({ sendMail: async (o: object) => { sent.push(o as Record<string, unknown>); return { messageId: `<m${sent.length}@t>` }; } });
    const outbox = new OutboxService(email);
    // Só a mensagem deste teste: as outras ficam como estão.
    await testPrisma.outboxEmail.updateMany({ where: { userId: { not: f.userId }, status: "QUEUED" }, data: { nextAttemptAt: new Date(Date.now() + 3600_000) } });
    await outbox.processOutbox(10);
    for (const address of [`contacto-${RUN}-send@sentrix-test.local`, f.email]) {
      const mine = sent.filter((m) => m.to === address);
      assert.equal(mine.length, 1, address);
      const atts = mine[0].attachments as Array<{ filename: string; content: Buffer; contentType: string }>;
      assert.equal(atts.length, 2, address);
      assert.equal(atts[0].content.subarray(0, 5).toString("latin1"), "%PDF-");
    }
    const rows = await testPrisma.outboxEmail.findMany({ where: { userId: f.userId } });
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => r.status), ["ACCEPTED_BY_PROVIDER", "ACCEPTED_BY_PROVIDER"], JSON.stringify(rows.map((r) => [r.status, r.errorCode, r.providerMessageId])));
  });

  test("TS9: texto do veredicto do PDF e nomes dos eventos", () => {
    assert.deepEqual(verdictText({ ok: true, headHash: "x" }).title, "Íntegro");
    assert.equal(verdictText({ ok: false, reason: "ALTERED_EVENT", seq: 4 }).title, "Adulterado, evento n.º 4");
    assert.equal(verdictText({ ok: false, reason: "HEAD_MISMATCH" }).title, "Adulterado");
    assert.match(verdictText({ ok: false, reason: "MISSING_EVENT", seq: 2 }).detail, /apagado/);
    assert.equal(eventLabel("THEFT_BUTTON"), "Roubo declarado");
    assert.equal(eventLabel("NOVO_TIPO"), "NOVO_TIPO");
    assert.equal(eventLabel(undefined), "Evento");
    assert.deepEqual(parseAttachments([{ filename: "a.pdf", contentType: "application/pdf", contentBase64: "JVBERg==" }, { filename: 1 }, null]).length, 1);
    // Entrada incompleta (sem tipo nem conteúdo) é ignorada, não rebenta o envio.
    assert.deepEqual(parseAttachments([{ filename: "x.pdf" }, { filename: "y.pdf", contentType: "application/pdf" }]), []);
    assert.deepEqual(parseAttachments(null), []);
  });
});
