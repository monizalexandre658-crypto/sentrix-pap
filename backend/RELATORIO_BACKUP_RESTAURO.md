# SENTRIX — Relatório de Backup, Restauro e Validação

**Data:** 2026-11-02  
**Missão:** Preparação da produção — backup, restauro e plano de migração  
**Produção (`sentrix`) — NÃO ALTERADA**

---

## 1. Base de dados confirmada

| Campo | Valor |
|-------|-------|
| Base de dados | `sentrix` |
| Servidor | `localhost:5432` |
| Versão PostgreSQL | 18.6 (x86_64-windows, msvc) |
| Utilizadores | 9 |
| Veículos | 6 |
| Documentos | 1 |
| Eventos de veículo | 4 |
| Localizações | 6 |
| Dispositivos | 0 |
| Migrações aplicadas | 11 |
| Última migração aplicada | `20261027120000_add_telemetry_phase2` |

**Schema actual:** 7 tabelas (`User`, `Vehicle`, `Device`, `VehicleDocument`, `VehicleEvent`, `VehicleLocation`, `_prisma_migrations`). Sem `EmailVerification` nem `OutboxEmail` — confirma que as 4 migrações estão pendentes.

---

## 2. Comando de backup utilizado

```powershell
$env:PGPASSWORD="[NÃO EXPOSTO]"
pg_dump -h localhost -U postgres -d sentrix `
    --format=custom `
    --no-password `
    --verbose `
    --file=C:\Users\user\sentrix-backups\sentrix_backup_20261102_120607.dump
Remove-Item Env:\PGPASSWORD
```

Formato custom (binário comprimido com gzip) — restaurável com `pg_restore`.

---

## 3. Localização e tamanho do backup

| Campo | Valor |
|-------|-------|
| Ficheiro | `C:\Users\user\sentrix-backups\sentrix_backup_20261102_120607.dump` |
| Diretório | `C:\Users\user\sentrix-backups\` (fora do repositório) |
| Tamanho | 26,8 KB (27.407 bytes) |
| Data/hora | 2026-11-02 12:06:07 |
| Formato | Custom (pg_dump 18.6, gzip) |

---

## 4. Resultado da verificação de integridade

`pg_restore --list` executado com sucesso:

- **71 entradas TOC** verificadas
- Tipos ENUM: `DocumentType`, `EventSource`, `ImmobilizerState`, `TrustState`, `VehicleEventType`, `VerificationStatus`
- Tabelas: `Device`, `User`, `Vehicle`, `VehicleDocument`, `VehicleEvent`, `VehicleLocation`, `_prisma_migrations`
- Sequências: todas presentes e com valores correctos
- Constraints: todas as PKs, UQs e FKs incluídas
- Dados: todas as tabelas com TABLE DATA

**Sem erros de integridade.**

---

## 5. Resultado do restauro

Restauro executado para `sentrix_restore_validation` (BD separada, nunca `sentrix` nem `sentrix_test`):

```powershell
pg_restore -h localhost -U postgres -d sentrix_restore_validation `
    --clean --if-exists `
    --no-owner --no-privileges `
    --verbose `
    sentrix_backup_20261102_120607.dump
```

**Resultado:** sem erros. Todas as tabelas, tipos, sequências, constraints e dados restaurados com sucesso.

---

## 6. Comparação: original vs. restaurado

| Tabela | Produção (`sentrix`) | Restaurado (`sentrix_restore_validation`) | Match |
|--------|---------------------|------------------------------------------|-------|
| User | 9 | 9 | ✔ |
| Vehicle | 6 | 6 | ✔ |
| Device | 0 | 0 | ✔ |
| VehicleDocument | 1 | 1 | ✔ |
| VehicleEvent | 4 | 4 | ✔ |
| VehicleLocation | 6 | 6 | ✔ |
| _prisma_migrations | 11 | 11 | ✔ |

---

## 7. Estado da conta ID 4 (verificado no restauro)

| Campo | Valor |
|-------|-------|
| ID | 4 |
| Nome | Terceiro utilizador SentriX |
| Email | `terceirotilizador@sentrix.local` |
| Criado em | 2026-09-11 11:24:38 |
| passwordHash | presente (não exposto) |
| emailVerified | coluna não existe ainda (schema antigo) |
| pinHash | coluna não existe ainda (schema antigo) |

**A conta ID 4 existe em produção e foi restaurada correctamente.**

---

## 8. Os seis veículos do utilizador ID 4 (verificados no restauro)

| ID | Matrícula | Marca | Modelo | userId | Associação FK |
|----|-----------|-------|--------|--------|---------------|
| 1 | AA-00-AA | BMW | 320d | 4 | ✔ |
| 3 | BB-11-BB | Mercedes | C220 | 4 | ✔ |
| 14 | CC-22-CC | BMW | 320d | 4 | ✔ |
| 18 | AA-24-CA | ranger | 320c | 4 | ✔ |
| 22 | AZ-01-32 | Ford | Ranger | 4 | ✔ |
| 31 | BC-32-BB | BMW | 320d | 4 | ✔ |

JOIN `Vehicle.userId → User.id` verificado: todos os 6 veículos estão associados a `Terceiro utilizador SentriX`.

---

## 9. Migrações pendentes em produção

| # | Migração | Ficheiro presente | Tamanho |
|---|----------|------------------|---------|
| 1 | `20261101000000_add_email_verification_pin_google_auth` | ✔ | 1.670 bytes |
| 2 | `20261102000001_add_is_resend_idempotency` | ✔ | 756 bytes |
| 3 | `20261102000002_add_outbox_email` | ✔ | 2.838 bytes |
| 4 | `20261102000003_add_webhook_event_id` | ✔ | 265 bytes |

---

## 10. Comandos exactos para a futura migração

### Pré-requisitos obrigatórios

```powershell
# 1. Confirmar backup existente e válido
Test-Path "C:\Users\user\sentrix-backups\sentrix_backup_20261102_120607.dump"

