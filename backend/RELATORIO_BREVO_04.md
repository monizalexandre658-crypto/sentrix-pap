# RELATORIO_BREVO_04 — Missão SMTP-BREVO-04
**Fecho de Segurança, Autenticação Explícita e Idempotência Concorrente**

Data: 2026-11-02

---

## 1. Ficheiros Inspeccionados

| Ficheiro | Resultado da Inspecção |
|---|---|
| `src/services/email/brevo.adapter.ts` | Autenticação por token: ok. HMAC-keyed comparison para timingSafeEqual: ok. |
| `src/services/email/provider-adapter.interface.ts` | `signatureValid: boolean` obrigatório em NormalizedWebhookEvent: ok. |
| `src/services/email/sentrix-hmac.adapter.ts` | HMAC-SHA256 intacto; não afectado pelas alterações Brevo. |
| `src/services/webhook-delivery.service.ts` | **Bug crítico encontrado:** `=== false` não rejeita `undefined`/`null`/ausente. **Corrigido.** |
| `src/routes/webhook.routes.ts` | Verificação `!normalized.signatureValid` antes de processEvent: correcta. |
| `src/services/outbox.service.ts` | Concorrência outbox: `updateMany WHERE status=QUEUED` já era atómica. |
| `src/services/email.service.ts` | Stripping de angle brackets e retorno de messageId: correctos. |
| `src/__tests__/brevo-adapter.test.ts` | 25→30 testes após esta missão. |
| `src/__tests__/webhook-reinforcement.test.ts` | 13→19 testes após esta missão. |
| `src/__tests__/webhook-brevo-integration.test.ts` | 12→15 testes após esta missão. |
| `src/__tests__/outbox-recovery.test.ts` | 12 testes; sem alterações necessárias. |

---

## 2. Problemas Confirmados

### P1 — CRÍTICO: `signatureValid === false` não rejeita `undefined`, `null` ou ausente
**Ficheiro:** `src/services/webhook-delivery.service.ts`  
**Código antes do fix:**
```typescript
if (skipSignatureValidation && (event as { signatureValid?: boolean }).signatureValid === false) {
  return { ok: false, reason: "Invalid signature", status: 401 };
}
```
**Impacto:** Um evento construído sem `signatureValid` (ou com `signatureValid: undefined`) passaria esta verificação e continuaria para processamento, mesmo com `skipSignatureValidation=true`. Qualquer chamador que omitisse `signatureValid` poderia contornar a defesa-em-profundidade.

### P2 — Risco de concorrência: transição de estado não era atómica ao nível da BD
**Ficheiro:** `src/services/webhook-delivery.service.ts`  
**Código antes do fix:**
```typescript
if (!terminalStatuses.includes(entry.status)) {
  await prisma.outboxEmail.update({ where: { id: entry.id }, data: { status: newStatus } });
}
```
**Impacto:** Dois pedidos concorrentes podiam ambos ler o estado não-terminal, ambos passar a verificação em memória, e ambos emitir UPDATE — com o segundo a sobrescrever o primeiro. Com tipos de evento diferentes (ex: delivered + bounce), podia resultar num estado final incorrecto dependendo da ordem de escrita.

---

## 3. Problemas Corrigidos

### C1 — Fix `=== false` → `!== true`
```typescript
// Antes (SMTP-BREVO-03):
if (skipSignatureValidation && (event as { signatureValid?: boolean }).signatureValid === false) {

// Depois (SMTP-BREVO-04):
if (skipSignatureValidation && (event as { signatureValid?: boolean }).signatureValid !== true) {
```
Agora apenas o booleano `true` explícito é aceite. `false`, `undefined`, `null`, e ausência de propriedade são todos rejeitados com 401.

