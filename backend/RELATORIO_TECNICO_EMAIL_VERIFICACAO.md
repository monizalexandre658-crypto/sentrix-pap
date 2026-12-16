# SENTRIX — Relatório Técnico: Sistema de Verificação e Entrega de Email

**Data:** 2026-11-02  
**Estado:** Parcialmente em produção — sentrix_test validado, produção pendente de backup

---

## Resumo executivo

Implementação completa do sistema de verificação de email descrito na missão de engenharia, incluindo:
- Política exata de 6 reenvios com campo `isResend`
- Idempotência por chave por operação de reenvio
- Padrão outbox para recuperação de entregas interrompidas
- Estados de entrega SMTP granulares (7 estados)
- Arquitetura de webhooks com validação HMAC-SHA256
- 35 testes automatizados — **35 PASS, 0 FAIL** em `sentrix_test`

---

## 1. Migrações aplicadas

### sentrix_test ✅ APLICADO

| Migração | Ficheiro | Estado |
|----------|----------|--------|
| `20261101000000_add_email_verification_pin_google_auth` | Migration base (auth v2) | Aplicado em sessão anterior |
| `20261102000001_add_is_resend_idempotency` | Adiciona `isResend`, `idempotencyKey` a `EmailVerification` | **Aplicado** |
| `20261102000002_add_outbox_email` | Cria enum `EmailDeliveryStatus` e tabela `OutboxEmail` | **Aplicado** |

### sentrix (produção) ⚠️ PENDENTE

A base de dados de produção tem o schema antigo (sem `emailVerified`, `pinHash`, `authProvider`, `phone`, `phoneEmergency`, sem tabela `EmailVerification`). As migrações precisam de ser aplicadas por esta ordem:

1. `20261101000000_add_email_verification_pin_google_auth`
2. `20261102000001_add_is_resend_idempotency`
3. `20261102000002_add_outbox_email`

**Condições obrigatórias antes de aplicar:**
- Backup da base de dados `sentrix` confirmado
- Verificação explícita: `SELECT current_database()` retorna `sentrix` (não `sentrix_test`)
- Sem sessões activas durante a migração

---

## 2. Ficheiros criados/modificados

### Novos

| Ficheiro | Descrição |
|----------|-----------|
| `prisma/migrations/20261102000001_add_is_resend_idempotency/migration.sql` | Campo `isResend` + índice `idempotencyKey` |
| `prisma/migrations/20261102000002_add_outbox_email/migration.sql` | Enum `EmailDeliveryStatus` + tabela `OutboxEmail` |
| `src/services/outbox.service.ts` | Padrão outbox com lock, backoff, limpeza |
| `src/services/webhook-delivery.service.ts` | Interface de webhooks com HMAC-SHA256 |
| `src/routes/webhook.routes.ts` | `POST /api/webhooks/delivery` |
| `src/__tests__/mission.test.ts` | 35 testes obrigatórios |

### Modificados

| Ficheiro | Alterações principais |
|----------|-----------------------|
| `prisma/schema.prisma` | Enum `EmailDeliveryStatus`, campos `isResend`/`idempotencyKey`, modelo `OutboxEmail` |
| `src/services/email-verification.service.ts` | `createCode` (isResend=false), `createResendCode` (isResend=true, quota, idempotência) |
| `src/services/email.service.ts` | Timeouts SMTP configuráveis, `testSmtpConnection()`, `sendRawHtml()` |
| `src/controllers/auth.controller.ts` | `resendVerification` usa `createResendCode` + `X-Idempotency-Key` |
| `src/app.ts` | Registo de rotas de webhook com `express.raw()` |
| `package.json` | Script `test:mission` |

---

## 3. Política de reenvios (Secção 3)

- **Campo:** `EmailVerification.isResend BOOLEAN DEFAULT false`
- **Envio inicial de registo:** `createCode()` → `isResend=false`, não conta para a quota
- **Reenvios do utilizador:** `createResendCode()` → `isResend=true`, conta para a quota
- **Limite:** `MAX_RESENDS_PER_HOUR = 6` reenvios (`isResend=true`) por utilizador numa janela deslizante de 1 hora
- **Idempotência:** chave `X-Idempotency-Key` com janela de 10 minutos por operação de reenvio; chave duplicada dentro da janela retorna o slot existente sem consumir quota

---

## 4. Estados de entrega SMTP (Secção 4)

```
QUEUED → SENDING → ACCEPTED_BY_PROVIDER   (final — SMTP aceitou)
                 → DELIVERY_UNKNOWN        (timeout após DATA — incerto)
                 → DELIVERY_FAILED         (definitivo após MAX tentativas)
                 → QUEUED                  (backoff — tentativa intermédia)

ACCEPTED_BY_PROVIDER → DELIVERY_CONFIRMED  (apenas via webhook)
                     → BOUNCED             (apenas via webhook)
                     → COMPLAINT           (apenas via webhook)
```

**Classificação de erros:**
- `ECONNECTION`, `EAUTH`, `EENVELOPE` → `uncertain=false` (pré-aceitação — rollback seguro)
- `ETIMEDOUT`, desconhecido → `uncertain=true` (o servidor pode ter aceite — preservar código)

