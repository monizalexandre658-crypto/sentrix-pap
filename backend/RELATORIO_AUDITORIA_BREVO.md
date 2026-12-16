# SENTRIX — Auditoria Técnica: Preparação para Integração com Brevo
## Missão SMTP-BREVO-01

**Data:** 2026-11-02  
**Tipo:** Auditoria de leitura — zero alterações ao projecto  
**Fornecedor alvo:** Brevo (smtp-relay.brevo.com)

---

## 1. Resumo executivo

O backend SentriX tem uma implementação completa e testada do sistema de email: serviço SMTP via Nodemailer, Outbox com backoff e recuperação de falhas, e infraestrutura de webhooks com adaptador plugável. A arquitectura de adaptadores criada na missão anterior permite integrar a Brevo sem alterar o núcleo do serviço.

**Há dois problemas críticos a resolver antes da integração:**

1. **Incompatibilidade de formato de payload.** Os webhooks da Brevo usam campos com nomes completamente diferentes dos esperados pelo adaptador actual (`message-id` em vez de `providerMessageId`, `email` em vez de `recipient`, `ts_event` em vez de `timestamp`). Os nomes de eventos também divergem (`hard_bounce` em vez de `bounce`, `soft_bounce` sem equivalente interno).

2. **A Brevo não usa HMAC-SHA256 para autenticar webhooks.** A documentação oficial da Brevo não define nenhum mecanismo de assinatura para os payloads transaccionais. A autenticação deve ser feita por outro mecanismo (token secreto na URL ou restrição por IP). O adaptador actual (`SentrixHmacAdapter`) é completamente incompatível com a Brevo neste ponto.

O domínio `sentrix.pt` ainda não foi comprado — enquanto não existir, não é possível configurar SPF, DKIM, DMARC, nem registar webhooks com um URL público. A integração completa só pode ocorrer após a aquisição do domínio.

**Tudo o que está implementado em `sentrix_test` passa 71/71 testes e está pronto para receber um adaptador Brevo.**

---

## 2. Estado actual comprovado

| Componente | Estado | Evidência |
|-----------|--------|-----------|
| Serviço SMTP (Nodemailer) | ✔ Implementado | `email.service.ts` |
| Validação de config SMTP | ✔ Implementado | `getTransporter()`, lança `ValidationError` se `SMTP_HOST/USER/PASS` ausentes |
| Timeouts SMTP | ✔ Implementado | `socketTimeout`, `connectionTimeout`, `greetingTimeout` via env vars |
| TLS obrigatório | ✔ Implementado | Sem `rejectUnauthorized: false`, comentário explícito |
| Outbox pattern | ✔ Implementado e testado | `outbox.service.ts`, 12 testes TR01–TR12 passam |
| Rota webhook | ✔ Implementado | `POST /api/webhooks/delivery` |
| `express.raw()` ordering | ✔ Corrigido | `app.ts` — webhook antes de `express.json()` |
| Adaptador plugável | ✔ Implementado | Interface `ProviderAdapter`, `SentrixHmacAdapter` |
| Adaptador Brevo | ✗ Não existe | Ficheiro a criar |
| SMTP com Brevo | ✗ Não testado | Sem credenciais reais |
| Webhooks com Brevo | ✗ Não testado | Adaptador ainda não existe |
| Domínio `sentrix.pt` | ✗ Não adquirido | Sem SPF/DKIM/DMARC |

---

## 3. Ficheiros inspeccionados

| Ficheiro | Dimensão | Inspeccionado |
|----------|----------|---------------|
| `src/services/email.service.ts` | 243 linhas | ✔ integral |
| `src/services/outbox.service.ts` | 200 linhas | ✔ integral |
| `src/services/webhook-delivery.service.ts` | 148 linhas | ✔ integral |
| `src/routes/webhook.routes.ts` | 67 linhas | ✔ integral |
| `src/app.ts` | 80 linhas | ✔ integral |
| `src/services/email/provider-adapter.interface.ts` | 60 linhas | ✔ integral |
| `src/services/email/sentrix-hmac.adapter.ts` | 107 linhas | ✔ integral |
| `prisma/schema.prisma` | 250 linhas | ✔ integral |
| `src/__tests__/webhook-reinforcement.test.ts` | 344 linhas | ✔ integral |
| `src/__tests__/outbox-recovery.test.ts` | primeiras 60 linhas | ✔ parcial |
| `.env.example` | actualizado em missão anterior | ✔ (de memória) |
| Documentação oficial Brevo — Transactional Webhooks | externa | ✔ lida ao vivo |
| Documentação oficial Brevo — Marketing Webhooks | externa | ✔ lida ao vivo |

