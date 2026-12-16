# RELATORIO_BREVO_03 — Missão SMTP-BREVO-03
**Revisão de Segurança, Idempotência e Consistência da Integração Brevo**

Data: 2026-11-02

---

## 1. Ficheiros Inspeccionados

| Ficheiro | Âmbito da Inspecção |
|---|---|
| `src/services/email/brevo.adapter.ts` | Autenticação por token, mapeamento de eventos, idempotência (eventId), dead code |
| `src/services/webhook-delivery.service.ts` | Fluxo HMAC, skipSignatureValidation, defesa-em-profundidade, state machine |
| `src/routes/webhook.routes.ts` | Injecção do token Brevo, verificação de signatureValid antes de processEvent |
| `src/app.ts` | Ordem dos middlewares (express.raw antes de express.json), comentário de autenticação |
| `src/services/email.service.ts` | Remoção de angle brackets no messageId, tipo de retorno sendRawHtml |
| `src/services/outbox.service.ts` | Persistência de providerMessageId após ACCEPTED_BY_PROVIDER |
| `src/services/email/provider-adapter.interface.ts` | Contrato ProviderAdapter, campo signatureValid em NormalizedWebhookEvent |
| `src/__tests__/brevo-adapter.test.ts` | Suite de testes unitários (25 testes TB01–TB25) |
| `src/__tests__/webhook-reinforcement.test.ts` | Suite de testes de reforço (13 testes TW01–TW13) |
| `src/__tests__/webhook-brevo-integration.test.ts` | Suite de integração end-to-end (12 testes TBI01–TBI12) |

---

## 2. Problemas Encontrados

### P1 — Dead code: variáveis secretBuf/tokenBuf declaradas mas não usadas (brevo.adapter.ts)
**Gravidade:** Baixa (code quality)
Duas variáveis `secretBuf` e `tokenBuf` (`Buffer.from(…)`) foram declaradas mas nunca referenciadas. A comparação HMAC usava directamente as strings `secret` e `token`. Código morto pode induzir em erro futuros leitores sobre o mecanismo de comparação.

### P2 — Comentário obsoleto em app.ts referia HMAC em vez de token URL
**Gravidade:** Baixa (documentação incorrecta)
O comentário acima do middleware de webhooks ainda dizia:
```
// Header required: X-Webhook-Signature: sha256=<hmac>
```
quando o mecanismo Brevo usa token em query string, sem HMAC.

### P3 — Lacuna arquitectural: skipSignatureValidation=true não enforçava signatureValid
**Gravidade:** Alta (vulnerabilidade potencial)
`processEvent` com `skipSignatureValidation=true` não verificava `signatureValid` no evento normalizado. Uma route futura poderia chamar `processEvent(..., true)` por engano sem ter verificado a autenticação do adapter, permitindo eventos não autenticados a entrar no sistema.

### P4 — Ausência de testes para token vazio, angle brackets e contorno directo
**Gravidade:** Média (cobertura de segurança insuficiente)
Três cenários críticos sem cobertura de teste:
- Token vazio (`""`) não era testado — poderia ser aceite como válido se a lógica mudasse
- Stripping de angle brackets no messageId não tinha teste end-to-end com o adapter
- Tentativa de contorno via `processEvent` directo com `signatureValid=false` e `skipSignatureValidation=true` não estava coberta

---

## 3. Problemas Corrigidos

### C1 — Remoção de dead code (brevo.adapter.ts)
Removidas as declarações `secretBuf` e `tokenBuf`. A comparação HMAC-keyed usa directamente as strings, conforme já estava a funcionar. **Zero impacto funcional.**

### C2 — Actualização do comentário em app.ts
Substituído:
```
// Header required: X-Webhook-Signature: sha256=<hmac>
```
por:
```
// Definitive public URL: POST /api/webhooks/delivery?token=<WEBHOOK_SECRET>
// Authentication:        Brevo token in URL query string (no HMAC signing).
```

### C3 — Defesa-em-profundidade em processEvent (webhook-delivery.service.ts)
Adicionado bloco após o skip HMAC:
```typescript
if (skipSignatureValidation && (event as { signatureValid?: boolean }).signatureValid === false) {
  return { ok: false, reason: "Invalid signature", status: 401 };
}
```
Garante que mesmo que uma route futura passe `skipSignatureValidation=true` sem verificar o adapter, o processEvent rejeita eventos com `signatureValid=false`.

### C4 — Novos testes de segurança adicionados

**TB23** (brevo-adapter.test.ts) — Token vazio deve retornar `signatureValid:false`

**TB24** (brevo-adapter.test.ts) — messageId com angle brackets: verifica que o stripping em `email.service.ts` e a correspondência com o campo do adapter funcionam correctamente

**TB25** (brevo-adapter.test.ts) — Contorno via processEvent directo com `signatureValid=false` e `skipSignatureValidation=true` deve retornar 401

