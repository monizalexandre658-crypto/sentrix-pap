/**
 * SENTRIX — Testes de Recuperação do Outbox (12 testes)
 * Fase 2 da missão de fecho do sistema de email.
 *
 * Execução: npm run test:outbox-recovery
 * Requisito: sentrix_test, sem SMTP real (EmailService substituído por stub).
 */

import assert from "node:assert/strict";
import { describe, it, before, after, beforeEach } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { OutboxService } from "../services/outbox.service";
import { EmailService } from "../services/email.service";
import { SmtpDeliveryError } from "../errors/smtp-delivery-error";

// ---------------------------------------------------------------------------
// Guardar: apenas sentrix_test
// ---------------------------------------------------------------------------
const DB_URL = process.env.DATABASE_URL ?? "";
if (!DB_URL.includes("sentrix_test")) {
  console.error(`[ABORT] DATABASE_URL não aponta para sentrix_test: ${DB_URL.replace(/:[^:@]+@/, ":***@")}`);
  process.exit(1);
}

const testPrisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: DB_URL }),
});

// ---------------------------------------------------------------------------
// EmailService stub controlável
// ---------------------------------------------------------------------------
class StubEmailService extends EmailService {
  mode: "success" | "uncertain" | "definitive" = "success";
  callCount = 0;

  override async sendRawHtml(_to: string, _subject: string, _html: string): Promise<{ messageId: string }> {
    this.callCount++;
    if (this.mode === "uncertain") {
      throw new SmtpDeliveryError("Timeout após DATA.", true, "ETIMEDOUT");
    }
    if (this.mode === "definitive") {
      throw new SmtpDeliveryError("Falha de autenticação SMTP.", false, "EAUTH");
    }
    return { messageId: `stub-msg-${Date.now()}@sentrix-test.local` };
  }
}

// ---------------------------------------------------------------------------
// Auxiliares
// ---------------------------------------------------------------------------
let testUserId: number;

async function createEntry(overrides: Record<string, unknown> = {}) {
  return testPrisma.outboxEmail.create({
    data: {
      userId: testUserId,
      verificationId: null,
      toAddress: "destinatario@sentrix-test.local",
      subject: "Teste Outbox",
      htmlBody: "<p>teste</p>",
      status: "QUEUED",
      nextAttemptAt: new Date(Date.now() - 1000), // já no passado
      ...overrides,
    } as Parameters<typeof testPrisma.outboxEmail.create>[0]["data"],
  });
}

async function getEntry(id: number) {
  return testPrisma.outboxEmail.findUnique({ where: { id } });
}

// ---------------------------------------------------------------------------
// Setup / Teardown global
// ---------------------------------------------------------------------------
before(async () => {
  const db = await testPrisma.$queryRaw<[{ current_database: string }]>`SELECT current_database()`;
  assert.equal(db[0]?.current_database, "sentrix_test", "Deve estar ligado a sentrix_test");

  const u = await testPrisma.user.create({
    data: {
      name: "Outbox Recovery Test User",
      email: `outbox-recovery.${Date.now()}@sentrix-test.local`,
      passwordHash: "$2b$10$placeholder",
      emailVerified: true,
      phone: "+351910009999",
      phoneEmergency: "+351910008888",
    },
  });
  testUserId = u.id;
});

after(async () => {
  await testPrisma.outboxEmail.deleteMany({ where: { userId: testUserId } });
  await testPrisma.user.delete({ where: { id: testUserId } }).catch(() => {});
  await testPrisma.$disconnect();
});

// Limpar entradas do outbox antes de cada teste
beforeEach(async () => {
  await testPrisma.outboxEmail.deleteMany({ where: { userId: testUserId } });
});

// ===========================================================================
// TESTES
// ===========================================================================

describe("TR01 — enqueue cria entrada QUEUED com nextAttemptAt imediato", () => {
  it("deve criar OutboxEmail com status QUEUED e nextAttemptAt <= agora", async () => {
    const stub = new StubEmailService();
    const svc = new OutboxService(stub);

    const before = new Date();
    const id = await svc.enqueue(testUserId, null, "test@example.com", "Assunto", "<p>body</p>");
    const after = new Date();

    const entry = await getEntry(id);
    assert.ok(entry, "Entrada deve existir");
    assert.equal(entry!.status, "QUEUED");
    assert.equal(entry!.attempts, 0);
    assert.ok(entry!.nextAttemptAt != null, "nextAttemptAt deve estar definido");
    assert.ok(
      entry!.nextAttemptAt! >= new Date(before.getTime() - 1000) &&
      entry!.nextAttemptAt! <= new Date(after.getTime() + 1000),
      "nextAttemptAt deve ser aproximadamente agora",
    );
  });
});