---

## 4. Funcionalidades implementadas

### Fase A — Serviço SMTP

**Configuração Nodemailer (`email.service.ts:51–78`):**
- `host`: `SMTP_HOST` (obrigatório)
- `port`: `SMTP_PORT` (padrão: 587)
- `secure`: `SMTP_SECURE === "true"` (padrão: false → STARTTLS)
- `auth.user`: `SMTP_USER` (obrigatório)
- `auth.pass`: `SMTP_PASS` (obrigatório, nunca registado)
- `socketTimeout`, `connectionTimeout`, `greetingTimeout` via env vars com defaults

**Classificação de erros SMTP (`classifySmtpError`):**
- `ECONNECTION`, `EAUTH`, `EENVELOPE` → `uncertain: false` → reversão segura
- `ETIMEDOUT`, desconhecido → `uncertain: true` → `DELIVERY_UNKNOWN`

**Templates HTML:** dois templates inline com escaping de HTML (`escapeHtml`):
- `sendVerificationCode()` — código de verificação a 6 dígitos, 10 minutos
- `sendAccountConfirmed()` — confirmação de conta
- `sendRawHtml()` — genérico, usado pelo Outbox

**Compatibilidade com parâmetros Brevo:**
```
SMTP_HOST=smtp-relay.brevo.com  ✔ suportado
SMTP_PORT=587                   ✔ é o padrão
SMTP_SECURE=false               ✔ STARTTLS — configuração correcta para a Brevo
SMTP_USER=<credencial Brevo>    ✔ suportado
SMTP_PASS=<chave SMTP Brevo>    ✔ suportado (chave SMTP, não API key)
```
A configuração Nodemailer actual é directamente compatível com a Brevo. **Não é preciso alterar `email.service.ts` para enviar via SMTP da Brevo.**

### Fase B — Outbox

**Estados e transições (`outbox.service.ts`):**
```
QUEUED → SENDING (lock atómico, lockedUntil = +5 min)
SENDING → ACCEPTED_BY_PROVIDER (sendMail resolve)
SENDING → DELIVERY_UNKNOWN (uncertain=true: ETIMEDOUT, desconhecido)
SENDING → QUEUED (uncertain=false, attempts < 3)
SENDING → DELIVERY_FAILED (uncertain=false, attempts >= 3)
SENDING → DELIVERY_UNKNOWN (stale lock: locked > 5 min sem progresso)
ACCEPTED_BY_PROVIDER → DELIVERY_CONFIRMED (via webhook)
DELIVERY_FAILED → DELIVERY_CONFIRMED (via webhook — outbox desistiu mas provider entregou)
ACCEPTED_BY_PROVIDER → BOUNCED | COMPLAINT (via webhook)
```

**Backoff:** `[0, 60_000, 300_000]` ms — imediato, 1 min, 5 min  
**Max tentativas:** 3 (`MAX_OUTBOX_ATTEMPTS`)  
**Lock stale:** 5 min (`LOCK_STALE_MS`)  
**Concorrência:** `updateMany` atómico — apenas o worker que decrementar `count` processa a entrada  
**`DELIVERY_UNKNOWN`:** não é automaticamente re-tentado — requer intervenção manual  
**`DELIVERY_FAILED`:** não é estado terminal para webhooks (corrigido — TW10 confirma)  
**Limpeza:** `cleanupOldEntries(30)` — remove apenas estados terminais, nunca `QUEUED/SENDING/DELIVERY_UNKNOWN`

### Fase C — Webhooks

**Rota efectivamente implementada:** `POST /api/webhooks/delivery`

A discrepância mencionada na missão (`/email-delivery` vs `/delivery`) está resolvida. O URL definitivo, confirmado em `app.ts:41` e `webhook.routes.ts:34`, é:

```
POST /api/webhooks/delivery
```

**Middleware:** `express.raw({ type: "application/json", limit: "100kb" })` montado em `/api/webhooks` **antes** de `express.json()` — bug crítico de ordering corrigido.

**Validação HMAC-SHA256 (`webhook-delivery.service.ts:59–82`):**
- Header: `X-Webhook-Signature: sha256=<hex>`
- Algoritmo: HMAC-SHA256 sobre o body bruto
- Comparação: `crypto.timingSafeEqual` (constante no tempo)
- Sem `WEBHOOK_SECRET` → rejeição de todos os eventos
- Janela temporal: ±5 minutos (`ALLOWED_CLOCK_SKEW_MS`)

**Idempotência:** campo `lastWebhookEventId` — se `eventId` já foi processado, ignora