### C2 — Transição de estado atómica com `updateMany` + filtro de estado na BD
```typescript
// Antes:
if (!terminalStatuses.includes(entry.status)) {
  await prisma.outboxEmail.update({ where: { id: entry.id }, data: { status: newStatus } });
}

// Depois:
await prisma.outboxEmail.updateMany({
  where: {
    id: entry.id,
    status: { notIn: terminalStatuses as never[] },
  },
  data: { status: newStatus, lastWebhookEventId: event.eventId ?? null, updatedAt: new Date() },
});
```
O filtro de estado é agora parte da cláusula WHERE executada atomicamente pela base de dados. O segundo pedido concorrente recebe `count: 0` porque o estado já é terminal — sem race condition.

---

## 4. Arquitectura de Autenticação Final

```
POST /api/webhooks/delivery?token=<WEBHOOK_SECRET>
        │
        ▼
  webhook.routes.ts
  ┌─────────────────────────────────────────────────────────────┐
  │ 1. Extrair req.query.token → injectar como x-brevo-token    │
  │ 2. adapter.normalize(rawBody, headers)                      │
  │    ├─ BrevoAdapter: valida token via HMAC-keyed compare      │
  │    │  retorna NormalizedWebhookEvent { signatureValid: bool }│
  │    └─ null → 200 "Event ignored" (payload irrelevante)      │
  │ 3. if (!normalized.signatureValid) → 401 (fronteira 1)      │
  │ 4. processEvent(rawBody, undefined, normalized, true)        │
  └─────────────────────────────────────────────────────────────┘
        │
        ▼
  webhook-delivery.service.ts
  ┌─────────────────────────────────────────────────────────────┐
  │ 5. skipSignatureValidation=true + signatureValid !== true   │
  │    → 401 (fronteira 2 — defesa-em-profundidade)             │
  │ 6. Timestamp validation (replay ±5min) → 400               │
  │ 7. Lookup por providerMessageId                             │
  │ 8. State machine + updateMany atómico                       │
  └─────────────────────────────────────────────────────────────┘
```

**Percurso HMAC (SentrixHmacAdapter):**
- Usa `validateSignature()` interno via `X-Webhook-Signature: sha256=<hmac>`
- `skipSignatureValidation=false` (default) — HMAC verificado em `processEvent`
- Não afectado pelas alterações Brevo

**Separação de percursos:**
- Brevo: autenticado pelo adapter (fronteira 1 na rota + fronteira 2 no serviço)
- HMAC: autenticado pelo serviço (`validateSignature`)
- Nenhum percurso permite eventos sem autenticação válida

---

## 5. Testes Negativos de Autenticação

| Teste | Cenário | Resultado |
|---|---|---|
| TB16 | Token inválido → signatureValid:false | ✔ |
| TB17 | Token ausente → signatureValid:false | ✔ |
| TB18 | WEBHOOK_SECRET não definido → signatureValid:false | ✔ |
| TB23 | Token vazio ("") → signatureValid:false | ✔ |
| TB25 | processEvent directo, skipSig=true, sig=false → 401 | ✔ |
| TB26 | processEvent directo, skipSig=true, sig=undefined → 401 | ✔ NEW |
| TB27 | processEvent directo, skipSig=true, sig=null → 401 | ✔ NEW |
| TB28 | processEvent directo, skipSig=true, sig ausente → 401 | ✔ NEW |
| TB29 | Token com espaços extra → signatureValid:false | ✔ NEW |
| TW02 | HMAC inválido → 401 | ✔ |
| TW08 | Sem WEBHOOK_SECRET → rejeição total | ✔ |
| TW13 | skipSig=true + sig=false → 401 | ✔ |
| TW14 | skipSig=true + sig=undefined → 401 | ✔ NEW |
| TW15 | skipSig=true + sig=null → 401 | ✔ NEW |
| TW16 | skipSig=true + sig ausente → 401 | ✔ NEW |
| TW17 | Token inválido não altera Outbox | ✔ NEW |
| TW18 | sig ausente não altera Outbox | ✔ NEW |

---

## 6. Testes de Concorrência

| Teste | Cenário | Resultado |
|---|---|---|
| TR10 | Dois workers outbox não processam mesma entrada | ✔ (SELECT FOR UPDATE SKIP LOCKED existia) |
| TW19 | Dois processEvent simultâneos com mesmo eventId | ✔ NEW — estado final correcto |