**TW13** (webhook-reinforcement.test.ts) — Defesa-em-profundidade: mesmo cenário que TB25, mas testado directamente contra `WebhookDeliveryService` sem passar pelo adapter

---

## 4. Problemas que Permaneceram por Corrigir (Limitações Documentadas)

### L1 — soft_bounce e hard_bounce mapeiam ambos para BOUNCED
A distinção entre bounce temporário e permanente perde-se ao nível do estado interno. Para corrigir seria necessário adicionar o estado `SOFT_BOUNCED` ao enum `EmailDeliveryStatus` — alteração de schema fora do âmbito desta missão.

### L2 — lastWebhookEventId não actualizado quando estado terminal impede update
Quando o estado já é terminal (DELIVERY_CONFIRMED, BOUNCED, COMPLAINT) e chega um evento duplicado para esse mesmo estado, `lastWebhookEventId` não é actualizado. O estado correcto é mantido, mas a idempotência é parcialmente cega nestes casos. Correcção requereria lógica adicional (UPDATE mesmo para estados terminais quando eventId coincide).

### L3 — Correspondência Nodemailer messageId ↔ Brevo message-id não validada
A hipótese de que `info.messageId` (angle brackets stripped) corresponde ao campo `message-id` do webhook Brevo não foi validada com um envio real. Requer credenciais SMTP e domínio configurados (fora do âmbito).

### L4 — eventId não é chave de deduplicação perfeita
Dois eventos do mesmo tipo para a mesma mensagem no mesmo segundo produzem o mesmo hash SHA-256. Na prática extremamente improvável para eventos de entrega, e a state machine é idempotente, pelo que duplicados não causam danos.

---

## 5. Testes Executados

### Suite: brevo-adapter (25 testes)
| Teste | Descrição | Resultado |
|---|---|---|
| TB01 | Evento delivered válido | ✔ PASS |
| TB02 | Evento hard_bounce → bounce | ✔ PASS |
| TB03 | Evento soft_bounce → bounce (distinção perdida) | ✔ PASS |
| TB04 | Evento spam → complaint | ✔ PASS |
| TB05 | Evento blocked → blocked | ✔ PASS |
| TB06 | Evento deferred ignorado | ✔ PASS |
| TB07 | Evento request ignorado | ✔ PASS |
| TB08 | Evento desconhecido ignorado | ✔ PASS |
| TB09 | Payload vazio ({}) retorna null | ✔ PASS |
| TB10 | Ausência de campo email retorna null | ✔ PASS |
| TB11 | Ausência de message-id retorna null | ✔ PASS |
| TB12 | Timestamp inválido (NaN) retorna null | ✔ PASS |
| TB13 | Campo email com tipo incorrecto retorna null | ✔ PASS |
| TB14 | JSON inválido retorna null | ✔ PASS |
| TB15 | Token válido → signatureValid:true | ✔ PASS |
| TB16 | Token inválido → signatureValid:false | ✔ PASS |
| TB17 | Token ausente → signatureValid:false | ✔ PASS |
| TB18 | WEBHOOK_SECRET não definido → signatureValid:false | ✔ PASS |
| TB19 | Tokens comprimentos diferentes → sem excepção | ✔ PASS |
| TB20 | Mesmo payload → mesmo eventId (determinístico) | ✔ PASS |
| TB21 | Timestamps diferentes → eventIds diferentes | ✔ PASS |
| TB22 | Tipos de evento diferentes → eventIds diferentes | ✔ PASS |
| TB23 | **[NOVO]** Token vazio → signatureValid:false | ✔ PASS |
| TB24 | **[NOVO]** messageId angle brackets stripping | ✔ PASS |
| TB25 | **[NOVO]** Contorno via processEvent directo → 401 | ✔ PASS |
| **Total** | | **25/25 PASS** |

### Suite: outbox-recovery (12 testes)
| Teste | Descrição | Resultado |
|---|---|---|
| TR01–TR12 | Outbox pattern, backoff, lock stale, DELIVERY_UNKNOWN, concorrência, cleanup | ✔ 12/12 PASS |

### Suite: webhook-reinforcement (13 testes)
| Teste | Descrição | Resultado |
|---|---|---|
| TW01 | HMAC-SHA256: assinatura válida aceite | ✔ PASS |
| TW02 | HMAC-SHA256: assinatura inválida rejeitada | ✔ PASS |
| TW03 | Comparação em tempo constante: sem timing leak | ✔ PASS |
| TW04 | Replay: timestamp antigo rejeitado | ✔ PASS |
| TW05 | Replay: timestamp futuro rejeitado | ✔ PASS |
| TW06 | Idempotência por eventId | ✔ PASS |
| TW07 | providerMessageId desconhecido ignorado | ✔ PASS |
| TW08 | Sem WEBHOOK_SECRET → rejeição total | ✔ PASS |
| TW09 | ACCEPTED_BY_PROVIDER → DELIVERY_CONFIRMED | ✔ PASS |
| TW10 | DELIVERY_FAILED → DELIVERY_CONFIRMED via webhook | ✔ PASS |
| TW11 | Out-of-order: DELIVERY_CONFIRMED não regride | ✔ PASS |
| TW12 | deferred ignorado (não é estado terminal) | ✔ PASS |
| TW13 | **[NOVO]** Defesa-em-profundidade skipSignatureValidation | ✔ PASS |
| **Total** | | **13/13 PASS** |