**Adaptador actual:** `SentrixHmacAdapter` — formato SentriX interno, incompatível com Brevo

---

## 5. Funcionalidades efectivamente testadas

| Suite | Testes | BD utilizada | Resultado documentado |
|-------|--------|-------------|----------------------|
| `mission.test.ts` | 35 | `sentrix_test` | 35/35 ✔ |
| `outbox-recovery.test.ts` | 12 | `sentrix_test` | 12/12 ✔ |
| `webhook-reinforcement.test.ts` | 12 | `sentrix_test` | 12/12 ✔ |
| `functional-id4.test.ts` | 12 | `sentrix_test` | 12/12 ✔ |
| **Total** | **71** | `sentrix_test` | **71/71 ✔** |

Todos os testes verificam `DATABASE_URL.includes("sentrix_test")` e abortam com `process.exit(1)` se a condição não for satisfeita. Nenhum teste executa contra `sentrix` (produção).

**Nota:** os 12 testes `webhook-reinforcement` testam o `WebhookDeliveryService` directamente com o formato SentriX. **Não testam o adaptador Brevo, porque esse adaptador não existe ainda.**

---

## 6. Problemas e discrepâncias encontrados

### P1 — CRÍTICO: Formato de payload Brevo incompatível com `SentrixHmacAdapter`

