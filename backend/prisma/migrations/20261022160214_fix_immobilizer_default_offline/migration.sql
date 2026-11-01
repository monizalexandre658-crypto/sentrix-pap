-- AlterTable: corrigir valor predefinido para OFFLINE
ALTER TABLE "Vehicle" ALTER COLUMN "immobilizerState" SET DEFAULT 'OFFLINE';

-- Atualizar registos existentes com UNLOCKED (atribuído pela migração anterior como default)
-- Justificação: nenhum código de aplicação escreve ainda em Vehicle.immobilizerState;
-- todos os valores UNLOCKED resultam exclusivamente do default da migração anterior.
UPDATE "Vehicle" SET "immobilizerState" = 'OFFLINE' WHERE "immobilizerState" = 'UNLOCKED';