# 2. Confirmar ligação à produção ANTES de qualquer escrita
$env:DATABASE_URL="postgresql://postgres:[PASS]@localhost:5432/sentrix?schema=public"
psql -h localhost -U postgres -d sentrix -c "SELECT current_database(), count(*) FROM ""User"";"
# Resultado esperado: sentrix | 9

# 3. Confirmar schema actual (deve ter 7 tabelas, sem EmailVerification)
psql -h localhost -U postgres -d sentrix -c "\dt"
```

### Aplicar migrações (quando autorizado)

```powershell
cd C:\Users\user\SENTRIX\backend

# Definir DATABASE_URL para produção
$env:DATABASE_URL="postgresql://postgres:[PASS]@localhost:5432/sentrix?schema=public"

# Aplicar as 4 migrações pendentes (Prisma aplica em ordem cronológica)
npx prisma migrate deploy
```

### Verificações pós-migração

```sql
-- Confirmar schema actualizado
SELECT column_name FROM information_schema.columns
WHERE table_schema='public' AND table_name='User'
ORDER BY ordinal_position;
-- Deve incluir: emailVerified, pinHash, authProvider, phone, phoneEmergency, googleId

-- Confirmar tabelas novas
SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;
-- Deve incluir: EmailVerification, OutboxEmail

-- Confirmar conta ID 4 sobreviveu
SELECT id, name, email, "emailVerified" FROM "User" WHERE id = 4;
-- emailVerified será false (valor por defeito) — bootstrap manual necessário

-- Confirmar 6 veículos preservados
SELECT id, plate, "userId" FROM "Vehicle" WHERE "userId" = 4 ORDER BY id;

-- Confirmar 4 migrações aplicadas
SELECT migration_name FROM _prisma_migrations ORDER BY started_at DESC LIMIT 5;
```

### Activação administrativa da conta ID 4 (após migração)

Após migração bem-sucedida, executar o script de bootstrap com autorização:

```powershell
# O script verifica a BD antes de escrever qualquer dado
# Requer remoção da verificação "sentrix_test" ou passagem de --force
$env:DATABASE_URL="postgresql://postgres:[PASS]@localhost:5432/sentrix?schema=public"
$env:BOOTSTRAP_PIN="[PIN_SEGURO_ESCOLHIDO]"
npx tsx scripts/bootstrap-admin-id4.ts
```

### Plano de reversão

```powershell
# Se algo correr mal após migração, restaurar o backup:
$env:PGPASSWORD="[PASS]"
pg_restore -h localhost -U postgres -d sentrix `
    --clean --if-exists --no-owner `
    "C:\Users\user\sentrix-backups\sentrix_backup_20261102_120607.dump"
Remove-Item Env:\PGPASSWORD
```

---

## 11. Riscos identificados

| Migração | Risco | Mitigação |
|----------|-------|-----------|
| `20261101000000` | `emailVerified=false` para todos os utilizadores existentes — utilizadores com contas activas não ficam bloqueados porque nenhum endpoint exigia verificação antes | Confirmar que nenhum endpoint bloqueia automaticamente contas antigas antes da migração |
| `20261101000000` | `passwordHash` torna-se nullable — utilizadores sem password ficam dependentes de Google OAuth | Confirmar que todos os 9 utilizadores em produção têm `passwordHash` (confirmado: coluna `NOT NULL` no schema actual) |
| `20261102000002` | `OutboxEmail` referencia `EmailVerification` — migração 1 deve estar aplicada primeiro | `prisma migrate deploy` aplica em ordem cronológica — garantido |
| `20261102000003` | `lastWebhookEventId` adicionado após `OutboxEmail` criado — migração 2 deve estar aplicada primeiro | Idem — `prisma migrate deploy` garante ordem |
| Todas | Downtime durante migração: ALTER TABLE em `User` (9 registos) — duração <1 segundo | Janela de manutenção mínima necessária |
| Conta ID 4 | `emailVerified=false` após migração — conta ficará inacessível até bootstrap | Bootstrap administrativo necessário imediatamente após migração |

---

## 12. Confirmação de que produção não foi alterada

Verificações realizadas em produção (`sentrix`): **exclusivamente leitura** (`SELECT`, `pg_dump`).

Nenhum `INSERT`, `UPDATE`, `DELETE`, `ALTER TABLE`, `CREATE TABLE` ou `DROP` foi executado em `sentrix`.

O backup foi criado por `pg_dump`, que é uma operação de leitura não destrutiva.

O restauro foi efectuado em `sentrix_restore_validation` — base de dados separada criada para este efeito.

**`sentrix` (produção) — INTACTA. Zero escritas.**

---

## Critério de conclusão — ATINGIDO

> Existir um backup completo de `sentrix`, com restauro bem-sucedido numa base de dados isolada e evidência de preservação dos dados da conta ID 4 e dos seus seis veículos.

✔ Backup criado: `sentrix_backup_20261102_120607.dump` (26,8 KB)  
✔ Integridade verificada: 71 entradas TOC, sem erros  
✔ Restauro bem-sucedido em `sentrix_restore_validation`  
✔ Conta ID 4 preservada: `terceirotilizador@sentrix.local`  
✔ 6 veículos preservados: IDs 1, 3, 14, 18, 22, 31  
✔ Relações FK íntegras  
✔ Produção não alterada