---

## 5. Padrão outbox (Secção 5)

- `OutboxService.enqueue()` cria entrada `QUEUED` antes de qualquer chamada SMTP
- `OutboxService.processOutbox(limit)` processa entradas com `nextAttemptAt <= now`
- Lock atómico: `status QUEUED → SENDING` (impede processamento duplo em multi-instância)
- Recuperação de locks antigos: entradas em `SENDING` há > 5 min → `DELIVERY_UNKNOWN`
- Backoff progressivo: imediato, 1 min, 5 min (3 tentativas máximo)
- Limpeza: `cleanupOldEntries(retentionDays=30)` remove estados terminais antigos

---

## 6. Configuração SMTP (Secção 8)

| Variável de ambiente | Valor por defeito | Obrigatório |
|---------------------|-------------------|-------------|
| `SMTP_HOST` | — | ✅ |
| `SMTP_PORT` | `587` | — |
| `SMTP_SECURE` | `false` | — |
| `SMTP_USER` | — | ✅ |
| `SMTP_PASS` | — | ✅ |
| `SMTP_FROM` | `SentriX <noreply@sentrix.app>` | — |
| `SMTP_SOCKET_TIMEOUT_MS` | `30000` | — |
| `SMTP_CONNECTION_TIMEOUT_MS` | `10000` | — |
| `SMTP_GREETING_TIMEOUT_MS` | `15000` | — |
| `WEBHOOK_SECRET` | — | ✅ (webhooks) |

---

## 7. Arquitetura de webhooks (Secção 9)

- **Endpoint:** `POST /api/webhooks/delivery`
- **Validação de assinatura:** HMAC-SHA256 (`X-Webhook-Signature: sha256=...`), comparação de tempo constante
- **Proteção contra replay:** janela de ±5 minutos no timestamp do evento
- **Idempotência:** eventos para entradas já em estado terminal são ignorados silenciosamente
- **Estado:** stub — `WEBHOOK_SECRET` deve ser configurado quando o fornecedor SMTP for escolhido

---

## 8. Testes automatizados (Secção 13)

**Execução:** `npm run test:mission` (requer sentrix_test acessível)

```
ℹ tests 35
ℹ pass  35
ℹ fail   0
ℹ duration_ms ~12 000
```

| Bloco | Testes | Categoria |
|-------|--------|-----------|
| 1 — Registo e verificação básica | T01–T08 | [INT] integração |
| 2 — Reenvios e idempotência | T09–T16 | [INT] integração |
| 3 — Classificação de erros SMTP | T17–T23 | [UNIT] unidade |
| 4 — OutboxService | T24–T28 | [INT] integração |
| 5 — WebhookDeliveryService | T29–T33 | [UNIT]+[INT] |
| 6 — Compatibilidade e segurança | T34–T35 | [INT] integração |

---

## 9. Teste SMTP real (Secção 14)

**Estado: PENDENTE — credenciais SMTP não fornecidas**

Para executar o teste SMTP real:
```typescript
import { testSmtpConnection } from "./src/services/email.service";
// Requer: SMTP_HOST, SMTP_USER, SMTP_PASS no ambiente
const result = await testSmtpConnection();
console.log(result); // { ok: true } ou { ok: false, reason: "SMTP connection failed (ECONNECTION)" }
```

---

## 10. Compatibilidade com conta antiga (ID 4) (Secção 11)

**Estado: PENDENTE — aguarda migração de produção**

O utilizador ID 4 existe apenas em `sentrix` (produção) com email `.local`.  
Após aplicar as migrações de produção, a conta terá `emailVerified=false` (valor por defeito da coluna).

**Ação necessária após migração:**
```sql
-- Executar APENAS em sentrix, com autorização explícita
UPDATE "User" SET "emailVerified" = true WHERE id = 4;
```
(Ou definir `pinHash` via mecanismo controlado, se necessário.)

---

## 11. Critérios de aceitação (Secção 16)

| Critério | Estado |
|----------|--------|
| `npx tsc --noEmit` passa | ✅ |
| 35 testes automatizados passam | ✅ |
| Migrações aplicadas a sentrix_test | ✅ |
| Políticas de segurança respeitadas | ✅ |
| Sem commits/push não autorizados | ✅ |
| Ambientes sentrix / sentrix_test separados | ✅ |
| Migração produção aplicada | ⏳ Pendente de backup |
| Teste SMTP real | ⏳ Pendente de credenciais |
| Webhooks com fornecedor real | ⏳ Pendente de escolha de fornecedor |

---

## 12. Próximas ações obrigatórias

1. **Backup sentrix** — confirmar backup antes de aplicar migrações de produção
2. **Migração produção** — aplicar as 3 migrações a `sentrix` com verificação de conexão
3. **Bootstrap conta ID 4** — definir `emailVerified=true` após migração (com autorização)
4. **Credenciais SMTP** — configurar `SMTP_*` no ambiente de produção e executar `testSmtpConnection()`
5. **WEBHOOK_SECRET** — configurar quando o fornecedor SMTP for escolhido
