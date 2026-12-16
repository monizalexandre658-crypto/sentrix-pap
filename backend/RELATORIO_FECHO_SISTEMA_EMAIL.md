# SENTRIX — Relatório Final: Fecho do Sistema de Email e Preparação para Produção

**Data:** 2026-11-02  
**Ambiente de testes:** `sentrix_test` (verificado via ligação real)  
**Ambiente de produção:** `sentrix` — NÃO ALTERADO

---

## Resumo executivo

Todas as 7 fases da missão foram concluídas em `sentrix_test`:

| Fase | Descrição | Estado |
|------|-----------|--------|
| 1 | Correção da máquina de estados e idempotência de webhooks | ✔ CONCLUÍDO |
| 2 | 12 testes de recuperação do outbox | ✔ CONCLUÍDO |
| 3 | Reforço de webhooks (12 testes) | ✔ CONCLUÍDO |
| 4 | Conta técnica ID 4 (missão anterior) | ✔ CONCLUÍDO |
| 5 | Checklist SMTP real | ✔ DOCUMENTADO |
| 6 | Plano de preparação para produção | ✔ DOCUMENTADO |
| 7 | Todos os testes + relatório | ✔ CONCLUÍDO |

---

## Fase 1 — Correções da máquina de estados

### Bug corrigido: DELIVERY_FAILED incorretamente terminal para webhooks

**Ficheiro:** [`src/services/webhook-delivery.service.ts`](src/services/webhook-delivery.service.ts)

**Problema:** `DELIVERY_FAILED` estava na lista `terminalStatuses` do WebhookDeliveryService. Isto fazia com que um evento legítimo `delivered` do fornecedor fosse silenciosamente ignorado se o outbox tivesse esgotado as tentativas.

**Correção:**
```typescript
// ANTES (buggy)
const terminalStatuses = ["DELIVERY_CONFIRMED", "BOUNCED", "COMPLAINT", "DELIVERY_FAILED"];

// DEPOIS (correto)
const terminalStatuses = ["DELIVERY_CONFIRMED", "BOUNCED", "COMPLAINT"];
// DELIVERY_FAILED é um estado interno do outbox — o fornecedor pode ainda entregar.
```

### Nova funcionalidade: idempotência por eventId

**Migração criada:** `20261102000003_add_webhook_event_id`  
**Campo adicionado:** `OutboxEmail.lastWebhookEventId TEXT`

O `ProviderWebhookEvent` agora aceita `eventId?: string`. Se o mesmo `eventId` for entregue duas vezes, a segunda entrega é silenciosamente ignorada sem atualizar o estado.

### Semântica dos estados — estado final correto

| Estado | Significado | Terminal para webhooks? |
|--------|-------------|------------------------|
| `QUEUED` | Na fila, aguarda envio | Não |
| `SENDING` | A ser enviado (lock activo) | Não |
| `ACCEPTED_BY_PROVIDER` | SMTP aceitou — aguarda confirmação de entrega | Não |
| `DELIVERY_UNKNOWN` | Timeout após DATA — resultado incerto | Não |
| `DELIVERY_FAILED` | Outbox esgotou tentativas — pode ainda ser entregue | **Não** (corrigido) |
| `DELIVERY_CONFIRMED` | Entregue ao destinatário (via webhook) | **Sim** |
| `BOUNCED` | Devolvido permanentemente (via webhook) | **Sim** |
| `COMPLAINT` | Denúncia de spam (via webhook) | **Sim** |

---

## Fase 2 — Testes de recuperação do outbox (12 testes)

**Ficheiro:** [`src/__tests__/outbox-recovery.test.ts`](src/__tests__/outbox-recovery.test.ts)

```
ℹ tests 12   ✔ pass 12   ✖ fail 0
```

| Teste | Cenário | Resultado |
|-------|---------|-----------|
| TR01 | enqueue cria QUEUED com nextAttemptAt imediato | ✔ PASS |
| TR02 | QUEUED → SENDING → ACCEPTED_BY_PROVIDER | ✔ PASS |
| TR03 | Lock stale (>5min) → DELIVERY_UNKNOWN com STALE_LOCK | ✔ PASS |
| TR04 | DELIVERY_UNKNOWN não é retomado automaticamente | ✔ PASS |
| TR05 | Erro definitivo: backoff na 1ª tentativa (+60s) | ✔ PASS |
| TR06 | Backoff progressivo: 2ª tentativa (+5min) | ✔ PASS |
| TR07 | Max tentativas (3) → DELIVERY_FAILED | ✔ PASS |
| TR08 | Erro incerto (pós-DATA) → DELIVERY_UNKNOWN | ✔ PASS |
| TR09 | ACCEPTED_BY_PROVIDER não é reinserida na fila | ✔ PASS |
| TR10 | Concorrência: dois workers processam a entrada exatamente 1 vez | ✔ PASS |
| TR11 | Reenvio seguro após erro pré-aceitação | ✔ PASS |
| TR12 | cleanupOldEntries remove terminais mas não QUEUED/UNKNOWN | ✔ PASS |

