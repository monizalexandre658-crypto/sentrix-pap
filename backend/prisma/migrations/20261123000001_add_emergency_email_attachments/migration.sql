-- Email do contacto de emergência e anexos (PDF) na fila de emails.
-- Só acrescenta duas colunas que aceitam null; não altera nem apaga dados existentes.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "emergencyEmail" TEXT;

-- AlterTable
ALTER TABLE "OutboxEmail" ADD COLUMN "attachments" JSONB;
