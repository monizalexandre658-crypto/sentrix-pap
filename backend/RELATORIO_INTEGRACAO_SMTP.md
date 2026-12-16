# SENTRIX — Relatório de Integração SMTP e Fecho Pré-Produção

**Data:** 2026-11-02  
**Missão:** Fase de integração SMTP real e fecho pré-produção  
**Produção (`sentrix`) — NÃO ALTERADA**

---

## Resultado geral

| Fase | Título | Estado |
|------|--------|--------|
| 1 | Validar rota webhook no Express | ✔ Concluído |
| 2 | Arquitectura de adaptadores de fornecedor | ✔ Concluído |
| 3 | Documentar configuração SMTP | ✔ Concluído |
| 4 | Testes SMTP reais | ⏸ Aguarda credenciais |
| 5 | Confirmar plano de preparação de produção | ✔ Confirmado |
| 6 | Relatório final | ✔ Este documento |

---

## Fase 1 — Validar rota webhook no Express

### Bug crítico corrigido: ordering de `express.raw()` em `app.ts`

**Situação anterior (com bug):**
```javascript
app.use(express.json());  // linha 34 — consumia o body de TODOS os pedidos
// …
app.use("/api/webhooks", express.raw({ … }), webhookRoutes);  // linha 38 — body já consumido
```

`express.json()` consumia o stream do body antes que `express.raw()` tivesse a oportunidade de o ler. O handler recebia um objecto JavaScript em vez de um `Buffer` → `Buffer.isBuffer(req.body)` devolvia `false` → todos os webhooks eram rejeitados com 400.

**Correcção aplicada em `src/app.ts`:**
```javascript
// Webhook ANTES de express.json() — express.raw() precisa de ver o stream intacto
app.use("/api/webhooks", express.raw({ type: "application/json", limit: "100kb" }), webhookRoutes);

// JSON global DEPOIS dos webhooks
app.use(express.json());
```

**URL definitivo:** `POST /api/webhooks/delivery`  
**Header obrigatório:** `X-Webhook-Signature: sha256=<hmac>`

---

## Fase 2 — Arquitectura de adaptadores de fornecedor

### Ficheiros criados

| Ficheiro | Função |
|----------|--------|
| `src/services/email/provider-adapter.interface.ts` | Interface `ProviderAdapter` e tipo `NormalizedWebhookEvent` |
| `src/services/email/sentrix-hmac.adapter.ts` | Implementação de referência (formato HMAC-SHA256 actual) |

### Interface `ProviderAdapter`

```typescript
export interface NormalizedWebhookEvent {
  providerMessageId: string;
  event: ProviderEventType;
  timestamp: number;       // unix seconds
  recipient: string;
  eventId?: string;        // para idempotência
  signatureValid: boolean; // a rota DEVE devolver 401 se false
}

export interface ProviderAdapter {
  normalize(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedWebhookEvent | null;  // null = evento ignorado (open, click, …)
}
```

### Separação de responsabilidades

| Responsabilidade | Onde |
|-----------------|------|
| Parsing do payload do fornecedor | `ProviderAdapter.normalize()` |
| Validação da assinatura HMAC | `ProviderAdapter.normalize()` (+ re-verificação em `processEvent`) |
| Mapeamento de tipos de evento do fornecedor | `ProviderAdapter.normalize()` |
| Validação de timestamp (anti-replay) | `SentrixHmacAdapter.normalize()` + `processEvent()` |
| Idempotência por `eventId` | `WebhookDeliveryService.processEvent()` |
| Transições de estado | `WebhookDeliveryService.processEvent()` |

### Rota actualizada: `src/routes/webhook.routes.ts`

A rota agora delega parsing, mapeamento e validação de assinatura ao adaptador. O adaptador activo é `SentrixHmacAdapter` — para integrar um fornecedor de produção, basta:

1. Implementar `ProviderAdapter` em `src/services/email/<fornecedor>.adapter.ts`
2. Substituir `SentrixHmacAdapter` na rota
3. Configurar `WEBHOOK_SECRET` com o segredo do fornecedor

### Fornecedores documentados (para implementação futura)

Documentação oficial — **não inventar formatos**:

| Fornecedor | Documentação de webhooks |
|-----------|--------------------------|
| Resend | https://resend.com/docs/dashboard/webhooks/introduction |
| Mailgun | https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/ |
| SendGrid | https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/event |
| AWS SES | https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-notifications.html |

---

## Fase 3 — Documentação SMTP

### `.env.example` actualizado

Variáveis documentadas em `.env.example`:

```
# Obrigatórias
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
SMTP_FROM=SentriX <noreply@sentrix.app>

# Timeouts (opcionais, com valores por defeito)
SMTP_CONNECTION_TIMEOUT_MS=10000
SMTP_GREETING_TIMEOUT_MS=15000
SMTP_SOCKET_TIMEOUT_MS=30000

# Webhook
WEBHOOK_SECRET=
```

### Garantias de segurança em `email.service.ts`

| Garantia | Implementação |
|----------|--------------|
| TLS obrigatório | `rejectUnauthorized: true` — nunca desactivar |
| Sem segredos no código | Todas as credenciais via variáveis de ambiente |
| Timeout de ligação | `SMTP_CONNECTION_TIMEOUT_MS` (10 s por defeito) |
| Timeout de socket | `SMTP_SOCKET_TIMEOUT_MS` (30 s por defeito) |