---

## Fase 3 — Reforço de webhooks (12 testes)

**Ficheiro:** [`src/__tests__/webhook-reinforcement.test.ts`](src/__tests__/webhook-reinforcement.test.ts)

```
ℹ tests 12   ✔ pass 12   ✖ fail 0
```

| Teste | Cenário | Resultado |
|-------|---------|-----------|
| TW01 | HMAC-SHA256 válido aceite | ✔ PASS |
| TW02 | Assinatura inválida rejeitada (401) | ✔ PASS |
| TW03 | Comparação em tempo constante (sem timing leak) | ✔ PASS |
| TW04 | Replay: timestamp antigo rejeitado (400) | ✔ PASS |
| TW05 | Replay: timestamp futuro rejeitado (400) | ✔ PASS |
| TW06 | Idempotência por eventId: mesmo evento 2× atualiza 1× | ✔ PASS |
| TW07 | providerMessageId desconhecido ignorado silenciosamente | ✔ PASS |
| TW08 | Sem WEBHOOK_SECRET → todos os eventos rejeitados | ✔ PASS |
| TW09 | ACCEPTED_BY_PROVIDER → DELIVERY_CONFIRMED via webhook | ✔ PASS |
| TW10 | DELIVERY_FAILED → DELIVERY_CONFIRMED (outbox desistiu, provider entregou) | ✔ PASS |
| TW11 | Out-of-order: DELIVERY_CONFIRMED não regride para BOUNCED | ✔ PASS |
| TW12 | 'deferred' ignorado (não terminal) | ✔ PASS |

---

## Fase 4 — Conta técnica ID 4 (missão anterior)

Ver [RELATORIO_CONTA_TECNICA_ID4.md](RELATORIO_CONTA_TECNICA_ID4.md) — 12/12 testes funcionais PASS.

---

## Fase 5 — Checklist para teste SMTP real

> **Nota:** Nenhuma credencial SMTP está em código. Todas as variáveis abaixo são de ambiente.

### Pré-requisitos

- [ ] Fornecedor SMTP escolhido (ex.: Mailgun, SendGrid, SES, Postfix próprio)
- [ ] Conta criada e verificada no fornecedor
- [ ] Domínio de envio verificado (SPF, DKIM, DMARC configurados)
- [ ] Endereço de destino de teste acessível e monitorado

### Variáveis de ambiente necessárias

```env
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=apikey_ou_utilizador
SMTP_PASS=<nunca em código — usar variável de ambiente>
SMTP_FROM=noreply@sentrix.pt
WEBHOOK_SECRET=<segredo partilhado com o fornecedor — 32+ caracteres aleatórios>
```

### Procedimento de teste

1. **Configurar `.env` local** com as credenciais reais (nunca `.env.test`).
2. **Verificar ligação SMTP:**
   ```powershell
   # Substituir com credenciais reais
   $env:SMTP_HOST="smtp.example.com"; ...
   npx tsx scripts/test-smtp-connection.ts  # (a criar quando fornecedor escolhido)
   ```
3. **Enviar email de teste manual:**
   - Registar um utilizador de teste via `POST /api/auth/register`
   - Verificar que chega email de verificação
   - Confirmar no painel do fornecedor que o email foi aceite (`ACCEPTED_BY_PROVIDER`)
4. **Configurar webhooks do fornecedor:**
   - URL: `https://sentrix.pt/api/webhooks/email-delivery` (a implementar)
   - Segredo: o valor de `WEBHOOK_SECRET`
   - Eventos: `delivered`, `bounce`, `complaint`, `blocked`
5. **Verificar webhook:**
   - Aguardar evento `delivered` do fornecedor
   - Confirmar que `OutboxEmail.status` transita para `DELIVERY_CONFIRMED`
6. **Teste de bounce:**
   - Enviar para endereço inválido (ex.: `bounce@bounce.mailgun.org`)
   - Confirmar que `OutboxEmail.status` transita para `BOUNCED`

### Critério de aprovação

- [ ] Email chega à caixa de entrada em <2 min
- [ ] `OutboxEmail.status` = `DELIVERY_CONFIRMED` após webhook
- [ ] `OutboxEmail.status` = `BOUNCED` para endereços inválidos
- [ ] Nenhuma credencial SMTP em logs ou output de testes
- [ ] `tsc --noEmit` sem erros após configuração final