describe("TR02 — processOutbox: QUEUED → SENDING → ACCEPTED_BY_PROVIDER", () => {
  it("deve transitar para ACCEPTED_BY_PROVIDER após envio bem sucedido", async () => {
    const stub = new StubEmailService();
    stub.mode = "success";
    const svc = new OutboxService(stub);

    const entry = await createEntry();
    const result = await svc.processOutbox(10);

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "ACCEPTED_BY_PROVIDER");
    assert.equal(updated!.attempts, 1);
    assert.equal(updated!.lockedUntil, null);
    assert.equal(result.accepted, 1);
    assert.equal(result.failed, 0);
    assert.equal(stub.callCount, 1);
  });
});

describe("TR03 — Recuperação de lock stale: SENDING → DELIVERY_UNKNOWN", () => {
  it("lock stale (>5 min) deve ser convertido em DELIVERY_UNKNOWN com STALE_LOCK", async () => {
    const entry = await createEntry({
      status: "SENDING",
      lockedUntil: new Date(Date.now() - 6 * 60 * 1000), // 6 min atrás = stale
    });

    const stub = new StubEmailService();
    const svc = new OutboxService(stub);
    await svc.processOutbox(10);

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "DELIVERY_UNKNOWN");
    assert.equal(updated!.errorCode, "STALE_LOCK");
    assert.equal(stub.callCount, 0, "Não deve tentar enviar a entrada stale");
  });
});

describe("TR04 — DELIVERY_UNKNOWN não é retomado automaticamente", () => {
  it("processOutbox não deve processar entradas em DELIVERY_UNKNOWN", async () => {
    const entry = await createEntry({ status: "DELIVERY_UNKNOWN" });

    const stub = new StubEmailService();
    const svc = new OutboxService(stub);
    const result = await svc.processOutbox(10);

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "DELIVERY_UNKNOWN", "DELIVERY_UNKNOWN não deve ser alterado");
    assert.equal(stub.callCount, 0);
    assert.equal(result.processed, 0);
  });
});

describe("TR05 — Erro definitivo pré-aceitação: backoff na primeira tentativa", () => {
  it("após erro definitivo deve ficar QUEUED com nextAttemptAt ≈ +60s", async () => {
    const stub = new StubEmailService();
    stub.mode = "definitive";
    const svc = new OutboxService(stub);

    const entry = await createEntry();
    const before = Date.now();
    await svc.processOutbox(10);
    const after = Date.now();

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "QUEUED");
    assert.equal(updated!.attempts, 1);
    assert.ok(updated!.nextAttemptAt != null, "nextAttemptAt deve estar definido");
    const nextMs = updated!.nextAttemptAt!.getTime();
    // nextAttemptAt deve estar entre 50s e 70s no futuro
    assert.ok(nextMs > before + 50_000, `nextAttemptAt deve ser >+50s (obtido ${nextMs - before}ms)`);
    assert.ok(nextMs < after + 70_000, `nextAttemptAt deve ser <+70s (obtido ${nextMs - before}ms)`);
  });
});

describe("TR06 — Backoff progressivo: segunda tentativa → +5min", () => {
  it("após segundo erro deve ficar QUEUED com nextAttemptAt ≈ +300s", async () => {
    const stub = new StubEmailService();
    stub.mode = "definitive";
    const svc = new OutboxService(stub);

    // Simular segunda tentativa (attempts=1, próxima é a 2ª)
    const entry = await createEntry({ attempts: 1 });
    const before = Date.now();
    await svc.processOutbox(10);
    const after = Date.now();

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "QUEUED");
    assert.equal(updated!.attempts, 2);
    const nextMs = updated!.nextAttemptAt!.getTime();
    // 300s ± 20s de tolerância
    assert.ok(nextMs > before + 280_000, `nextAttemptAt deve ser >+280s`);
    assert.ok(nextMs < after + 320_000, `nextAttemptAt deve ser <+320s`);
  });
});

describe("TR07 — Max tentativas atingido → DELIVERY_FAILED", () => {
  it("na terceira tentativa com erro definitivo deve ficar DELIVERY_FAILED", async () => {
    const stub = new StubEmailService();
    stub.mode = "definitive";
    const svc = new OutboxService(stub);

    // attempts=2 → será a tentativa 3 (MAX_OUTBOX_ATTEMPTS=3)
    const entry = await createEntry({ attempts: 2 });
    await svc.processOutbox(10);

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "DELIVERY_FAILED");
    assert.equal(updated!.attempts, 3);
    assert.equal(updated!.nextAttemptAt, null, "DELIVERY_FAILED não tem nextAttemptAt");
  });
});

describe("TR08 — Erro incerto (pós-DATA): QUEUED → DELIVERY_UNKNOWN", () => {
  it("timeout após DATA deve resultar em DELIVERY_UNKNOWN (não QUEUED)", async () => {
    const stub = new StubEmailService();
    stub.mode = "uncertain";
    const svc = new OutboxService(stub);

    const entry = await createEntry();
    await svc.processOutbox(10);

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "DELIVERY_UNKNOWN");
    assert.equal(updated!.attempts, 1);
    assert.equal(updated!.nextAttemptAt, null, "DELIVERY_UNKNOWN não tem nextAttemptAt");
  });
});

