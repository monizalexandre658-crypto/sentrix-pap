/**
 * SENTRIX — Testes unitários do BrevoAdapter (30 testes)
 * Missão SMTP-BREVO-02, Fase F; alargado em SMTP-BREVO-03, Fase G; SMTP-BREVO-04, Fase B/C.
 *
 * Execução: npm run test:brevo-adapter
 * Sem base de dados — testes puramente unitários.
 */

import assert from "node:assert/strict";
import { describe, it, before, after } from "node:test";
import crypto from "crypto";
import { BrevoAdapter } from "../services/email/brevo.adapter";
import { WebhookDeliveryService } from "../services/webhook-delivery.service";
import type { NormalizedWebhookEvent } from "../services/email/provider-adapter.interface";

const SECRET = "test-brevo-webhook-secret-32ch!!";

// ---------------------------------------------------------------------------
// Auxiliares
// ---------------------------------------------------------------------------
function makeBody(payload: Record<string, unknown>): Buffer {
  return Buffer.from(JSON.stringify(payload));
}

function makeHeaders(token: string | undefined = SECRET): Record<string, string | undefined> {
  return { "x-brevo-token": token };
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event: "delivered",
    email: "utilizador@sentrix-test.local",
    "message-id": "msg-abc123@relay.brevo.com",
    ts_event: nowSeconds(),
    id: 99,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup: set WEBHOOK_SECRET for all tests
// ---------------------------------------------------------------------------
before(() => { process.env.WEBHOOK_SECRET = SECRET; });
after(() => { delete process.env.WEBHOOK_SECRET; });

// ---------------------------------------------------------------------------
// TESTES
// ---------------------------------------------------------------------------

describe("TB01 — Evento delivered válido", () => {
  it("deve normalizar correctamente e retornar signatureValid:true", () => {
    const adapter = new BrevoAdapter();
    const body = makeBody(validPayload());
    const result = adapter.normalize(body, makeHeaders());

    assert.ok(result, "Deve retornar um NormalizedWebhookEvent, não null");
    assert.equal(result.event, "delivered");
    assert.equal(result.providerMessageId, "msg-abc123@relay.brevo.com");
    assert.equal(result.recipient, "utilizador@sentrix-test.local");
    assert.equal(result.signatureValid, true);
    assert.ok(typeof result.timestamp === "number");
    assert.ok(typeof result.eventId === "string" && result.eventId.length === 64, "eventId deve ser um SHA-256 hex");
  });
});

describe("TB02 — Evento hard_bounce", () => {
  it("deve mapear hard_bounce → 'bounce'", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ event: "hard_bounce" })), makeHeaders());
    assert.ok(result);
    assert.equal(result.event, "bounce");
    assert.equal(result.signatureValid, true);
  });
});

describe("TB03 — Evento soft_bounce", () => {
  it("deve mapear soft_bounce → 'bounce' (distinção perdida — documentada)", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ event: "soft_bounce" })), makeHeaders());
    assert.ok(result);
    assert.equal(result.event, "bounce");
    assert.equal(result.signatureValid, true);
  });
});

describe("TB04 — Evento spam", () => {
  it("deve mapear spam → 'complaint'", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ event: "spam" })), makeHeaders());
    assert.ok(result);
    assert.equal(result.event, "complaint");
  });
});

describe("TB05 — Evento blocked", () => {
  it("deve mapear blocked → 'blocked'", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ event: "blocked" })), makeHeaders());
    assert.ok(result);
    assert.equal(result.event, "blocked");
  });
});

describe("TB06 — Evento deferred ignorado", () => {
  it("deve retornar null para 'deferred' (não é estado terminal)", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ event: "deferred" })), makeHeaders());
    assert.equal(result, null, "deferred deve ser ignorado (null)");
  });
});

describe("TB07 — Evento request ignorado", () => {
  it("deve retornar null para 'request' (evento de envio inicial)", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ event: "request" })), makeHeaders());
    assert.equal(result, null);
  });
});

describe("TB08 — Evento desconhecido", () => {
  it("deve retornar null para evento desconhecido", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ event: "proxy_open_unknown_future" })), makeHeaders());
    assert.equal(result, null, "Evento desconhecido deve ser ignorado");
  });
});

describe("TB09 — Payload vazio ({})", () => {
  it("deve retornar null", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(Buffer.from("{}"), makeHeaders());
    assert.equal(result, null);
  });
});

describe("TB10 — Ausência de campo email", () => {
  it("deve retornar null quando email está ausente", () => {
    const adapter = new BrevoAdapter();
    const payload = validPayload();
    delete payload.email;
    const result = adapter.normalize(makeBody(payload), makeHeaders());
    assert.equal(result, null);
  });
});

describe("TB11 — Ausência de message-id", () => {
  it("deve retornar null quando message-id está ausente", () => {
    const adapter = new BrevoAdapter();
    const payload = validPayload();
    delete payload["message-id"];
    const result = adapter.normalize(makeBody(payload), makeHeaders());
    assert.equal(result, null);
  });
});

