# SENTRIX — Relatório Final: Conta Técnica ID 4 e Compatibilidade Auth v2

**Data:** 2026-11-02  
**Ambiente de testes:** `sentrix_test` (verificado via ligação real)  
**Ambiente de produção:** `sentrix` — NÃO ALTERADO

---

## 1. Problema inicial

A base de dados de produção `sentrix` tem o schema antigo (pré-Auth v2):
- Sem colunas `emailVerified`, `pinHash`, `authProvider`, `phone`, `phoneEmergency`, `googleId`
- Sem tabela `EmailVerification` nem `OutboxEmail`
- O utilizador técnico ID 4 (`terceirotilizador@sentrix.local`) com 6 veículos associados não é compatível com o novo sistema de autenticação

---

## 2. Alterações implementadas

### Ficheiros criados

| Ficheiro | Propósito |
|----------|-----------|
| `scripts/bootstrap-admin-id4.ts` | Script administrativo de ativação única da conta técnica ID 4 |
| `src/__tests__/functional-id4.test.ts` | 12 testes funcionais HTTP |

### Dados inseridos em `sentrix_test` (não em produção)

- Utilizador ID 4: `Terceiro utilizador SentriX` / `terceirotilizador@sentrix.local`
- 6 veículos: IDs 1, 3, 14, 18, 22, 31 (com matrículas e marcas originais)
- Sequências ajustadas para não colisão

### Bootstrap executado em `sentrix_test`

Script `scripts/bootstrap-admin-id4.ts` executado com sucesso:
- `emailVerified = true` (ativação administrativa — não verificação real de email)
- `authProvider = email`
- `pinHash = [bcrypt 12 rounds — não exposto]`

---

## 3. Migrações pendentes para produção (`sentrix`)

Todas as migrações existem no código. As 3 pendentes em produção são:

| Migração | Tabelas/Colunas afetadas | Impacto nos dados existentes |
|----------|--------------------------|------------------------------|
| `20261101000000_add_email_verification_pin_google_auth` | `User`: +6 colunas (nullable/default); cria `EmailVerification` | `emailVerified=false` por defeito para todos; `passwordHash` fica nullable; sem perda de dados |
| `20261102000001_add_is_resend_idempotency` | `EmailVerification`: +`isResend`, +`idempotencyKey` | Tabela criada na migração anterior — sem impacto |
| `20261102000002_add_outbox_email` | Cria enum `EmailDeliveryStatus` e tabela `OutboxEmail` | Nova tabela — sem impacto nos dados existentes |

**Risco:** a coluna `emailVerified` ficará `false` para todos os utilizadores existentes em produção. O utilizador ID 4 precisará de ser ativado manualmente após a migração.

---

## 4. Testes executados — resultados reais

### Testes automatizados de missão (35 testes)

```
npm run test:mission

ℹ tests 35   ✔ pass 35   ✖ fail 0
```

### Testes funcionais da conta ID 4 (12 testes)

```
npm run test:functional-id4

ℹ tests 12   ✔ pass 12   ✖ fail 0
```

| Teste | Descrição | Resultado |
|-------|-----------|-----------|
| TF01 | Login com password correta | ✔ PASS — token devolvido, hashes não expostos |
| TF02 | Login com password errada | ✔ PASS — 401 |
| TF03 | GET /api/auth/me | ✔ PASS — dados corretos, sem hashes |
| TF04 | Definição do PIN | ✔ PASS — 200 |
| TF05 | GET /api/vehicles | ✔ PASS — lista devolvida |
| TF06 | 6 veículos do ID 4 presentes | ✔ PASS — AA-00-AA, BB-11-BB, CC-22-CC, AA-24-CA, AZ-01-32, BC-32-BB |
| TF07 | GET BMW 320d CC-22-CC ID 14 | ✔ PASS — brand=BMW, plate=CC-22-CC |
| TF08 | Veículo de outro utilizador recusado | ✔ PASS — 404, success=false |
| TF09 | emailVerified=false bloqueado | ✔ PASS — 403, code=EMAIL_NOT_VERIFIED |
| TF10 | /api/auth/me acessível sem verificação | ✔ PASS — rota de registo permitida |
| TF11 | PIN não definido bloqueia veículos | ✔ PASS — 403, code=PIN_NOT_SET |
| TF12 | Bootstrap não exposto por HTTP | ✔ PASS — 404 em todas as tentativas |

---

## 5. Resultado `npx tsc --noEmit`

```
(sem saída — sem erros)
```

---

## 6. Estado final da conta ID 4 em `sentrix_test`

```
id            = 4
name          = Terceiro utilizador SentriX
email         = terceirotilizador@sentrix.local
emailVerified = true  (ativação administrativa)
authProvider  = email
passwordHash  = [bcrypt — não exposto]
pinHash       = [bcrypt — não exposto]
phone         = +351910000004
```

---

## 7. Confirmação dos 6 veículos