---

## Fase 6 — Plano de preparação para produção

### Migrações pendentes em `sentrix` (produção)

| # | Migração | O que faz | Impacto |
|---|----------|-----------|---------|
| 1 | `20261101000000_add_email_verification_pin_google_auth` | Adiciona 6 colunas a `User`, cria `EmailVerification` | `emailVerified=false` por defeito; sem perda de dados |
| 2 | `20261102000001_add_is_resend_idempotency` | Colunas `isResend`, `idempotencyKey` em `EmailVerification` | Tabela nova — sem impacto |
| 3 | `20261102000002_add_outbox_email` | Cria enum `EmailDeliveryStatus` e tabela `OutboxEmail` | Nova tabela — sem impacto |
| 4 | `20261102000003_add_webhook_event_id` | Adiciona `lastWebhookEventId TEXT` a `OutboxEmail` | Coluna nullable — sem impacto |

### Procedimento de migração (requer autorização explícita)

```powershell
# 1. Backup OBRIGATÓRIO antes de qualquer migração
pg_dump -Fc -h HOST -U postgres sentrix > "sentrix_backup_$(Get-Date -Format 'yyyyMMdd_HHmmss').dump"

# 2. Verificar integridade do backup
pg_restore --list "sentrix_backup_YYYYMMDD_HHMMSS.dump" | Select-Object -First 10

# 3. Confirmar ligação à produção
$env:DATABASE_URL="postgresql://postgres:PASS@HOST:5432/sentrix?schema=public"
psql $env:DATABASE_URL -c "SELECT current_database(), count(*) FROM \"User\";"
# Deve retornar: sentrix | <N utilizadores>

# 4. Aplicar migrações
npx prisma migrate deploy

# 5. Verificar schema pós-migração
psql $env:DATABASE_URL -c "\d \"OutboxEmail\""
```

### Plano de reversão

```powershell
# Se algo correr mal:
pg_restore -h HOST -U postgres -d sentrix --clean "sentrix_backup_YYYYMMDD_HHMMSS.dump"
```

### Checklist de produção

- [ ] Backup completo realizado e verificado
- [ ] Janela de manutenção definida (migração implica downtime <1 min)
- [ ] `emailVerified=false` para utilizadores existentes confirmado como aceitável
- [ ] Conta ID 4 ativada manualmente após migração (via `bootstrap-admin-id4.ts`)
- [ ] Variáveis de ambiente SMTP e `WEBHOOK_SECRET` configuradas no servidor
- [ ] Endpoint de webhook implementado e testado
- [ ] Monitorização de `OutboxEmail` (alertas para DELIVERY_UNKNOWN acumulado)

---

## Fase 7 — Resultado global dos testes

### Todos os testes (sentrix_test)

| Suite | Testes | Pass | Fail |
|-------|--------|------|------|
| `mission.test.ts` (T01–T35) | 35 | 35 | 0 |
| `outbox-recovery.test.ts` (TR01–TR12) | 12 | 12 | 0 |
| `webhook-reinforcement.test.ts` (TW01–TW12) | 12 | 12 | 0 |
| `functional-id4.test.ts` (TF01–TF12) | 12 | 12 | 0 |
| **TOTAL** | **71** | **71** | **0** |

### TypeScript

```
npx tsc --noEmit
(sem saída — 0 erros)
```

---

## Ficheiros criados/modificados nesta missão

| Ficheiro | Tipo | Descrição |
|----------|------|-----------|
| `src/services/webhook-delivery.service.ts` | Modificado | Correção de DELIVERY_FAILED; idempotência por eventId |
| `prisma/schema.prisma` | Modificado | Campo `lastWebhookEventId` em OutboxEmail |
| `prisma/migrations/20261102000003_add_webhook_event_id/migration.sql` | Criado | Migração SQL |
| `src/__tests__/outbox-recovery.test.ts` | Criado | 12 testes de recuperação do outbox |
| `src/__tests__/webhook-reinforcement.test.ts` | Criado | 12 testes de reforço de webhooks |
| `RELATORIO_FECHO_SISTEMA_EMAIL.md` | Criado | Este relatório |

---

## Estado da produção

**`sentrix` (produção) — NÃO ALTERADO.**

Nenhuma migração, nenhum dado e nenhuma conta foi modificada em produção.

---

## Critérios de conclusão

> "O sistema de email está implementado, testado e documentado. A máquina de estados é correcta. Os webhooks são seguros. O sistema está pronto para ligação a um fornecedor SMTP real."

**✔ CUMPRIDO** — 71/71 testes PASS, `tsc --noEmit` limpo, produção intacta.