### Suite: webhook-brevo-integration (12 testes)
| Teste | Descrição | Resultado |
|---|---|---|
| TBI01 | Pipeline completa: delivered → DELIVERY_CONFIRMED | ✔ PASS |
| TBI02 | Autenticação: token inválido → 401 | ✔ PASS |
| TBI03 | Autenticação: token ausente → 401 | ✔ PASS |
| TBI04 | Parsing: campos correctamente mapeados | ✔ PASS |
| TBI05 | Associação: message-id liga ao OutboxEmail correcto | ✔ PASS |
| TBI06 | Payload inválido → null → 200 (silencioso) | ✔ PASS |
| TBI07 | Evento desconhecido → null → sem DB write | ✔ PASS |
| TBI08 | Mesmo eventId processado duas vezes → sem alteração | ✔ PASS |
| TBI09 | Out-of-order: DELIVERY_CONFIRMED não regride | ✔ PASS |
| TBI10 | DELIVERY_FAILED → DELIVERY_CONFIRMED via webhook | ✔ PASS |
| TBI11 | message-id desconhecido → ignorado silenciosamente | ✔ PASS |
| TBI12 | spam Brevo → COMPLAINT | ✔ PASS |
| **Total** | | **12/12 PASS** |

### Total Global: **62/62 PASS** (25 + 12 + 13 + 12)

---

## 6. Resultado de `npx tsc --noEmit`

```
(sem output — zero erros de tipo)
```

**Resultado:** ✔ Zero erros TypeScript após todas as alterações da missão SMTP-BREVO-03.

---

## 7. Confirmação: Base de Dados

### sentrix (produção)
**NÃO FOI ALTERADA.** Nenhuma query, migração, UPDATE, INSERT ou DROP foi executada contra a base de dados `sentrix`.

### sentrix_restore_validation
**NÃO FOI ALTERADA.** A base de dados de validação não foi acedida nem modificada.

Todos os testes com acesso a base de dados usaram exclusivamente `sentrix_test`, com guarda em runtime:
```typescript
if (!DB_URL.includes("sentrix_test")) { process.exit(1); }
```
e verificação adicional no `before()`:
```typescript
assert.equal(db[0]?.current_database, "sentrix_test");
```

---

## 8. Confirmação: Outras Regras de Segurança

| Regra | Estado |
|---|---|
| Não executar migrações | ✔ Confirmado — zero migrações executadas |
| Não configurar credenciais SMTP | ✔ Confirmado |
| Não criar nem modificar ficheiros `.env` | ✔ Confirmado |
| Não comprar ou configurar domínios | ✔ Confirmado |
| Não instalar dependências | ✔ Confirmado — nenhum `npm install` executado |
| Não executar envios reais | ✔ Confirmado — todos os testes usam mocks ou sentrix_test |
| Não fazer commit nem push | ✔ Confirmado |
| Não apagar, reverter ou substituir alterações locais | ✔ Confirmado |
| Preservar o adaptador HMAC existente | ✔ Confirmado — SentrixHmacAdapter e validateSignature intactos |
| Inspecção do estado Git antes de alterações | ✔ Confirmado |

---

## 9. Estado Final

### **APROVADO COM LIMITAÇÕES**

**Aprovado** porque:
- Todos os 62 testes passam (25 unitários + 12 outbox + 13 reforço + 12 integração)
- Zero erros TypeScript (`tsc --noEmit`)
- Os 3 problemas de segurança/qualidade encontrados foram corrigidos (C1–C4)
- A defesa-em-profundidade (`skipSignatureValidation` + `signatureValid`) está implementada e testada
- A autenticação Brevo por token em URL está correctamente isolada do adaptador HMAC existente
- Nenhuma regra de segurança da missão foi violada

**Com limitações** porque:
- L1: soft_bounce e hard_bounce mapeiam para o mesmo estado BOUNCED (requer schema change)
- L2: lastWebhookEventId não actualizado em updates bloqueados por estado terminal
- L3: Correspondência Nodemailer messageId ↔ Brevo message-id não validada com envio real
- L4: eventId não é chave de deduplicação perfeita para eventos sub-segundo

Todas as limitações estão documentadas no código (comentários no brevo.adapter.ts) e neste relatório. Nenhuma representa um risco de segurança activo.