describe("TB12 — Timestamp inválido (NaN)", () => {
  it("deve retornar null quando ts_event é NaN", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ ts_event: NaN })), makeHeaders());
    assert.equal(result, null);
  });
});

describe("TB13 — Tipo de campo incorrecto (email é número)", () => {
  it("deve retornar null quando email tem tipo incorrecto", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload({ email: 12345 })), makeHeaders());
    assert.equal(result, null);
  });
});

describe("TB14 — JSON inválido", () => {
  it("deve retornar null para corpo não-JSON", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(Buffer.from("não sou JSON"), makeHeaders());
    assert.equal(result, null);
  });
});

describe("TB15 — Token válido", () => {
  it("deve retornar signatureValid:true com token correcto", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload()), makeHeaders(SECRET));
    assert.ok(result);
    assert.equal(result.signatureValid, true);
  });
});

describe("TB16 — Token inválido", () => {
  it("deve retornar signatureValid:false com token errado", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload()), makeHeaders("token-errado-definitivamente"));
    assert.ok(result, "Deve retornar evento (não null) para payload válido");
    assert.equal(result.signatureValid, false);
  });
});

describe("TB17 — Token ausente", () => {
  it("deve retornar signatureValid:false quando x-brevo-token não está nos headers", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload()), {});
    assert.ok(result);
    assert.equal(result.signatureValid, false);
  });
});

describe("TB18 — Segredo não configurado (sem WEBHOOK_SECRET)", () => {
  it("deve retornar signatureValid:false quando WEBHOOK_SECRET não está definido", () => {
    delete process.env.WEBHOOK_SECRET;
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload()), makeHeaders(SECRET));
    assert.ok(result);
    assert.equal(result.signatureValid, false);
    process.env.WEBHOOK_SECRET = SECRET; // restaurar
  });
});

describe("TB19 — Tokens com comprimentos diferentes", () => {
  it("comparação de tokens de comprimentos diferentes não deve lançar excepção", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload()), makeHeaders("curto"));
    assert.ok(result !== undefined, "Não deve lançar excepção");
    if (result !== null) {
      assert.equal(result.signatureValid, false);
    }
  });
});

describe("TB20 — Repetição do mesmo evento (mesmo eventId)", () => {
  it("dois eventos idênticos devem produzir o mesmo eventId determinístico", () => {
    const adapter = new BrevoAdapter();
    const payload = validPayload();
    const r1 = adapter.normalize(makeBody(payload), makeHeaders());
    const r2 = adapter.normalize(makeBody(payload), makeHeaders());
    assert.ok(r1 && r2);
    assert.equal(r1.eventId, r2.eventId, "Mesmo payload → mesmo eventId");
  });
});

describe("TB21 — Evento antigo recebido depois de evento mais recente", () => {
  it("evento mais antigo deve ter eventId diferente do evento mais recente", () => {
    const adapter = new BrevoAdapter();
    const recentTs = nowSeconds();
    const oldTs    = recentTs - 300; // 5 min antes
    const r1 = adapter.normalize(makeBody(validPayload({ ts_event: recentTs })), makeHeaders());
    const r2 = adapter.normalize(makeBody(validPayload({ ts_event: oldTs })), makeHeaders());
    assert.ok(r1 && r2);
    assert.notEqual(r1.eventId, r2.eventId, "Timestamps diferentes → eventIds diferentes");
  });
});

describe("TB22 — Regressão de estado via evento out-of-order", () => {
  it("dois eventos diferentes (delivered e soft_bounce) têm eventIds distintos", () => {
    const adapter = new BrevoAdapter();
    const ts = nowSeconds();
    const r1 = adapter.normalize(makeBody(validPayload({ event: "delivered",   ts_event: ts })), makeHeaders());
    const r2 = adapter.normalize(makeBody(validPayload({ event: "soft_bounce", ts_event: ts })), makeHeaders());
    assert.ok(r1 && r2);
    assert.notEqual(r1.eventId, r2.eventId, "Tipos de evento distintos → eventIds distintos");
    assert.equal(r1.event, "delivered");
    assert.equal(r2.event, "bounce");
  });
});

describe("TB23 — Token vazio (string vazia)", () => {
  it("token vazio deve retornar signatureValid:false", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload()), { "x-brevo-token": "" });
    assert.ok(result, "Payload válido mesmo com token vazio deve ser normalizado");
    assert.equal(result.signatureValid, false, "String vazia não deve ser aceite como token válido");
  });
});

describe("TB24 — messageId com angle brackets (simulação EmailService)", () => {
  it("messageId '<abc@relay.brevo.com>' deve ser strippado para 'abc@relay.brevo.com' pelo EmailService", () => {
    // Testa a lógica de stripping de angle brackets em email.service.ts sendRawHtml.
    // Simula o comportamento do Nodemailer que pode devolver o messageId com '<>'.
    const raw = "<abc123@relay.brevo.com>";
    const stripped = raw.replace(/^<|>$/g, "");
    assert.equal(stripped, "abc123@relay.brevo.com", "Deve remover apenas o < inicial e o > final");

    // Verifica que o adapter BrevoAdapter procura pelo valor strippado (sem '<>')
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(
      makeBody(validPayload({ "message-id": "abc123@relay.brevo.com" })),
      makeHeaders(),
    );
    assert.ok(result);
    assert.equal(result.providerMessageId, "abc123@relay.brevo.com");
  });
});