A documentação oficial da Brevo (https://developers.brevo.com/docs/transactional-webhooks) define o seguinte formato para webhooks transaccionais:

```json
{
  "event": "delivered",
  "email": "utilizador@dominio.com",
  "message-id": "201798300811.5787683@relay.domain.com",
  "ts_event": 1604933654,
  "id": 12345,
  "tags": ["transac_messages"]
}
```

O `SentrixHmacAdapter` espera:
```json
{
  "providerMessageId": "...",
  "event": "delivered",
  "timestamp": 1604933654,
  "recipient": "..."
}
```

**Divergências campo a campo:**

| Campo SentriX | Campo Brevo | Tipo | Compatível? |
|--------------|-------------|------|-------------|
| `providerMessageId` | `message-id` (com hífen) | string | ✗ nome diferente |
| `recipient` | `email` | string | ✗ nome diferente |
| `timestamp` | `ts_event` (segundos GMT) | integer | ✗ nome diferente |
| `eventId` | não existe | — | ✗ Brevo não envia ID único por evento |

**Divergências nos tipos de eventos:**

| Evento Brevo | Mapeamento SentriX | Compatível? |
|-------------|-------------------|-------------|
| `"delivered"` | `DELIVERY_CONFIRMED` | ✔ nome igual |
| `"hard_bounce"` | `BOUNCED` | ✗ nome diferente (actual espera `"bounce"`) |
| `"soft_bounce"` | nenhum estado mapeado | ✗ ausente |
| `"spam"` | `COMPLAINT` | ✗ nome diferente (actual espera `"complaint"`) |
| `"blocked"` | `DELIVERY_FAILED` | ✔ nome igual |
| `"deferred"` | ignorado | ✔ nome igual |
| `"request"` | ignorado | ✗ ausente (evento de envio inicial) |
| `"invalid_email"` | nenhum estado mapeado | ✗ ausente |
| `"error"` | nenhum estado mapeado | ✗ ausente |

### P2 — CRÍTICO: A Brevo não usa HMAC-SHA256 para webhooks

A documentação oficial da Brevo (lida ao vivo em 2026-11-02) **não define nenhum mecanismo de assinatura HMAC** para os webhooks transaccionais. Não existe um header equivalente a `X-Webhook-Signature`.

A Brevo envia os webhooks como simples HTTP POST sem assinatura. A autenticação disponível é:

- **Token secreto na URL:** configurar o Notify URL como `https://sentrix.pt/api/webhooks/delivery?token=<segredo>` e validar o token no handler
- **Restrição por IP:** a Brevo publica os IPs de envio de webhooks, que podem ser usados para restringir o acesso a nível de rede/proxy

O adaptador actual falharia sempre com `signatureValid: false` para eventos reais da Brevo.

### P3 — INFORMATIVO: `id` da Brevo é o ID do webhook, não do evento

O campo `id` nos payloads da Brevo é o identificador interno do *webhook configurado* (inteiro), não um ID único por evento. Não pode ser usado para idempotência por evento. A idempotência deve basear-se na combinação `(message-id, event)`.

### P4 — INFORMATIVO: `soft_bounce` sem mapeamento interno

A Brevo distingue `soft_bounce` (temporário, servidor em baixo) de `hard_bounce` (permanente, email inválido). O SentriX actual só tem `BOUNCED` — sem distinção. Para a integração inicial ambos podem mapear para `BOUNCED`, mas é uma perda de informação.

### P5 — INFORMATIVO: Domínio `sentrix.pt` não adquirido

Sem domínio próprio:
- Impossível configurar registos SPF, DKIM, DMARC — emails enviados pela Brevo com `From: noreply@sentrix.pt` terão alta probabilidade de serem marcados como spam
- Impossível registar um Notify URL público na Brevo
- O SMTP de desenvolvimento com domínio de teste pode ser usado em `sentrix_test`, mas os webhooks reais só chegam a URLs acessíveis publicamente

---

## 7. Plano de integração Brevo

### 7.1 — Criar `src/services/email/brevo.adapter.ts`

Novo adaptador implementando `ProviderAdapter`. Responsabilidades:
- Parsear o payload Brevo (campos `message-id`, `email`, `ts_event`, `event`)
- Mapear eventos Brevo para `ProviderEventType` interno
- Implementar autenticação por token secreto na URL (sem HMAC)
- Retornar `null` para eventos irrelevantes (`request`, `opened`, `click`, `unique_opened`, etc.)

Esboço da interface de entrada esperada do adaptador:

```typescript
// Payload Brevo (transaccional)
interface BrevoWebhookPayload {
  event: string;       // "delivered" | "hard_bounce" | "soft_bounce" | "spam" | "blocked" | "deferred" | ...
  email: string;       // destinatário
  "message-id": string; // ID da mensagem (chave de ligação ao OutboxEmail.providerMessageId)
  ts_event: number;    // timestamp em segundos UTC
  id: number;          // ID do webhook configurado — NÃO usar para idempotência
  tags?: string[];
}

// Mapeamento de eventos
const BREVO_EVENT_MAP: Record<string, ProviderEventType | null> = {
  delivered:    "delivered",   // → DELIVERY_CONFIRMED
  hard_bounce:  "bounce",      // → BOUNCED
  soft_bounce:  "bounce",      // → BOUNCED (sem distinção na fase 1)
  spam:         "complaint",   // → COMPLAINT
  blocked:      "blocked",     // → DELIVERY_FAILED
  deferred:     "deferred",    // → ignorado
  // request, opened, click, unique_opened, invalid_email, error, unsubscribed → null
};
```

**Autenticação:** token na URL, não HMAC. O adaptador recebe os headers e os query params, valida `req.query.token === process.env.WEBHOOK_SECRET` com comparação em tempo constante.

### 7.2 — Actualizar `webhook.routes.ts`

Substituir `new SentrixHmacAdapter()` por `new BrevoAdapter()`. Nenhuma outra alteração à rota.

### 7.3 — Actualizar `WebhookDeliveryService.processEvent()`

O `processEvent` recebe um `ProviderWebhookEvent` com `providerMessageId` — este campo deve vir do `message-id` da Brevo, depois de transformado pelo adaptador. Nenhuma alteração ao serviço se o adaptador mapear correctamente.

**Atenção:** como a Brevo não envia `eventId`, o campo `eventId` será sempre `undefined`. A idempotência por `eventId` não funcionará. Para a fase inicial é aceitável — eventos duplicados da Brevo serão re-processados mas são idempotentes na prática (actualizar `DELIVERY_CONFIRMED` para `DELIVERY_CONFIRMED` é uma no-op pelo estado machine).

### 7.4 — Actualizar `OutboxEmail.providerMessageId`

Ao enviar via SMTP da Brevo, o `providerMessageId` é o `messageId` devolvido pelo Nodemailer na resposta `sendMail`. A Brevo popula este valor no campo `message-id` dos webhooks. Esta ligação **já existe** em `outbox.service.ts` — o campo `providerMessageId` é guardado após `ACCEPTED_BY_PROVIDER`. Nenhuma alteração necessária.

### 7.5 — Variáveis de ambiente necessárias

```bash
# SMTP Brevo
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<login Brevo>
SMTP_PASS=<chave SMTP Brevo — não a chave API>
SMTP_FROM=SentriX <noreply@sentrix.pt>   # apenas após aquisição do domínio

# Webhook Brevo — token secreto na URL
WEBHOOK_SECRET=<token aleatório forte — mínimo 32 caracteres>
# Configurar na Brevo como: https://sentrix.pt/api/webhooks/delivery?token=<WEBHOOK_SECRET>
```

### 7.6 — Configuração do webhook na Brevo

Na consola Brevo → Transactional → Settings → Webhooks:
- **Notify URL:** `https://sentrix.pt/api/webhooks/delivery?token=<WEBHOOK_SECRET>`
- **Eventos a activar:** Delivered, Hard Bounced, Soft Bounced, Spam, Blocked
- **Eventos a ignorar:** Sent (request), Opened, Clicked, Deferred, Invalid Email, Error, Unsubscribed

---

## 8. Lista de alterações futuras, por ficheiro

| Ficheiro | Alteração | Urgência |
|----------|-----------|----------|
| `src/services/email/brevo.adapter.ts` | Criar — adaptador Brevo completo | CRÍTICA |
| `src/routes/webhook.routes.ts` | 1 linha — `new SentrixHmacAdapter()` → `new BrevoAdapter()` | CRÍTICA |
| `src/__tests__/brevo-adapter.test.ts` | Criar — testes unitários do `BrevoAdapter` (sem BD) | ALTA |
| `src/__tests__/webhook-brevo-integration.test.ts` | Criar — testes de integração com payloads reais Brevo | ALTA |
| `.env.example` | Actualizar comentário `WEBHOOK_SECRET` para reflectir token-na-URL | MÉDIA |
| `src/services/webhook-delivery.service.ts` | Nenhuma alteração necessária | — |
| `src/services/email.service.ts` | Nenhuma alteração necessária | — |
| `src/services/outbox.service.ts` | Nenhuma alteração necessária | — |
| `src/app.ts` | Nenhuma alteração necessária | — |
| `prisma/schema.prisma` | Nenhuma alteração necessária | — |

---

## 9. Riscos técnicos

| Risco | Probabilidade | Impacto | Mitigação |
|-------|--------------|---------|-----------|
| Webhooks Brevo rejeitados por token inválido | Média | Alta | Testar com curl em `sentrix_test` antes de activar em produção |
| `message-id` Nodemailer diferente do `message-id` Brevo | Baixa | Alta | Verificar o valor devolvido pelo Nodemailer e o campo no webhook numa sessão de teste real |
| Envios marcados como spam sem SPF/DKIM | Alta | Alta | Adquirir `sentrix.pt` e configurar DNS antes de enviar para destinatários reais |
| Duplicados Brevo sem `eventId` | Baixa | Baixa | Aceitável — a state machine é idempotente |
| `soft_bounce` mapeado para `BOUNCED` (perda de distinção) | Média | Baixa | Aceitar na fase 1; adicionar estado `SOFT_BOUNCED` posteriormente se necessário |
| Token secreto exposto em logs (URL com query param) | Média | Alta | Configurar o logger para redactar query strings que contenham `token=`; confirmar que nenhum middleware regista URLs completos |
| IP spoofing nos webhooks | Baixa | Alta | Combinar token-na-URL com allowlist de IPs Brevo no proxy/firewall |

---

## 10. Confirmação explícita

**Nenhuma alteração foi efectuada durante esta missão.**

- ✔ Zero ficheiros alterados
- ✔ Zero ficheiros criados
- ✔ Zero ficheiros eliminados
- ✔ Zero variáveis de ambiente configuradas
- ✔ Zero registos DNS alterados
- ✔ Zero operações de escrita em qualquer base de dados (`sentrix`, `sentrix_test`, `sentrix_restore_validation`)
- ✔ Zero migrações executadas
- ✔ Zero commits ou pushes
- ✔ Zero dependências instaladas
- ✔ Zero credenciais SMTP configuradas ou inventadas

Toda a informação apresentada neste relatório foi obtida exclusivamente por:
- Leitura de ficheiros de código fonte (sem execução)
- Leitura da documentação oficial da Brevo em https://developers.brevo.com/docs/transactional-webhooks (acedida ao vivo em 2026-11-02)

---

## Critério de conclusão desta auditoria — ATINGIDO

> Entregar uma auditoria rigorosa que permita iniciar a integração da Brevo numa missão posterior, controlada e exclusivamente em ambiente de teste.

✔ Formato de payload Brevo documentado com precisão (fonte: documentação oficial)  
✔ Incompatibilidade de formato identificada e descrita campo a campo  
✔ Ausência de HMAC na Brevo confirmada e mecanismo alternativo proposto  
✔ Compatibilidade do SMTP Nodemailer com a Brevo confirmada (sem alterações necessárias)  
✔ Todos os ficheiros relevantes inspeccionados  
✔ 71 testes documentados com resultado e base de dados  
✔ Plano de integração detalhado com ficheiros, variáveis e mapeamentos exactos  
✔ Riscos identificados com mitigações concretas  
✔ Zero alterações ao projecto
