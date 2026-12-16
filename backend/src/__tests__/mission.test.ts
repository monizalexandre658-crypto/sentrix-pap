/**
 * SENTRIX — 35 Testes Obrigatórios da Missão de Engenharia
 *
 * Secção 13 — Testes automatizados em sentrix_test.
 *
 * Execução:
 *   npm run test:mission
 *
 * Base de dados: sentrix_test (via DATABASE_URL em .env.test).
 * NUNCA conectar a sentrix (produção).
 *
 * Legenda de categorias:
 *   [INT]  — integração real (requer sentrix_test ligado)
 *   [UNIT] — unidade pura (sem BD, mock de transporte SMTP)
 *   [SMTP] — requer credenciais SMTP reais (marcado como SKIP quando ausentes)
 */

import assert from "node:assert/strict";
import { describe, it, before, after, beforeEach } from "node:test";
import crypto from "node:crypto";

// ---------------------------------------------------------------------------
// Garantir que estamos em sentrix_test
// ---------------------------------------------------------------------------
const DB_URL = process.env.DATABASE_URL ?? "";
if (!DB_URL.includes("sentrix_test")) {
  console.error(
    `[ABORT] DATABASE_URL não aponta para sentrix_test.\n  URL: ${DB_URL.replace(/:[^:@]+@/, ":***@")}\n` +
    "  Defina DATABASE_URL=postgresql://...sentrix_test... antes de correr os testes.",
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Imports (após verificação da DB)
// ---------------------------------------------------------------------------
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { EmailVerificationService } from "../services/email-verification.service";
import { EmailService, type SendMailTransport } from "../services/email.service";
import { OutboxService } from "../services/outbox.service";
import { WebhookDeliveryService, type ProviderWebhookEvent } from "../services/webhook-delivery.service";
import { SmtpDeliveryError } from "../errors/smtp-delivery-error";
import { ValidationError } from "../errors/validation-error";

// ---------------------------------------------------------------------------
// Cliente Prisma dedicado aos testes (sentrix_test)
// ---------------------------------------------------------------------------
const testPrisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: DB_URL }),
});

// ---------------------------------------------------------------------------
// Utilitários de teste
// ---------------------------------------------------------------------------
let testUserId: number;
let testUserId2: number;

/** Cria um utilizador de teste limpo e retorna o id. */
async function createTestUser(suffix = ""): Promise<number> {
  const tag = Date.now() + suffix;
  const user = await testPrisma.user.create({
    data: {
      name: `Test User ${tag}`,
      email: `test.${tag}@sentrix-test.local`,
      passwordHash: "$2b$10$placeholderhashneverusedXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
      emailVerified: false,
      phone: "+351910000001",
      phoneEmergency: "+351910000002",
    },
  });
  return user.id;
}

/** Remove registos de verificação para um utilizador. */
async function clearVerifications(userId: number): Promise<void> {
  await testPrisma.emailVerification.deleteMany({ where: { userId } });
}

/** Remove registos de outbox para um utilizador. */
async function clearOutbox(userId: number): Promise<void> {
  await testPrisma.outboxEmail.deleteMany({ where: { userId } });
}