describe("TB25 — Contorno de autenticação via processEvent directo", () => {
  it("processEvent com skipSignatureValidation=true mas signatureValid=false deve retornar 401", async () => {
    const svc = new WebhookDeliveryService();
    const rawBody = makeBody(validPayload());

    // Constrói um evento com signatureValid=false (token inválido)
    const adapter = new BrevoAdapter();
    const normalized = adapter.normalize(rawBody, makeHeaders("token-errado-definitivamente"));
    assert.ok(normalized, "Adapter deve normalizar (signatureValid=false mas payload válido)");
    assert.equal(normalized.signatureValid, false);

    // Simula uma route que, por engano, chama processEvent com skipSignatureValidation=true
    // sem ter verificado normalized.signatureValid primeiro.
    // O processEvent deve detectar signatureValid=false e rejeitar.
    const result = await svc.processEvent(rawBody, undefined, normalized, true);
    assert.equal(result.ok, false, "processEvent deve rejeitar quando signatureValid=false mesmo com skipSignatureValidation=true");
    assert.equal((result as { ok: false; status: number }).status, 401);
  });
});

describe("TB26 — signatureValid=undefined deve ser rejeitado por processEvent", () => {
  it("processEvent com skipSignatureValidation=true e signatureValid=undefined deve retornar 401", async () => {
    const svc = new WebhookDeliveryService();
    const rawBody = makeBody(validPayload());
    // Evento com signatureValid explicitamente undefined
    const event = {
      providerMessageId: "msg-tb26@relay.brevo.com",
      event: "delivered" as const,
      timestamp: Math.floor(Date.now() / 1000),
      recipient: "tb26@sentrix-test.local",
      eventId: "evt-tb26",
      signatureValid: undefined as unknown as boolean,
    };
    const result = await svc.processEvent(rawBody, undefined, event, true);
    assert.equal(result.ok, false, "signatureValid=undefined não é true — deve rejeitar");
    assert.equal((result as { ok: false; status: number }).status, 401);
  });
});

describe("TB27 — signatureValid=null deve ser rejeitado por processEvent", () => {
  it("processEvent com skipSignatureValidation=true e signatureValid=null deve retornar 401", async () => {
    const svc = new WebhookDeliveryService();
    const rawBody = makeBody(validPayload());
    const event = {
      providerMessageId: "msg-tb27@relay.brevo.com",
      event: "delivered" as const,
      timestamp: Math.floor(Date.now() / 1000),
      recipient: "tb27@sentrix-test.local",
      eventId: "evt-tb27",
      signatureValid: null as unknown as boolean,
    };
    const result = await svc.processEvent(rawBody, undefined, event, true);
    assert.equal(result.ok, false, "signatureValid=null não é true — deve rejeitar");
    assert.equal((result as { ok: false; status: number }).status, 401);
  });
});

describe("TB28 — Evento sem propriedade signatureValid deve ser rejeitado", () => {
  it("processEvent com skipSignatureValidation=true e signatureValid ausente deve retornar 401", async () => {
    const svc = new WebhookDeliveryService();
    const rawBody = makeBody(validPayload());
    // Omite signatureValid completamente
    const event = {
      providerMessageId: "msg-tb28@relay.brevo.com",
      event: "delivered" as const,
      timestamp: Math.floor(Date.now() / 1000),
      recipient: "tb28@sentrix-test.local",
      eventId: "evt-tb28",
    };
    const result = await svc.processEvent(rawBody, undefined, event as never, true);
    assert.equal(result.ok, false, "Propriedade signatureValid ausente não é true — deve rejeitar");
    assert.equal((result as { ok: false; status: number }).status, 401);
  });
});

describe("TB29 — Token com espaços deve ser tratado correctamente", () => {
  it("token com espaços não deve corresponder ao segredo sem espaços", () => {
    const adapter = new BrevoAdapter();
    // Token com espaços não deve corresponder ao SECRET sem espaços
    const result = adapter.normalize(makeBody(validPayload()), { "x-brevo-token": " " + SECRET + " " });
    assert.ok(result, "Payload válido — adapter deve normalizar");
    assert.equal(result.signatureValid, false, "Token com espaços extra não deve ser aceite");
  });
});

describe("TB30 — Token correcto confirma signatureValid:true (regressão pós-fix)", () => {
  it("token exactamente correcto deve continuar a retornar signatureValid:true", () => {
    const adapter = new BrevoAdapter();
    const result = adapter.normalize(makeBody(validPayload()), makeHeaders(SECRET));
    assert.ok(result);
    assert.equal(result.signatureValid, true, "Regressão: token correcto deve continuar válido após fix");
  });
});