**Mecanismo (TW19):** `Promise.all([processEvent, processEvent])` com mesmo providerMessageId e eventId. Graças ao `updateMany WHERE status NOT IN terminal`, o segundo UPDATE encontra 0 rows. Estado final: `DELIVERY_CONFIRMED` exactamente uma vez.

---

## 7. Testes de Eventos Fora de Ordem e Estados Terminais

Transições permitidas:
- ✔ `ACCEPTED_BY_PROVIDER` → `DELIVERY_CONFIRMED` (TW09, TBI01)
- ✔ `ACCEPTED_BY_PROVIDER` → `BOUNCED` (TBI13)
- ✔ `ACCEPTED_BY_PROVIDER` → `COMPLAINT` (TBI12)
- ✔ `DELIVERY_FAILED` → `DELIVERY_CONFIRMED` (TW10, TBI10)
- ✔ `DELIVERY_CONFIRMED` **não** → `BOUNCED` (TW11, TBI09)
- ✔ `DELIVERY_CONFIRMED` **não** → `DELIVERY_FAILED` via blocked (TBI14) NEW
- ✔ `COMPLAINT` **não** é apagado por evento delivered posterior (TBI15) NEW
- ✔ Eventos duplicados (mesmo eventId) não provocam efeitos repetidos (TW06, TBI08)
- ✔ Eventos desconhecidos não alteram estado (TBI07)

---

## 8. Semântica Final de `lastWebhookEventId`

**Definição:** o `eventId` do **último evento que provocou uma transição de estado** na Outbox.

Propriedades:
- Actualizado apenas quando `updateMany` aplica a transição (count > 0)
- **Não** actualizado quando o estado já é terminal e o evento é ignorado
- **Não** actualizado quando o eventId é igual ao anterior (deduplicação prévia)
- Null quando não existiu nenhum evento com eventId conhecido

Esta semântica é intencionalmente "último evento processado que causou mudança", não "último evento recebido". A distinção é correcta porque eventos ignorados (out-of-order, terminais) não devem sobrescrever a referência ao evento que estabeleceu o estado.

**Limitação documentada:** se dois eventos diferentes chegarem no mesmo segundo para a mesma mensagem, os seus eventIds são distintos (incluem o tipo de evento no hash), pelo que a deduplicação funciona. A colisão só ocorre se o tipo E o segundo forem idênticos — extremamente improvável em produção.

---

## 9. Resultado das Suites de Testes

| Suite | Testes | PASS | FAIL |
|---|---|---|---|
| brevo-adapter | 30 (TB01–TB30) | 30 | 0 |
| outbox-recovery | 12 (TR01–TR12) | 12 | 0 |
| webhook-reinforcement | 19 (TW01–TW19) | 19 | 0 |
| webhook-brevo-integration | 15 (TBI01–TBI15) | 15 | 0 |
| **Total** | **76** | **76** | **0** |

---

## 10. Resultado de `npx tsc --noEmit`

```
(sem output — zero erros de tipo)
```

✔ Zero erros TypeScript após todas as alterações desta missão.

---

## 11. Confirmação de Isolamento de `sentrix_test`

Todos os testes com acesso a BD usam exclusivamente `sentrix_test`. Cada suite tem:
```typescript
if (!DB_URL.includes("sentrix_test")) { process.exit(1); }
// e em before():
assert.equal(db[0]?.current_database, "sentrix_test");
```
Nenhum teste atingiu `sentrix` ou `sentrix_restore_validation`.

---

## 12. Confirmação de Ausência de Alterações à Produção