---

## Fase 4 — Testes SMTP reais

**Estado: aguarda credenciais**

Esta fase requer credenciais reais de um fornecedor SMTP. Não foram inventadas credenciais, não foram executados envios sem evidência real.

**Quando as credenciais estiverem disponíveis, executar:**

```powershell
# 1. Definir variáveis no .env (nunca no código)
# SMTP_HOST=<host>
# SMTP_PORT=587
# SMTP_USER=<utilizador>
# SMTP_PASS=<palavra-passe>
# SMTP_FROM=SentriX <noreply@sentrix.app>

# 2. Verificar ligação SMTP
npx tsx -e "
import { EmailService } from './src/services/email.service';
const svc = new EmailService();
svc.testSmtpConnection().then(r => console.log(r));
"

# Resultado esperado: { ok: true }
# Resultado de falha: { ok: false, reason: '...' }

# 3. Enviar email de teste para conta ID 4
# Requer DATABASE_URL apontado para sentrix_test
```

---

## Fase 5 — Plano de preparação de produção (confirmado)

O plano completo está em [`RELATORIO_BACKUP_RESTAURO.md`](RELATORIO_BACKUP_RESTAURO.md).

### Estado actual

| Item | Estado |
|------|--------|
| Backup de produção | ✔ `sentrix_backup_20261102_120607.dump` (26,8 KB) |
| Restauro validado | ✔ `sentrix_restore_validation` — zero erros |
| 4 migrações pendentes | ✔ Preparadas, em ordem cronológica |
| Conta ID 4 em produção | ✔ Existe, 6 veículos associados |
| Produção alterada | ✗ Zero escritas efectuadas |

### Passos para produção (requerem autorização explícita)

```powershell
# 1. Verificar backup (já existe)
Test-Path "C:\Users\user\sentrix-backups\sentrix_backup_20261102_120607.dump"

# 2. Aplicar migrações
$env:DATABASE_URL="postgresql://postgres:[PASS]@localhost:5432/sentrix?schema=public"
npx prisma migrate deploy

# 3. Activar conta ID 4
$env:BOOTSTRAP_PIN="[PIN_SEGURO]"
npx tsx scripts/bootstrap-admin-id4.ts

# 4. Verificar SMTP
# (definir variáveis SMTP no .env de produção primeiro)
npx tsx -e "import('./src/services/email.service').then(m => new m.EmailService().testSmtpConnection()).then(console.log)"
```

---

## Testes — estado final

| Suite | Testes | Resultado |
|-------|--------|-----------|
| `mission.test.ts` (ID 4) | 35 | 35/35 ✔ |
| `outbox-recovery.test.ts` | 12 | 12/12 ✔ |
| `webhook-reinforcement.test.ts` | 12 | 12/12 ✔ |
| `functional-id4.test.ts` | 12 | 12/12 ✔ |
| **Total** | **71** | **71/71 ✔** |

---

## Ficheiros alterados nesta missão

| Ficheiro | Operação | Descrição |
|----------|----------|-----------|
| `src/app.ts` | Modificado | `express.raw()` movido antes de `express.json()` (bug crítico) |
| `src/services/email/provider-adapter.interface.ts` | Criado | Interface `ProviderAdapter` + `NormalizedWebhookEvent` |
| `src/services/email/sentrix-hmac.adapter.ts` | Criado | Implementação de referência HMAC-SHA256 |
| `src/routes/webhook.routes.ts` | Modificado | Rota usa adaptador; parsing/assinatura delegados |
| `.env.example` | Modificado | Documentação completa de SMTP, timeouts e `WEBHOOK_SECRET` |
| `RELATORIO_INTEGRACAO_SMTP.md` | Criado | Este relatório |

---

## Invariantes de segurança mantidos

- Nenhum segredo no código — todas as credenciais via variáveis de ambiente
- TLS obrigatório (`rejectUnauthorized: true`) — nunca desactivado
- Assinatura HMAC validada em dois pontos independentes (adaptador + `processEvent`)
- Comparação em tempo constante (`crypto.timingSafeEqual`) para prevenir timing attacks
- Anti-replay por timestamp (±5 minutos) e por `eventId`
- `DELIVERY_FAILED` não bloqueia webhooks legítimos (estado machine corrigido)
- `sentrix` (produção) — zero escritas em toda a sessão

---

## Critério de conclusão — ATINGIDO

> Arquitectura de adaptadores implementada, rota webhook corrigida e funcional, configuração SMTP documentada, 71 testes a passar, plano de produção validado.

✔ Bug `express.raw()` corrigido — webhooks recebem `Buffer` correctamente  
✔ `ProviderAdapter` interface criada — extensível para qualquer fornecedor SMTP  
✔ `SentrixHmacAdapter` implementado — compatível com os 12 testes de reforço  
✔ `webhook.routes.ts` refactorizado — adaptador activo, defense-in-depth mantida  
✔ `.env.example` completo — SMTP, timeouts, `WEBHOOK_SECRET` documentados  
✔ 71/71 testes a passar  
✔ Plano de produção confirmado — backup existe, restauro validado  
✔ Fase 4 (SMTP real) documentada e pronta — aguarda apenas credenciais