describe("TR09 — ACCEPTED_BY_PROVIDER não é reinserida na fila", () => {
  it("entrada ACCEPTED_BY_PROVIDER não deve ser processada pelo outbox", async () => {
    const entry = await createEntry({ status: "ACCEPTED_BY_PROVIDER" });

    const stub = new StubEmailService();
    const svc = new OutboxService(stub);
    await svc.processOutbox(10);

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "ACCEPTED_BY_PROVIDER", "Estado não deve mudar");
    assert.equal(stub.callCount, 0);
  });
});

describe("TR10 — Concorrência: dois workers não processam a mesma entrada", () => {
  it("chamadas paralelas de processOutbox devem processar a entrada exatamente uma vez", async () => {
    const entry = await createEntry();

    const stub1 = new StubEmailService();
    const stub2 = new StubEmailService();
    stub1.mode = "success";
    stub2.mode = "success";

    const svc1 = new OutboxService(stub1);
    const svc2 = new OutboxService(stub2);

    // Executar em paralelo
    const [r1, r2] = await Promise.all([
      svc1.processOutbox(10),
      svc2.processOutbox(10),
    ]);

    const totalAccepted = r1.accepted + r2.accepted;
    const totalSkipped = r1.skipped + r2.skipped;
    const totalCalls = stub1.callCount + stub2.callCount;

    assert.equal(totalCalls, 1, `EmailService deve ter sido chamado exatamente 1 vez (chamado ${totalCalls})`);
    assert.ok(totalAccepted <= 1, `No máximo 1 accepted (obtido ${totalAccepted})`);

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "ACCEPTED_BY_PROVIDER");
    assert.equal(updated!.attempts, 1);
  });
});

describe("TR11 — Reenvio seguro após erro pré-aceitação", () => {
  it("entrada com attempts=1 (erro anterior) deve ser tentada novamente com sucesso", async () => {
    const stub = new StubEmailService();
    stub.mode = "success";
    const svc = new OutboxService(stub);

    // Simular que a primeira tentativa falhou definitivamente (QUEUED com backoff passado)
    const entry = await createEntry({
      attempts: 1,
      errorCode: "EAUTH",
      errorMessage: "Falha anterior",
      nextAttemptAt: new Date(Date.now() - 1000), // backoff já passou
    });

    await svc.processOutbox(10);

    const updated = await getEntry(entry.id);
    assert.equal(updated!.status, "ACCEPTED_BY_PROVIDER");
    assert.equal(updated!.attempts, 2, "attempts deve ter sido incrementado para 2");
    assert.equal(stub.callCount, 1);
  });
});

describe("TR12 — cleanupOldEntries remove apenas entradas terminais antigas", () => {
  it("deve remover ACCEPTED_BY_PROVIDER/DELIVERY_FAILED antigas mas não QUEUED/DELIVERY_UNKNOWN", async () => {
    const old = new Date(Date.now() - 2000); // 2 segundos atrás

    const accepted = await testPrisma.outboxEmail.create({
      data: {
        userId: testUserId, verificationId: null,
        toAddress: "a@test.local", subject: "S", htmlBody: "H",
        status: "ACCEPTED_BY_PROVIDER",
        nextAttemptAt: null, updatedAt: old, createdAt: old,
      },
    });
    const queued = await testPrisma.outboxEmail.create({
      data: {
        userId: testUserId, verificationId: null,
        toAddress: "b@test.local", subject: "S", htmlBody: "H",
        status: "QUEUED",
        nextAttemptAt: old, updatedAt: old, createdAt: old,
      },
    });
    const unknown = await testPrisma.outboxEmail.create({
      data: {
        userId: testUserId, verificationId: null,
        toAddress: "c@test.local", subject: "S", htmlBody: "H",
        status: "DELIVERY_UNKNOWN",
        nextAttemptAt: null, updatedAt: old, createdAt: old,
      },
    });

    const svc = new OutboxService();
    // retentionDays=0 — remove tudo com updatedAt < agora
    const removed = await svc.cleanupOldEntries(0);

    assert.ok(removed >= 1, `Deve ter removido pelo menos 1 entrada (removido ${removed})`);

    const acceptedAfter = await getEntry(accepted.id);
    const queuedAfter = await getEntry(queued.id);
    const unknownAfter = await getEntry(unknown.id);

    assert.equal(acceptedAfter, null, "ACCEPTED_BY_PROVIDER antiga deve ser removida");
    assert.ok(queuedAfter !== null, "QUEUED não deve ser removida pelo cleanup");
    assert.ok(unknownAfter !== null, "DELIVERY_UNKNOWN não deve ser removida pelo cleanup");
  });
});
