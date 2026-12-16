# SENTRIX — Relatório SMTP-BREVO-02
**Data:** 2026-11-02  
**Missão:** Integração Brevo — Implementação completa (Fases A–J)  
**Estado:** CONCLUÍDA

---

## 1. Resumo executivo

Integração completa do provider Brevo para webhooks de entrega transaccional. A pipeline HTTP → BrevoAdapter → WebhookDeliveryService → OutboxEmail está implementada, testada (58/58) e validada pelo compilador TypeScript sem erros.

Nenhuma credencial SMTP foi configurada. Nenhum envio real foi efectuado. Nenhuma migração foi executada. Nenhuma base de dados de produção foi alterada.

---

## 2. Ficheiros criados ou alterados

| Ficheiro | Operação | Descrição |
|---|---|---|
| `src/services/email/brevo.adapter.ts` | CRIADO | BrevoAdapter — normaliza payloads Brevo, autentica via token URL |
| `src/services/email/provider-adapter.interface.ts` | CRIADO (sessão anterior) | Interface ProviderAdapter + NormalizedWebhookEvent |
| `src/services/email/sentrix-hmac.adapter.ts` | CRIADO (sessão anterior) | Adaptador HMAC preservado para desenvolvimento |
| `src/services/email.service.ts` | ALTERADO | sendRawHtml devolve `{ messageId: string }` em vez de void |
| `src/services/outbox.service.ts` | ALTERADO | Guarda providerMessageId após ACCEPTED_BY_PROVIDER |
| `src/services/webhook-delivery.service.ts` | ALTERADO | Parâmetro skipSignatureValidation para Brevo |
| `src/routes/webhook.routes.ts` | ALTERADO | Usa BrevoAdapter, injeta token URL como header sintético |
| `src/app.ts` | ALTERADO (sessão anterior) | express.raw() antes de express.json() |
| `src/__tests__/brevo-adapter.test.ts` | CRIADO | 22 testes unitários TB01–TB22 |
| `src/__tests__/webhook-brevo-integration.test.ts` | CRIADO | 12 testes de integração TBI01–TBI12 |
| `src/__tests__/outbox-recovery.test.ts` | ALTERADO | StubEmailService.sendRawHtml corrigido para devolver `{ messageId }` |
| `src/__tests__/mission.test.ts` | ALTERADO | 3 stubs de transport corrigidos para devolver `{}` |
| `package.json` | ALTERADO | Adicionados `test:brevo-adapter` e `test:webhook-brevo-integration` |

---

## 3. Resultados dos testes

**Executados em:** `sentrix_test` (guarda verificada em runtime)  
**tsc --noEmit:** zero erros

| Suite | Testes | Pass | Fail |
|---|---|---|---|
| `brevo-adapter` (unit) | 22 | 22 | 0 |
| `outbox-recovery` (int) | 12 | 12 | 0 |
| `webhook-reinforcement` (int) | 12 | 12 | 0 |
| `webhook-brevo-integration` (int) | 12 | 12 | 0 |
| **Total** | **58** | **58** | **0** |

---

## 4. Decisões de arquitectura

### 4.1 Autenticação Brevo
Brevo não assina payloads com HMAC. Usa um token secreto na query string (`?token=WEBHOOK_SECRET`). A rota injeta `req.query.token` como header sintético `x-brevo-token` antes de chamar `adapter.normalize()`, mantendo a interface `ProviderAdapter` inalterada e o `SentrixHmacAdapter` sem impacto.

Comparação em tempo constante via HMAC-keyed digest (`sha256("brevo-token-compare", secret)` vs `sha256("brevo-token-compare", token)`) — evita exception de length mismatch e timing leak.

### 4.2 Idempotência
Brevo não emite IDs únicos por evento. EventId derivado deterministicamente:  
`SHA-256(message-id + ":" + event + ":" + ts_event)`  

Limitação documentada: dois eventos do mesmo tipo para a mesma mensagem no mesmo segundo produzem o mesmo hash. Na prática irrelevante para eventos terminais; o state machine é também idempotente.

### 4.3 providerMessageId
`outbox.service.ts` agora guarda o `messageId` devolvido pelo Nodemailer após `ACCEPTED_BY_PROVIDER`. O Nodemailer pode devolver o campo com `<angle brackets>` — o serviço faz strip. Correspondência com o campo `message-id` do Brevo é uma **hipótese não validada** até haver envio real com credenciais configuradas.

### 4.4 skipSignatureValidation
`WebhookDeliveryService.processEvent` aceita `skipSignatureValidation = false` (default). O fluxo Brevo passa `true` porque a autenticação é feita pelo BrevoAdapter antes de chamar o serviço. Os 12 testes `webhook-reinforcement` continuam a testar o fluxo HMAC sem alteração.

### 4.5 Mapeamento de eventos
| Evento Brevo | Interno | Status OutboxEmail |
|---|---|---|
| `delivered` | `delivered` | DELIVERY_CONFIRMED |
| `hard_bounce` | `bounce` | BOUNCED |
| `soft_bounce` | `bounce` | BOUNCED (distinção perdida — documentada) |
| `spam` | `complaint` | COMPLAINT |
| `blocked` | `blocked` | DELIVERY_FAILED |
| `deferred`, `request`, `opened`, `click`, `unique_opened`, `invalid_email`, `error`, `unsubscribed` | — | ignorado (null → HTTP 200) |
| desconhecido | — | ignorado (null → HTTP 200) |

---

## 5. Limitações e pendências para pré-produção

1. **Correspondência Nodemailer ↔ Brevo message-id** — hipótese não validada. Necessita envio real com credenciais SMTP Brevo configuradas e comparação directa do `info.messageId` com o campo `message-id` do webhook.

2. **Credenciais SMTP** — não configuradas nesta missão (regra de segurança). Devem ser adicionadas ao `.env` de produção quando a conta Brevo estiver activa.

3. **Redacção de query string em logs** — o token `?token=...` pode aparecer em access logs de reverse proxies. Configurar redacção antes do go-live.

4. **IP allowlist** — Brevo publica ranges de IP. Configurar na firewall/load balancer como camada adicional.

5. **soft_bounce vs hard_bounce** — ambos mapeiam para BOUNCED. Se for necessária distinção (reactivação automática para soft bounce), adicionar estado SOFT_BOUNCED ao schema.

---

## 6. Regras de segurança — verificação

| Regra | Estado |
|---|---|
| NÃO alterar base de dados `sentrix` | ✔ cumprida |
| NÃO alterar base de dados `sentrix_restore_validation` | ✔ cumprida |
| NÃO executar migrações | ✔ cumprida |
| NÃO configurar credenciais SMTP reais | ✔ cumprida |
| NÃO criar nem alterar ficheiros `.env` | ✔ cumprida |
| NÃO instalar dependências sem autorização | ✔ cumprida |
| NÃO fazer commit nem push | ✔ cumprida |
| NÃO apagar ou reverter alterações locais | ✔ cumprida |
| Todos os testes em `sentrix_test` | ✔ verificado em runtime (process.exit se falhar) |
| Preservar funcionalidades existentes | ✔ verificado (12/12 webhook-reinforcement, 12/12 outbox-recovery) |
