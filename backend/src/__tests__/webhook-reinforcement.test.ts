/**
 * SENTRIX — Testes de Reforço de Webhooks (19 testes)
 * Fase 3 da missão de fecho do sistema de email; TW13 em SMTP-BREVO-03; TW14–TW19 em SMTP-BREVO-04.
 *
 * Execução: npm run test:webhook-reinforcement
 * Cobre: HMAC, replay, idempotência por eventId, associação, falsificação, out-of-order,
 *        defesa-em-profundidade skipSignatureValidation, concorrência.
 */

import assert from "node:assert/strict";
import { describe, it, before, after, beforeEach } from "node:test";
import crypto from "crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { WebhookDeliveryService } from "../services/webhook-delivery.service";
import type { ProviderWebhookEvent } from "../services/webhook-delivery.service";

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
// Auxiliares
// ---------------------------------------------------------------------------
const WEBHOOK_SECRET = "test-webhook-secret-32chars!!!!!";
let testUserId: number;
let svc: WebhookDeliveryService;

function makeBody(event: ProviderWebhookEvent): Buffer {
  return Buffer.from(JSON.stringify(event));
}

function makeSignature(body: Buffer, secret = WEBHOOK_SECRET): string {
  return "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

async function createOutboxEntry(overrides: Record<string, unknown> = {}) {
  return testPrisma.outboxEmail.create({
    data: {
      userId: testUserId,
      verificationId: null,
      toAddress: "webhook-test@sentrix-test.local",
      subject: "Webhook Test",
      htmlBody: "<p>test</p>",
      status: "ACCEPTED_BY_PROVIDER",
      providerMessageId: `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      nextAttemptAt: null,
      ...overrides,
    } as Parameters<typeof testPrisma.outboxEmail.create>[0]["data"],
  });
}

// ---------------------------------------------------------------------------
// Setup / Teardown global
// ---------------------------------------------------------------------------
before(async () => {
  const db = await testPrisma.$queryRaw<[{ current_database: string }]>`SELECT current_database()`;
  assert.equal(db[0]?.current_database, "sentrix_test");

  const u = await testPrisma.user.create({
    data: {
      name: "Webhook Reinforcement Test User",
      email: `webhook-reinforce.${Date.now()}@sentrix-test.local`,
      passwordHash: "$2b$10$placeholder",
      emailVerified: true,
      phone: "+351910007777",
      phoneEmergency: "+351910006666",
    },
  });
  testUserId = u.id;

  process.env.WEBHOOK_SECRET = WEBHOOK_SECRET;
  svc = new WebhookDeliveryService();
});

after(async () => {
  await testPrisma.outboxEmail.deleteMany({ where: { userId: testUserId } });
  await testPrisma.user.delete({ where: { id: testUserId } }).catch(() => {});
  delete process.env.WEBHOOK_SECRET;
  await testPrisma.$disconnect();
});

beforeEach(async () => {
  await testPrisma.outboxEmail.deleteMany({ where: { userId: testUserId } });
});

// ===========================================================================
// TESTES
// ===========================================================================

describe("TW01 — HMAC-SHA256: assinatura válida é aceite", () => {
  it("evento com assinatura HMAC correta deve retornar ok:true", async () => {
    const entry = await createOutboxEntry();
    const event: ProviderWebhookEvent = {
      providerMessageId: entry.providerMessageId!,
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "webhook-test@sentrix-test.local",
      eventId: "evt-tw01",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    const result = await svc.processEvent(body, sig, event);
    assert.equal(result.ok, true, `Esperado ok:true, obtido: ${JSON.stringify(result)}`);
  });
});

describe("TW02 — HMAC-SHA256: assinatura inválida é rejeitada", () => {
  it("evento com assinatura errada deve retornar ok:false, status:401", async () => {
    const event: ProviderWebhookEvent = {
      providerMessageId: "msg-fake",
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "test@test.local",
    };
    const body = makeBody(event);
    const wrongSig = makeSignature(body, "wrong-secret");

    const result = await svc.processEvent(body, wrongSig, event);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 401);
  });
});

describe("TW03 — Comparação em tempo constante: sem timing leak", () => {
  it("assinaturas com comprimentos diferentes não devem lançar exceção", async () => {
    const event: ProviderWebhookEvent = {
      providerMessageId: "msg-fake",
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "test@test.local",
    };
    const body = makeBody(event);

    // Assinatura de comprimento diferente (não "sha256=...")
    const shortSig = "sha256=abc";
    const result = await svc.processEvent(body, shortSig, event);
    assert.equal(result.ok, false, "Deve rejeitar, não lançar exceção");
    if (!result.ok) assert.equal(result.status, 401);
  });
});

describe("TW04 — Replay: timestamp antigo é rejeitado", () => {
  it("evento com timestamp >5min no passado deve ser rejeitado", async () => {
    const event: ProviderWebhookEvent = {
      providerMessageId: "msg-old",
      event: "delivered",
      timestamp: nowSeconds() - 6 * 60, // 6 min atrás
      recipient: "test@test.local",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    const result = await svc.processEvent(body, sig, event);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 400);
  });
});

describe("TW05 — Replay: timestamp no futuro é rejeitado", () => {
  it("evento com timestamp >5min no futuro deve ser rejeitado (clock skew)", async () => {
    const event: ProviderWebhookEvent = {
      providerMessageId: "msg-future",
      event: "delivered",
      timestamp: nowSeconds() + 6 * 60, // 6 min no futuro
      recipient: "test@test.local",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    const result = await svc.processEvent(body, sig, event);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 400);
  });
});

describe("TW06 — Idempotência por eventId: mesmo evento duas vezes", () => {
  it("o mesmo eventId entregue duas vezes deve actualizar o estado apenas uma vez", async () => {
    const entry = await createOutboxEntry();
    const event: ProviderWebhookEvent = {
      providerMessageId: entry.providerMessageId!,
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "webhook-test@sentrix-test.local",
      eventId: "evt-tw06-dedup",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    const r1 = await svc.processEvent(body, sig, event);
    assert.equal(r1.ok, true);

    // Segunda entrega do mesmo evento (body e sig idênticos)
    const r2 = await svc.processEvent(body, sig, event);
    assert.equal(r2.ok, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED");
    assert.equal(updated!.lastWebhookEventId, "evt-tw06-dedup");
  });
});

describe("TW07 — Associação: providerMessageId desconhecido ignorado silenciosamente", () => {
  it("evento para mensagem inexistente deve retornar ok:true (já limpo ou não nosso)", async () => {
    const event: ProviderWebhookEvent = {
      providerMessageId: "msg-never-existed",
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "test@test.local",
      eventId: "evt-tw07",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    const result = await svc.processEvent(body, sig, event);
    assert.equal(result.ok, true, "Deve ser silencioso, não um erro");
  });
});

describe("TW08 — Proteção contra eventos falsificados: sem WEBHOOK_SECRET configurado", () => {
  it("se WEBHOOK_SECRET não estiver definido, todos os eventos devem ser rejeitados", async () => {
    const savedSecret = process.env.WEBHOOK_SECRET;
    delete process.env.WEBHOOK_SECRET;
    const freshSvc = new WebhookDeliveryService();

    const event: ProviderWebhookEvent = {
      providerMessageId: "msg-any",
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "test@test.local",
    };
    const body = makeBody(event);
    const sig = makeSignature(body, savedSecret!);

    const result = await freshSvc.processEvent(body, sig, event);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 401);

    process.env.WEBHOOK_SECRET = savedSecret;
  });
});

describe("TW09 — ACCEPTED_BY_PROVIDER → DELIVERY_CONFIRMED (via webhook)", () => {
  it("evento 'delivered' deve transitar ACCEPTED_BY_PROVIDER → DELIVERY_CONFIRMED", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });
    const event: ProviderWebhookEvent = {
      providerMessageId: entry.providerMessageId!,
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "webhook-test@sentrix-test.local",
      eventId: "evt-tw09",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    await svc.processEvent(body, sig, event);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED");
    assert.equal(updated!.lastWebhookEventId, "evt-tw09");
  });
});

describe("TW10 — DELIVERY_FAILED → DELIVERY_CONFIRMED (outbox desistiu, provider entregou)", () => {
  it("webhook 'delivered' após DELIVERY_FAILED deve actualizar para DELIVERY_CONFIRMED", async () => {
    // Simular: outbox esgotou tentativas → DELIVERY_FAILED
    const entry = await createOutboxEntry({
      status: "DELIVERY_FAILED",
      attempts: 3,
    });
    const event: ProviderWebhookEvent = {
      providerMessageId: entry.providerMessageId!,
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "webhook-test@sentrix-test.local",
      eventId: "evt-tw10",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    const result = await svc.processEvent(body, sig, event);
    assert.equal(result.ok, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED",
      "DELIVERY_FAILED deve transitar para DELIVERY_CONFIRMED via webhook legítimo");
  });
});

describe("TW11 — Out-of-order: DELIVERY_CONFIRMED não regride para BOUNCED", () => {
  it("evento 'bounce' após DELIVERY_CONFIRMED deve ser ignorado (primeiro ganha)", async () => {
    const entry = await createOutboxEntry({ status: "DELIVERY_CONFIRMED" });
    const event: ProviderWebhookEvent = {
      providerMessageId: entry.providerMessageId!,
      event: "bounce",
      timestamp: nowSeconds(),
      recipient: "webhook-test@sentrix-test.local",
      eventId: "evt-tw11-bounce",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    await svc.processEvent(body, sig, event);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED",
      "DELIVERY_CONFIRMED não deve regredir para BOUNCED");
  });
});

describe("TW12 — 'deferred' é ignorado (não é estado terminal)", () => {
  it("evento 'deferred' não deve alterar o estado da mensagem", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });
    const event: ProviderWebhookEvent = {
      providerMessageId: entry.providerMessageId!,
      event: "deferred",
      timestamp: nowSeconds(),
      recipient: "webhook-test@sentrix-test.local",
      eventId: "evt-tw12",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    const result = await svc.processEvent(body, sig, event);
    assert.equal(result.ok, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "ACCEPTED_BY_PROVIDER",
      "'deferred' não deve alterar o estado");
  });
});

describe("TW13 — Defesa-em-profundidade: skipSignatureValidation=true não contorna signatureValid=false", () => {
  it("processEvent com skipSignatureValidation=true e signatureValid=false deve rejeitar", async () => {
    // Simula uma route que, por engano, não verifica normalized.signatureValid antes de
    // chamar processEvent com skipSignatureValidation=true.
    // Verifica que o processEvent rejeita o evento graças à defesa-em-profundidade.
    const svc = new WebhookDeliveryService();
    const rawBody = Buffer.from(JSON.stringify({
      providerMessageId: "msg-tw13-never-exists@relay.local",
      event: "delivered",
      timestamp: Math.floor(Date.now() / 1000),
      recipient: "tw13@sentrix-test.local",
      eventId: "evt-tw13",
      signatureValid: false,  // marcado como inválido pelo adapter
    }));

    // Passa skipSignatureValidation=true mas signatureValid=false no evento
    const event = {
      providerMessageId: "msg-tw13-never-exists@relay.local",
      event: "delivered" as const,
      timestamp: Math.floor(Date.now() / 1000),
      recipient: "tw13@sentrix-test.local",
      eventId: "evt-tw13",
      signatureValid: false,
    };

    const result = await svc.processEvent(rawBody, undefined, event, true);
    assert.equal(result.ok, false,
      "processEvent deve rejeitar quando signatureValid=false mesmo com skipSignatureValidation=true");
    assert.equal((result as { ok: false; status: number }).status, 401);
  });
});

describe("TW14 — signatureValid=undefined é rejeitado (fix: !== true)", () => {
  it("processEvent com skipSignatureValidation=true e signatureValid=undefined deve retornar 401", async () => {
    const freshSvc = new WebhookDeliveryService();
    const rawBody = Buffer.from("{}");
    const event = {
      providerMessageId: "msg-tw14-never-exists@relay.local",
      event: "delivered" as const,
      timestamp: nowSeconds(),
      recipient: "tw14@sentrix-test.local",
      eventId: "evt-tw14",
      signatureValid: undefined as unknown as boolean,
    };
    const result = await freshSvc.processEvent(rawBody, undefined, event, true);
    assert.equal(result.ok, false, "signatureValid=undefined deve ser rejeitado — era aceite antes do fix");
    assert.equal((result as { ok: false; status: number }).status, 401);
  });
});

describe("TW15 — signatureValid=null é rejeitado", () => {
  it("processEvent com skipSignatureValidation=true e signatureValid=null deve retornar 401", async () => {
    const freshSvc = new WebhookDeliveryService();
    const rawBody = Buffer.from("{}");
    const event = {
      providerMessageId: "msg-tw15-never-exists@relay.local",
      event: "delivered" as const,
      timestamp: nowSeconds(),
      recipient: "tw15@sentrix-test.local",
      signatureValid: null as unknown as boolean,
    };
    const result = await freshSvc.processEvent(rawBody, undefined, event, true);
    assert.equal(result.ok, false, "signatureValid=null deve ser rejeitado");
    assert.equal((result as { ok: false; status: number }).status, 401);
  });
});

describe("TW16 — Evento sem propriedade signatureValid é rejeitado", () => {
  it("processEvent com skipSignatureValidation=true e signatureValid ausente deve retornar 401", async () => {
    const freshSvc = new WebhookDeliveryService();
    const rawBody = Buffer.from("{}");
    const event = {
      providerMessageId: "msg-tw16-never-exists@relay.local",
      event: "delivered" as const,
      timestamp: nowSeconds(),
      recipient: "tw16@sentrix-test.local",
    };
    const result = await freshSvc.processEvent(rawBody, undefined, event as never, true);
    assert.equal(result.ok, false, "Propriedade signatureValid ausente deve ser rejeitada");
    assert.equal((result as { ok: false; status: number }).status, 401);
  });
});

describe("TW17 — Token Brevo inválido não altera a Outbox", () => {
  it("webhook com signatureValid=false não deve actualizar nenhuma entrada na Outbox", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });

    const freshSvc = new WebhookDeliveryService();
    const event = {
      providerMessageId: entry.providerMessageId!,
      event: "delivered" as const,
      timestamp: nowSeconds(),
      recipient: "tw17@sentrix-test.local",
      eventId: "evt-tw17",
      signatureValid: false,
    };
    const rawBody = Buffer.from(JSON.stringify(event));

    const result = await freshSvc.processEvent(rawBody, undefined, event, true);
    assert.equal(result.ok, false);
    assert.equal((result as { ok: false; status: number }).status, 401);

    const after = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(after!.status, "ACCEPTED_BY_PROVIDER",
      "Token inválido não deve ter alterado o estado na Outbox");
  });
});

describe("TW18 — signatureValid ausente não altera a Outbox", () => {
  it("webhook sem signatureValid não deve actualizar nenhuma entrada na Outbox", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });

    const freshSvc = new WebhookDeliveryService();
    const event = {
      providerMessageId: entry.providerMessageId!,
      event: "delivered" as const,
      timestamp: nowSeconds(),
      recipient: "tw18@sentrix-test.local",
      eventId: "evt-tw18",
    };
    const rawBody = Buffer.from(JSON.stringify(event));

    const result = await freshSvc.processEvent(rawBody, undefined, event as never, true);
    assert.equal(result.ok, false,
      "Evento sem signatureValid deve ser rejeitado antes de atingir a Outbox");
    assert.equal((result as { ok: false; status: number }).status, 401);

    const after = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(after!.status, "ACCEPTED_BY_PROVIDER",
      "Estado na Outbox não deve ter sido alterado");
  });
});

describe("TW19 — Idempotência concorrente: mesmo eventId em paralelo", () => {
  it("dois pedidos simultâneos com o mesmo eventId só devem aplicar a transição uma vez", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });
    const event: ProviderWebhookEvent = {
      providerMessageId: entry.providerMessageId!,
      event: "delivered",
      timestamp: nowSeconds(),
      recipient: "webhook-test@sentrix-test.local",
      eventId: "evt-tw19-concurrent",
    };
    const body = makeBody(event);
    const sig = makeSignature(body);

    // Lançar dois processEvent em simultâneo
    const [r1, r2] = await Promise.all([
      svc.processEvent(body, sig, event),
      svc.processEvent(body, sig, event),
    ]);

    assert.equal(r1.ok, true, "Primeiro resultado deve ser ok:true");
    assert.equal(r2.ok, true, "Segundo resultado deve ser ok:true");

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED",
      "Estado final deve ser DELIVERY_CONFIRMED após dois pedidos concorrentes");
  });
});