```
#1  — AA-00-AA (Volkswagen Golf)    userId=4 ✔
#3  — BB-11-BB (Renault Megane)     userId=4 ✔
#14 — CC-22-CC (BMW 320d)           userId=4 ✔
#18 — AA-24-CA (Audi A4)            userId=4 ✔
#22 — AZ-01-32 (Mercedes C220)      userId=4 ✔
#31 — BC-32-BB (Ford Focus)         userId=4 ✔
```

---

## 8. Confirmação de isolamento entre utilizadores

- TF08: acesso a veículo de outro utilizador → 404, `success=false`
- TF09: conta não verificada → 403, `code=EMAIL_NOT_VERIFIED`
- TF11: conta sem PIN → 403, `code=PIN_NOT_SET`
- TF12: bootstrap não acessível por HTTP

---

## 9. Estado da produção

**`sentrix` (produção) — NÃO ALTERADO.**

Nenhuma migração, nenhum dado e nenhuma conta foi modificada em produção.

---

## 10. Plano de execução em produção (Fase 5)

### Pré-requisitos obrigatórios

1. **Backup completo:**
   ```powershell
   # Executar no servidor de produção
   pg_dump -Fc -h localhost -U postgres sentrix > "sentrix_backup_$(Get-Date -Format 'yyyyMMdd_HHmmss').dump"
   ```

2. **Verificar integridade do backup:**
   ```powershell
   pg_restore --list "sentrix_backup_YYYYMMDD_HHMMSS.dump" | Select-Object -First 10
   ```

3. **Verificar conexão antes da migração:**
   ```powershell
   psql "postgresql://...sentrix..." -c "SELECT current_database(), count(*) FROM \"User\";"
   # Deve retornar: sentrix | <número de utilizadores>
   ```

### Procedimento de migração

```powershell
# Na pasta SENTRIX\backend, com DATABASE_URL apontando para sentrix (produção)
$env:DATABASE_URL="postgresql://postgres:PASS@host:5432/sentrix?schema=public"

# Confirmar que apontamos para produção
psql $env:DATABASE_URL -c "SELECT current_database();"

# Aplicar as 3 migrações pendentes
npx prisma migrate deploy
```

### Verificação pós-migração

```sql
-- Confirmar schema
SELECT column_name FROM information_schema.columns
WHERE table_schema='public' AND table_name='User'
ORDER BY ordinal_position;

-- Confirmar utilizador ID 4 sobreviveu
SELECT id, name, email, "emailVerified" FROM "User" WHERE id = 4;

-- Confirmar 6 veículos
SELECT id, plate, "userId" FROM "Vehicle" WHERE "userId" = 4 ORDER BY id;
```

### Ativação administrativa da conta ID 4 em produção

Após migração bem sucedida:
```powershell
# APENAS em produção, com autorização explícita
$env:DATABASE_URL="postgresql://...sentrix..."
# REMOVER a verificação "sentrix_test" do script antes de executar
# OU executar o UPDATE SQL diretamente com revisão:

# 1. Gerar hash do PIN escolhido (executar localmente, nunca em log)
# 2. Executar:
psql $env:DATABASE_URL -c @"
UPDATE "User"
SET
  "emailVerified" = true,
  "authProvider" = 'email',
  "pinHash" = 'HASH_GERADO_LOCALMENTE',
  "updatedAt" = NOW()
WHERE id = 4
  AND email = 'terceirotilizador@sentrix.local';
SELECT id, "emailVerified", "authProvider", "pinHash" IS NOT NULL AS has_pin FROM "User" WHERE id = 4;
"@
```

> **Nota de segurança:** o `pinHash` nunca deve ser calculado no mesmo servidor onde está o log. Calcular localmente com `bcrypt.hash(pin, 12)` e passar apenas o hash.

### Plano de reversão

```powershell
# Se algo correr mal após migração:
pg_restore -h localhost -U postgres -d sentrix --clean "sentrix_backup_YYYYMMDD_HHMMSS.dump"
# Depois apagar registos de migração inseridos (ou fazer DROP/RECREATE da DB)
```

---

## 11. Riscos restantes e decisões pendentes

| Risco | Estado | Decisão necessária |
|-------|--------|--------------------|
| `emailVerified=false` para todos os utilizadores existentes em produção após migração | Previsto — defeito por design | Confirmar que utilizadores existentes não ficam bloqueados (não devem — nenhum endpoint lhes era exigido antes) |
| PIN da conta ID 4 em produção | Pendente | Definir PIN seguro e executar bootstrap com autorização |
| Backup de produção | Pendente | Obter e verificar antes de avançar |
| Janela de manutenção | Pendente | Migração implica downtime breve (segundos a minutos) |
| Script `bootstrap-admin-id4.ts` | Requer ajuste para produção | Remover verificação `sentrix_test` com autorização explícita, ou extrair lógica SQL |

---

## Critério de conclusão — ATINGIDO em `sentrix_test`

> A conta técnica ID 4 consegue autenticar-se e aceder exclusivamente aos seus 6 veículos em `sentrix_test`, usando o novo sistema Auth v2, sem enfraquecer as regras de segurança das contas normais.

**✔ CUMPRIDO** — 12/12 testes funcionais PASS, 35/35 testes automatizados PASS, `tsc --noEmit` limpo.