/** Insere registos de reenvio artificiais para testar quota. */
async function seedResends(userId: number, count: number): Promise<void> {
  const now = new Date();
  for (let i = 0; i < count; i++) {
    await testPrisma.emailVerification.create({
      data: {
        userId,
        codeHash: crypto.createHash("sha256").update(`fake${i}`).digest("hex"),
        expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
        isResend: true,
        idempotencyKey: `seed:${i}:${Date.now()}`,
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Setup / Teardown global
// ---------------------------------------------------------------------------
before(async () => {
  testUserId = await createTestUser("a");
  testUserId2 = await createTestUser("b");
});

after(async () => {
  await testPrisma.emailVerification.deleteMany({ where: { userId: { in: [testUserId, testUserId2] } } });
  await testPrisma.outboxEmail.deleteMany({ where: { userId: { in: [testUserId, testUserId2] } } });
  await testPrisma.user.deleteMany({ where: { id: { in: [testUserId, testUserId2] } } });
  await testPrisma.$disconnect();
});

// ===========================================================================
// BLOCO 1 — Registo e verificação (testes 1–8)
// ===========================================================================
describe("Bloco 1 — Registo e verificação básica", () => {
  const evs = new EmailVerificationService();

  beforeEach(async () => {
    await clearVerifications(testUserId);
    await testPrisma.user.update({ where: { id: testUserId }, data: { emailVerified: false } });
  });

  it("T01 [INT] createCode devolve código de 6 dígitos", async () => {
    const { code } = await evs.createCode(testUserId);
    assert.match(code, /^\d{6}$/, "código deve ser 6 dígitos");
  });

  it("T02 [INT] createCode cria registo com isResend=false", async () => {
    const { codeId } = await evs.createCode(testUserId);
    const record = await testPrisma.emailVerification.findUnique({ where: { id: codeId } });
    assert.ok(record, "registo deve existir");
    assert.equal(record!.isResend, false);
  });

  it("T03 [INT] createCode define expiresAt ~10 min no futuro", async () => {
    const before = Date.now();
    const { codeId } = await evs.createCode(testUserId);
    const after = Date.now();
    const record = await testPrisma.emailVerification.findUnique({ where: { id: codeId } });
    const expiryMs = record!.expiresAt.getTime();
    assert.ok(expiryMs >= before + 9 * 60 * 1000, "expiresAt deve ser >= 9 min a partir de agora");
    assert.ok(expiryMs <= after + 11 * 60 * 1000, "expiresAt deve ser <= 11 min a partir de agora");
  });

  it("T04 [INT] createCode não armazena o código em texto claro", async () => {
    const { code, codeId } = await evs.createCode(testUserId);
    const record = await testPrisma.emailVerification.findUnique({ where: { id: codeId } });
    assert.notEqual(record!.codeHash, code, "codeHash não deve ser igual ao código em texto claro");
    const expected = crypto.createHash("sha256").update(code).digest("hex");
    assert.equal(record!.codeHash, expected, "codeHash deve ser SHA-256 do código");
  });

  it("T05 [INT] verifyCode com código correcto marca emailVerified=true", async () => {
    const { code } = await evs.createCode(testUserId);
    await evs.verifyCode(testUserId, code);
    const user = await testPrisma.user.findUnique({ where: { id: testUserId } });
    assert.equal(user!.emailVerified, true);
  });

  it("T06 [INT] verifyCode com código expirado lança ValidationError", async () => {
    const { codeId } = await evs.createCode(testUserId);
    // Forçar expiração
    await testPrisma.emailVerification.update({
      where: { id: codeId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await assert.rejects(
      () => evs.verifyCode(testUserId, "000000"),
      (err) => err instanceof ValidationError,
    );
  });

  it("T07 [INT] verifyCode com código errado lança ValidationError", async () => {
    await evs.createCode(testUserId);
    await assert.rejects(
      () => evs.verifyCode(testUserId, "000000"),
      (err) => err instanceof ValidationError,
    );
  });

  it("T08 [INT] verifyCode regista tentativas — após MAX_ATTEMPTS lança erro de limite", async () => {
    const { codeId } = await evs.createCode(testUserId);
    // Forçar attempts ao limite
    await testPrisma.emailVerification.update({
      where: { id: codeId },
      data: { attempts: 5 },
    });
    await assert.rejects(
      () => evs.verifyCode(testUserId, "000000"),
      (err) => err instanceof ValidationError && (err.message.includes("máximo") || err.message.includes("tentativa")),
    );
  });
});

// ===========================================================================
// BLOCO 2 — Reenvios e idempotência (testes 9–16)
// ===========================================================================
describe("Bloco 2 — Reenvios e idempotência", () => {
  const evs = new EmailVerificationService();

  beforeEach(async () => {
    await clearVerifications(testUserId);
  });

  it("T09 [INT] createResendCode cria registo com isResend=true", async () => {
    const key = `idem:${Date.now()}`;
    const { codeId } = await evs.createResendCode(testUserId, `${testUserId}:${key}`);
    const record = await testPrisma.emailVerification.findUnique({ where: { id: codeId } });
    assert.equal(record!.isResend, true);
  });

  it("T10 [INT] createResendCode devolve código de 6 dígitos", async () => {
    const { code, wasIdempotent } = await evs.createResendCode(testUserId, `${testUserId}:k1`);
    assert.equal(wasIdempotent, false);
    assert.match(code, /^\d{6}$/);
  });

  it("T11 [INT] quota respeita MAX_RESENDS_PER_HOUR=6 (conta só isResend=true)", async () => {
    await seedResends(testUserId, 6); // já atingiu o limite
    await assert.rejects(
      () => evs.createResendCode(testUserId, `${testUserId}:over`),
      (err) => err instanceof ValidationError && err.message.includes("Limite"),
    );
  });

  it("T12 [INT] createCode (isResend=false) não conta para a quota de reenvios", async () => {
    // Começa de zero, cria código de registo (não conta)
    await evs.createCode(testUserId);
    const count = await evs.getResendCount(testUserId);
    assert.equal(count, 0, "código de registo não deve contar para o limite de reenvios");
  });

  it("T13 [INT] idempotência: mesma chave dentro de 10 min retorna slot existente", async () => {
    const key = `${testUserId}:idem-test-${Date.now()}`;
    const first = await evs.createResendCode(testUserId, key);
    assert.equal(first.wasIdempotent, false);
    const second = await evs.createResendCode(testUserId, key);
    assert.equal(second.wasIdempotent, true);
    assert.equal(second.codeId, first.codeId, "deve retornar o mesmo codeId");
  });

  it("T14 [INT] idempotência: chave diferente cria novo slot", async () => {
    const key1 = `${testUserId}:k-a-${Date.now()}`;
    const key2 = `${testUserId}:k-b-${Date.now()}`;
    const first = await evs.createResendCode(testUserId, key1);
    const second = await evs.createResendCode(testUserId, key2);
    assert.equal(second.wasIdempotent, false);
    assert.notEqual(second.codeId, first.codeId);
  });

  it("T15 [INT] getResendCount só conta isResend=true", async () => {
    await evs.createCode(testUserId); // isResend=false — não conta
    await evs.createResendCode(testUserId, `${testUserId}:r1`);
    await evs.createResendCode(testUserId, `${testUserId}:r2`);
    const count = await evs.getResendCount(testUserId);
    assert.equal(count, 2);
  });

  it("T16 [INT] rollbackCode elimina o registo da BD", async () => {
    const { codeId } = await evs.createCode(testUserId);
    await evs.rollbackCode(codeId);
    const record = await testPrisma.emailVerification.findUnique({ where: { id: codeId } });
    assert.equal(record, null, "registo deve ser eliminado após rollback");
  });
});

// ===========================================================================
// BLOCO 3 — Erros SMTP e classificação (testes 17–23)
// ===========================================================================
describe("Bloco 3 — Classificação de erros SMTP", () => {
  function makeTransportThrowing(code: string): SendMailTransport {
    return {
      sendMail: async () => {
        const err = Object.assign(new Error(`SMTP error ${code}`), { code });
        throw err;
      },
    };
  }

  it("T17 [UNIT] ECONNECTION → SmtpDeliveryError uncertain=false", async () => {
    const svc = new EmailService().useTransport(makeTransportThrowing("ECONNECTION"));
    await assert.rejects(
      () => svc.sendVerificationCode("a@b.com", "Test", "123456"),
      (err) => err instanceof SmtpDeliveryError && err.uncertain === false,
    );
  });

  it("T18 [UNIT] EAUTH → SmtpDeliveryError uncertain=false", async () => {
    const svc = new EmailService().useTransport(makeTransportThrowing("EAUTH"));
    await assert.rejects(
      () => svc.sendVerificationCode("a@b.com", "Test", "123456"),
      (err) => err instanceof SmtpDeliveryError && err.uncertain === false,
    );
  });

  it("T19 [UNIT] EENVELOPE → SmtpDeliveryError uncertain=false", async () => {
    const svc = new EmailService().useTransport(makeTransportThrowing("EENVELOPE"));
    await assert.rejects(
      () => svc.sendVerificationCode("a@b.com", "Test", "123456"),
      (err) => err instanceof SmtpDeliveryError && err.uncertain === false,
    );
  });

  it("T20 [UNIT] ETIMEDOUT → SmtpDeliveryError uncertain=true", async () => {
    const svc = new EmailService().useTransport(makeTransportThrowing("ETIMEDOUT"));
    await assert.rejects(
      () => svc.sendVerificationCode("a@b.com", "Test", "123456"),
      (err) => err instanceof SmtpDeliveryError && err.uncertain === true,
    );
  });

  it("T21 [UNIT] Erro sem código → SmtpDeliveryError uncertain=true", async () => {
    const transport: SendMailTransport = {
      sendMail: async () => { throw new Error("Unknown failure"); },
    };
    const svc = new EmailService().useTransport(transport);
    await assert.rejects(
      () => svc.sendVerificationCode("a@b.com", "Test", "123456"),
      (err) => err instanceof SmtpDeliveryError && err.uncertain === true,
    );
  });

  it("T22 [UNIT] EmailService mock: sendMail é chamado com os campos corretos", async () => {
    let capturedOptions: Record<string, unknown> | null = null;
    const transport: SendMailTransport = {
      sendMail: async (opts) => { capturedOptions = opts as Record<string, unknown>; return {}; },
    };
    const svc = new EmailService().useTransport(transport);
    await svc.sendVerificationCode("dest@example.com", "Alice", "123456");
    assert.ok(capturedOptions, "sendMail deve ser chamado");
    const opts22 = capturedOptions as Record<string, unknown>;
    assert.equal(opts22.to, "dest@example.com");
    assert.ok((opts22.subject as string).includes("verificação"), "subject deve mencionar verificação");
    assert.ok((opts22.html as string).includes("123456"), "html deve conter o código");
  });

  it("T23 [UNIT] sendRawHtml passa html fornecido ao transporte", async () => {
    let captured: Record<string, unknown> | null = null;
    const transport: SendMailTransport = {
      sendMail: async (opts) => { captured = opts as Record<string, unknown>; return {}; },
    };
    const svc = new EmailService().useTransport(transport);
    await svc.sendRawHtml("x@y.com", "Assunto Teste", "<b>conteúdo</b>");
    assert.ok(captured, "sendMail deve ser chamado");
    const opts23 = captured as Record<string, unknown>;
    assert.equal(opts23.to, "x@y.com");
    assert.equal(opts23.subject, "Assunto Teste");
    assert.equal(opts23.html, "<b>conteúdo</b>");
  });
});

// ===========================================================================
// BLOCO 4 — Outbox (testes 24–28)
// ===========================================================================
describe("Bloco 4 — OutboxService", () => {
  beforeEach(async () => {
    await clearOutbox(testUserId);
    await clearOutbox(testUserId2);
  });

  it("T24 [INT] enqueue cria registo QUEUED", async () => {
    const svc = new OutboxService();
    const id = await svc.enqueue(testUserId, null, "to@test.com", "Assunto", "<p>corpo</p>");
    const entry = await testPrisma.outboxEmail.findUnique({ where: { id } });
    assert.ok(entry, "registo deve existir");
    assert.equal(entry!.status, "QUEUED");
    assert.equal(entry!.toAddress, "to@test.com");
  });

  it("T25 [INT] processOutbox: entrega com sucesso → ACCEPTED_BY_PROVIDER", async () => {
    const transport: SendMailTransport = { sendMail: async () => ({}) };
    const emailSvc = new EmailService().useTransport(transport);
    const outbox = new OutboxService(emailSvc);

    const id = await outbox.enqueue(testUserId, null, "ok@test.com", "Subj", "<p>ok</p>");
    const result = await outbox.processOutbox(10);

    const entry = await testPrisma.outboxEmail.findUnique({ where: { id } });
    assert.equal(entry!.status, "ACCEPTED_BY_PROVIDER");
    assert.equal(result.accepted, 1);
  });

  it("T26 [INT] processOutbox: erro uncertain → DELIVERY_UNKNOWN (não retenta)", async () => {
    const transport: SendMailTransport = {
      sendMail: async () => { throw new SmtpDeliveryError("timeout", true); },
    };
    const emailSvc = new EmailService().useTransport(transport);
    const outbox = new OutboxService(emailSvc);

    const id = await outbox.enqueue(testUserId, null, "unk@test.com", "S", "<p/>");
    await outbox.processOutbox(10);

    const entry = await testPrisma.outboxEmail.findUnique({ where: { id } });
    assert.equal(entry!.status, "DELIVERY_UNKNOWN");
  });

  it("T27 [INT] processOutbox: erro definitivo esgota tentativas → DELIVERY_FAILED", async () => {
    const transport: SendMailTransport = {
      sendMail: async () => {
        const err = Object.assign(new Error("conn"), { code: "ECONNECTION" });
        throw err;
      },
    };
    const emailSvc = new EmailService().useTransport(transport);
    const outbox = new OutboxService(emailSvc);

    const id = await outbox.enqueue(testUserId, null, "fail@test.com", "S", "<p/>");

    // Forçar attempts=2 para que a 3ª tentativa seja a final
    await testPrisma.outboxEmail.update({ where: { id }, data: { attempts: 2 } });
    await outbox.processOutbox(10);

    const entry = await testPrisma.outboxEmail.findUnique({ where: { id } });
    assert.equal(entry!.status, "DELIVERY_FAILED");
  });

  it("T28 [INT] cleanupOldEntries remove entradas terminais antigas", async () => {
    const outbox = new OutboxService();
    const id = await outbox.enqueue(testUserId, null, "old@test.com", "S", "<p/>");
    // Marcar como terminal e com updatedAt no passado
    await testPrisma.outboxEmail.update({
      where: { id },
      data: {
        status: "ACCEPTED_BY_PROVIDER",
        updatedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000), // 31 dias atrás
      },
    });
    const removed = await outbox.cleanupOldEntries(30);
    assert.ok(removed >= 1, "deve remover pelo menos 1 entrada");
    const entry = await testPrisma.outboxEmail.findUnique({ where: { id } });
    assert.equal(entry, null, "entrada deve estar eliminada");
  });
});

// ===========================================================================
// BLOCO 5 — Webhooks (testes 29–33)
// ===========================================================================
describe("Bloco 5 — WebhookDeliveryService", () => {
  const whs = new WebhookDeliveryService();
  let outboxId: number;

  const makeEvent = (eventType: string, msgId: string): ProviderWebhookEvent => ({
    providerMessageId: msgId,
    event: eventType as ProviderWebhookEvent["event"],
    timestamp: Math.floor(Date.now() / 1000),
    recipient: "r@test.com",
  });

  function makeSignature(secret: string, body: Buffer): string {
    return "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
  }

  before(async () => {
    // Criar entrada de outbox com providerMessageId para os testes de webhook
    await clearOutbox(testUserId2);
    const entry = await testPrisma.outboxEmail.create({
      data: {
        userId: testUserId2,
        toAddress: "wh@test.com",
        subject: "S",
        htmlBody: "<p/>",
        status: "ACCEPTED_BY_PROVIDER",
        providerMessageId: `test-msg-${Date.now()}`,
        nextAttemptAt: new Date(),
      },
    });
    outboxId = entry.id;
  });

  after(async () => {
    await clearOutbox(testUserId2);
  });

  it("T29 [UNIT] sem WEBHOOK_SECRET → rejeita com 401", async () => {
    const savedSecret = process.env.WEBHOOK_SECRET;
    delete process.env.WEBHOOK_SECRET;
    const body = Buffer.from(JSON.stringify(makeEvent("delivered", "x")));
    const result = await whs.processEvent(body, "sha256=abc", makeEvent("delivered", "x"));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 401);
    if (savedSecret !== undefined) process.env.WEBHOOK_SECRET = savedSecret;
  });

  it("T30 [UNIT] assinatura inválida → rejeita com 401", async () => {
    process.env.WEBHOOK_SECRET = "test-secret-webhook";
    const body = Buffer.from(JSON.stringify(makeEvent("delivered", "x")));
    const result = await whs.processEvent(body, "sha256=invalido", makeEvent("delivered", "x"));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 401);
  });

  it("T31 [UNIT] timestamp fora do intervalo → rejeita com 400", async () => {
    const secret = "test-secret-webhook";
    process.env.WEBHOOK_SECRET = secret;
    const event: ProviderWebhookEvent = {
      providerMessageId: "x",
      event: "delivered",
      timestamp: Math.floor(Date.now() / 1000) - 400, // 6 min + 40 s no passado
      recipient: "r@test.com",
    };
    const body = Buffer.from(JSON.stringify(event));
    const sig = makeSignature(secret, body);
    const result = await whs.processEvent(body, sig, event);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 400);
  });

  it("T32 [INT] evento delivered → DELIVERY_CONFIRMED", async () => {
    const secret = "test-secret-webhook";
    process.env.WEBHOOK_SECRET = secret;

    const entry = await testPrisma.outboxEmail.findUnique({ where: { id: outboxId } });
    const event = makeEvent("delivered", entry!.providerMessageId!);
    const body = Buffer.from(JSON.stringify(event));
    const sig = makeSignature(secret, body);

    const result = await whs.processEvent(body, sig, event);
    assert.equal(result.ok, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: outboxId } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED");
  });

  it("T33 [INT] idempotência: processar o mesmo evento duas vezes é seguro", async () => {
    const secret = "test-secret-webhook";
    process.env.WEBHOOK_SECRET = secret;

    const entry = await testPrisma.outboxEmail.findUnique({ where: { id: outboxId } });
    // Já está em DELIVERY_CONFIRMED após T32 — processar de novo não deve falhar
    const event = makeEvent("delivered", entry!.providerMessageId!);
    const body = Buffer.from(JSON.stringify(event));
    const sig = makeSignature(secret, body);

    const result = await whs.processEvent(body, sig, event);
    assert.equal(result.ok, true, "segundo processamento deve ser aceite (idempotente)");

    const final = await testPrisma.outboxEmail.findUnique({ where: { id: outboxId } });
    assert.equal(final!.status, "DELIVERY_CONFIRMED", "status não deve mudar");
  });
});

// ===========================================================================
// BLOCO 6 — Compatibilidade e segurança (testes 34–35)
// ===========================================================================
describe("Bloco 6 — Compatibilidade e segurança", () => {
  const evs = new EmailVerificationService();

  beforeEach(async () => {
    await clearVerifications(testUserId);
  });

  it("T34 [INT] cleanupExpiredCodes elimina códigos expirados sem tocar nos activos", async () => {
    // Criar um código activo
    const { codeId: activeId } = await evs.createCode(testUserId);

    // Criar um código expirado directamente na BD
    const expired = await testPrisma.emailVerification.create({
      data: {
        userId: testUserId,
        codeHash: crypto.createHash("sha256").update("expired").digest("hex"),
        expiresAt: new Date(Date.now() - 1000), // já expirou
        isResend: false,
      },
    });

    const removed = await evs.cleanupExpiredCodes();
    assert.ok(removed >= 1, "deve remover pelo menos 1 entrada expirada");

    const active = await testPrisma.emailVerification.findUnique({ where: { id: activeId } });
    assert.ok(active, "código activo não deve ser eliminado");

    const expiredRecord = await testPrisma.emailVerification.findUnique({ where: { id: expired.id } });
    assert.equal(expiredRecord, null, "código expirado deve ser eliminado");
  });

  it("T35 [INT] verifyCode rejeita código com formato inválido (não numérico)", async () => {
    await evs.createCode(testUserId);
    await assert.rejects(
      () => evs.verifyCode(testUserId, "abc123"),
      (err) => err instanceof ValidationError && err.message.includes("inválido"),
    );
  });
});
