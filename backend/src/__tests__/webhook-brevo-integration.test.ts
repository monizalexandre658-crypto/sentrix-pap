/**
 * SENTRIX — Testes de integração Brevo (15 testes)
 * Missão SMTP-BREVO-02, Fase G; alargado em SMTP-BREVO-04, Fase E/H.
 *
 * Execução: npm run test:webhook-brevo-integration
 * Base de dados: sentrix_test (obrigatório).
 * Sem envio real — sem credenciais SMTP configuradas.
 *
 * Testa a pipeline completa:
 *   HTTP request (simulado) → BrevoAdapter → WebhookDeliveryService → OutboxEmail
 */

import assert from "node:assert/strict";
import { describe, it, before, after, beforeEach } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { WebhookDeliveryService } from "../services/webhook-delivery.service";
import { BrevoAdapter } from "../services/email/brevo.adapter";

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
const SECRET = "brevo-integration-test-secret-32!";
let testUserId: number;
const adapter = new BrevoAdapter();
const svc = new WebhookDeliveryService();

function nowSeconds(): number { return Math.floor(Date.now() / 1000); }

function makeBrevoBody(overrides: Record<string, unknown> = {}): Buffer {
  return Buffer.from(JSON.stringify({
    event: "delivered",
    email: "brevo-test@sentrix-test.local",
    "message-id": `msg-brevo-${Date.now()}-${Math.random().toString(36).slice(2)}@relay.brevo.com`,
    ts_event: nowSeconds(),
    id: 99,
    ...overrides,
  }));
}

function makeHeaders(token: string | undefined = SECRET): Record<string, string | undefined> {
  return { "x-brevo-token": token };
}

async function createOutboxEntry(overrides: Record<string, unknown> = {}) {
  return testPrisma.outboxEmail.create({
    data: {
      userId: testUserId,
      verificationId: null,
      toAddress: "brevo-test@sentrix-test.local",
      subject: "Brevo Integration Test",
      htmlBody: "<p>test</p>",
      status: "ACCEPTED_BY_PROVIDER",
      providerMessageId: `msg-brevo-${Date.now()}-${Math.random().toString(36).slice(2)}@relay.brevo.com`,
      nextAttemptAt: null,
      ...overrides,
    } as Parameters<typeof testPrisma.outboxEmail.create>[0]["data"],
  });
}

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------
before(async () => {
  const db = await testPrisma.$queryRaw<[{ current_database: string }]>`SELECT current_database()`;
  assert.equal(db[0]?.current_database, "sentrix_test");

  const u = await testPrisma.user.create({
    data: {
      name: "Brevo Integration Test User",
      email: `brevo-integration.${Date.now()}@sentrix-test.local`,
      passwordHash: "$2b$10$placeholder",
      emailVerified: true,
      phone: "+351910009999",
      phoneEmergency: "+351910008888",
    },
  });
  testUserId = u.id;
  process.env.WEBHOOK_SECRET = SECRET;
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

// ---------------------------------------------------------------------------
// TESTES
// ---------------------------------------------------------------------------

describe("TBI01 — Pipeline completa: delivered actualiza OutboxEmail", () => {
  it("payload Brevo delivered deve transitar ACCEPTED_BY_PROVIDER → DELIVERY_CONFIRMED", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });
    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, ts_event: nowSeconds() });
    const headers = makeHeaders();

    const normalized = adapter.normalize(body, headers);
    assert.ok(normalized, "Adaptador deve normalizar o evento");
    assert.equal(normalized.signatureValid, true);

    const result = await svc.processEvent(body, undefined, normalized, true);
    assert.equal(result.ok, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED");
  });
});

describe("TBI02 — Autenticação: token inválido deve ser rejeitado", () => {
  it("token errado deve retornar signatureValid:false → 401 na rota", async () => {
    const body = makeBrevoBody();
    const headers = makeHeaders("token-completamente-errado");
    const normalized = adapter.normalize(body, headers);
    assert.ok(normalized, "Payload válido mesmo com token errado deve ser normalizado");
    assert.equal(normalized.signatureValid, false);
  });
});

describe("TBI03 — Autenticação: token ausente deve ser rejeitado", () => {
  it("sem x-brevo-token deve retornar signatureValid:false", async () => {
    const body = makeBrevoBody();
    const normalized = adapter.normalize(body, {});
    assert.ok(normalized);
    assert.equal(normalized.signatureValid, false);
  });
});

describe("TBI04 — Parsing: payload Brevo com campos correctos", () => {
  it("deve mapear message-id, email e ts_event correctamente", async () => {
    const ts = nowSeconds();
    const body = Buffer.from(JSON.stringify({
      event: "delivered",
      email: "test@sentrix-test.local",
      "message-id": "specific-msg-id@brevo.relay.com",
      ts_event: ts,
      id: 42,
    }));
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized);
    assert.equal(normalized.providerMessageId, "specific-msg-id@brevo.relay.com");
    assert.equal(normalized.recipient, "test@sentrix-test.local");
    assert.equal(normalized.timestamp, ts);
  });
});