| Regra | Estado |
|---|---|
| Não alterar `sentrix` | ✔ |
| Não alterar `sentrix_restore_validation` | ✔ |
| Não executar migrações | ✔ |
| Não alterar ficheiros `.env` | ✔ |
| Não configurar credenciais SMTP | ✔ |
| Não efectuar envios reais | ✔ |
| Não alterar DNS | ✔ |
| Não comprar domínios | ✔ |
| Não fazer commit nem push | ✔ |
| Não instalar dependências | ✔ |
| Não apagar nem reverter ficheiros | ✔ |
| Preservar adaptador HMAC existente | ✔ — SentrixHmacAdapter intacto |

---

## 13. Limitações que Continuam Pendentes

### L1 — soft_bounce e hard_bounce mapeiam para o mesmo estado BOUNCED
Distinção perdida ao nível do `EmailDeliveryStatus`. Requer adição de `SOFT_BOUNCED` ao enum — alteração de schema não autorizada nesta missão.

### L2 — Idempotência concorrente para eventos de tipos diferentes em simultâneo
`updateMany WHERE status NOT IN terminal` garante que o primeiro pedido vence. Porém, se dois pedidos de tipos distintos (ex: delivered + bounce) chegarem dentro da mesma janela de BD, o resultado depende da ordem de execução na BD — o estado final será o do primeiro UPDATE a ser processado. Este é o comportamento correcto ("primeiro ganha"), mas não há garantia de qual evento ganha em caso de simultaneidade exacta. Para garantia absoluta seria necessária uma restrição única ou SELECT FOR UPDATE explícito, o que requer alteração de schema ou redesign.

### L3 — Correspondência Nodemailer messageId ↔ Brevo message-id não validada
Requer envio real com credenciais e domínio configurados.

### L4 — eventId SHA-256 não é perfeito para sub-segundo
Dois eventos do mesmo tipo no mesmo segundo produzem o mesmo hash. Na prática seguro; a state machine é idempotente.

### L5 — Token em URL query string pode ser logado por proxies
Mitigação recomendada: redacção de query strings em logs do proxy/load balancer. Não é possível testar sem infraestrutura real.

---

## 14. Alterações de Schema Eventualmente Necessárias (apenas propostas)

### Proposta 1 — Estado SOFT_BOUNCED
```prisma
enum EmailDeliveryStatus {
  // ... estados existentes ...
  SOFT_BOUNCED  // bounce temporário (servidor destino indisponível)
}
```
Permitiria distinguir reenvio automático (soft) de remoção permanente (hard).

### Proposta 2 — Restrição única para deduplicação a nível de BD
```prisma
model OutboxEmail {
  // ...
  @@unique([providerMessageId, lastWebhookEventId])
  // ou uma tabela separada de eventos processados:
}

model ProcessedWebhookEvent {
  id         Int    @id @default(autoincrement())
  eventId    String @unique
  processedAt DateTime @default(now())
}
```
Garantiria deduplicação com `INSERT OR IGNORE` atómico, eliminando a race condition residual para eventos de tipos diferentes.

**Ambas as propostas aguardam autorização antes de execução.**

---

## 15. Classificação Final

### **APROVADO COM LIMITAÇÕES**

**Aprovado** porque:
- Bug crítico de autenticação corrigido (`=== false` → `!== true`) com 8 testes negativos
- Race condition de estado resolvida com `updateMany` atómico, demonstrado com TW19
- 76/76 testes passam; zero erros TypeScript
- Todas as regras de segurança da missão foram respeitadas
- Arquitectura de autenticação com duas fronteiras independentes (rota + serviço)
- SentrixHmacAdapter preservado e inalterado

**Com limitações** porque:
- L1–L5: limitações documentadas nas missões anteriores mantêm-se
- Deduplicação concorrente para tipos de evento diferentes tem comportamento "primeiro ganha" sem garantia de qual ganha — aceitável e seguro, mas não determinístico
- Idempotência perfeita requer alteração de schema (Proposta 2) aguardando autorização

**Não declarado pronto para produção** porque:
- Correspondência Nodemailer messageId ↔ Brevo message-id não validada com envio real
- Endpoint público requer HTTPS — não testado sem infraestrutura
- Recepção de webhook real de endereço IP Brevo não verificada
- Rate limiting do endpoint não implementado