describe("TBI05 — Associação: message-id liga ao OutboxEmail correcto", () => {
  it("webhook para message-id existente deve actualizar a entrada correcta", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });
    const other = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });

    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, event: "hard_bounce" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);

    await svc.processEvent(body, undefined, normalized, true);

    const updatedEntry = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    const updatedOther = await testPrisma.outboxEmail.findUnique({ where: { id: other.id } });
    assert.equal(updatedEntry!.status, "BOUNCED", "Entrada correcta deve ser actualizada");
    assert.equal(updatedOther!.status, "ACCEPTED_BY_PROVIDER", "Outra entrada não deve ser afectada");
  });
});

describe("TBI06 — Rejeição: payload inválido deve ser ignorado (null)", () => {
  it("corpo vazio deve retornar null (200 na rota)", async () => {
    const normalized = adapter.normalize(Buffer.from("{}"), makeHeaders());
    assert.equal(normalized, null, "Payload inválido deve ser ignorado");
  });
});

describe("TBI07 — Rejeição: evento desconhecido deve ser ignorado (null)", () => {
  it("evento desconhecido não deve atingir a base de dados", async () => {
    const body = makeBrevoBody({ event: "evento_desconhecido_futuro" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.equal(normalized, null, "Evento desconhecido deve ser ignorado (null)");
  });
});

describe("TBI08 — Eventos repetidos: mesmo eventId processado duas vezes", () => {
  it("segunda entrega com mesmo eventId não deve alterar o estado", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });
    const ts = nowSeconds();
    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, ts_event: ts });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);

    const r1 = await svc.processEvent(body, undefined, normalized, true);
    assert.equal(r1.ok, true);

    const r2 = await svc.processEvent(body, undefined, normalized, true);
    assert.equal(r2.ok, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED");
    assert.equal(updated!.lastWebhookEventId, normalized.eventId);
  });
});

describe("TBI09 — Eventos fora de ordem: DELIVERY_CONFIRMED não regride para BOUNCED", () => {
  it("bounce depois de delivered deve ser ignorado pelo state machine", async () => {
    const entry = await createOutboxEntry({ status: "DELIVERY_CONFIRMED" });
    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, event: "hard_bounce" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);

    await svc.processEvent(body, undefined, normalized, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED", "DELIVERY_CONFIRMED não deve regredir");
  });
});

describe("TBI10 — DELIVERY_FAILED pode ser actualizado por webhook posterior", () => {
  it("delivered depois de DELIVERY_FAILED deve actualizar para DELIVERY_CONFIRMED", async () => {
    const entry = await createOutboxEntry({ status: "DELIVERY_FAILED", attempts: 3 });
    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, event: "delivered" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);

    const result = await svc.processEvent(body, undefined, normalized, true);
    assert.equal(result.ok, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED");
  });
});

describe("TBI11 — message-id desconhecido é ignorado silenciosamente", () => {
  it("webhook para message-id inexistente deve retornar ok:true sem erro", async () => {
    const body = makeBrevoBody({ "message-id": "nunca-existiu@brevo.relay.com" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);

    const result = await svc.processEvent(body, undefined, normalized, true);
    assert.equal(result.ok, true, "message-id desconhecido deve ser ignorado silenciosamente");
  });
});

describe("TBI12 — Evento spam mapeia para COMPLAINT", () => {
  it("evento spam Brevo deve actualizar OutboxEmail para COMPLAINT", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });
    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, event: "spam" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);
    assert.equal(normalized.event, "complaint");

    await svc.processEvent(body, undefined, normalized, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "COMPLAINT");
  });
});

describe("TBI13 — hard_bounce → BOUNCED (mapeamento explícito)", () => {
  it("evento hard_bounce deve actualizar OutboxEmail para BOUNCED", async () => {
    const entry = await createOutboxEntry({ status: "ACCEPTED_BY_PROVIDER" });
    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, event: "hard_bounce" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);
    assert.equal(normalized.event, "bounce", "hard_bounce deve mapear para 'bounce' internamente");

    await svc.processEvent(body, undefined, normalized, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "BOUNCED", "OutboxEmail deve ficar BOUNCED após hard_bounce");
  });
});

describe("TBI14 — DELIVERY_CONFIRMED não regride para DELIVERY_FAILED via blocked", () => {
  it("evento blocked após DELIVERY_CONFIRMED deve ser ignorado", async () => {
    const entry = await createOutboxEntry({ status: "DELIVERY_CONFIRMED" });
    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, event: "blocked" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);

    await svc.processEvent(body, undefined, normalized, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "DELIVERY_CONFIRMED",
      "DELIVERY_CONFIRMED não deve regredir para DELIVERY_FAILED via blocked");
  });
});

describe("TBI15 — COMPLAINT não é substituído por evento antigo", () => {
  it("evento delivered após COMPLAINT deve ser ignorado (estado terminal protegido)", async () => {
    const entry = await createOutboxEntry({ status: "COMPLAINT" });
    const body = makeBrevoBody({ "message-id": entry.providerMessageId!, event: "delivered" });
    const normalized = adapter.normalize(body, makeHeaders());
    assert.ok(normalized && normalized.signatureValid);

    await svc.processEvent(body, undefined, normalized, true);

    const updated = await testPrisma.outboxEmail.findUnique({ where: { id: entry.id } });
    assert.equal(updated!.status, "COMPLAINT",
      "COMPLAINT não deve ser apagado por evento delivered posterior");
  });
});
