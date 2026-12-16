-- Fase 0 do circuito sem papel: tarefas de instalação atribuídas pela administração ao instalador.
-- Novos estados ASSIGNED (atribuída) e ACCEPTED (aceite), dados do cliente e da morada, agenda e resposta do instalador.
-- Só acrescenta valores e colunas opcionais: os registos existentes não mudam.
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "InstallationStatus" ADD VALUE 'ASSIGNED';
ALTER TYPE "InstallationStatus" ADD VALUE 'ACCEPTED';

-- AlterTable
ALTER TABLE "Installation" ADD COLUMN     "address" TEXT,
ADD COLUMN     "assignedAt" TIMESTAMP(3),
ADD COLUMN     "assignedById" INTEGER,
ADD COLUMN     "assignedByName" TEXT,
ADD COLUMN     "customerEmail" TEXT,
ADD COLUMN     "customerName" TEXT,
ADD COLUMN     "customerPhone" TEXT,
ADD COLUMN     "customerUserId" INTEGER,
ADD COLUMN     "declineReason" TEXT,
ADD COLUMN     "installerNotifiedAt" TIMESTAMP(3),
ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "locality" TEXT,
ADD COLUMN     "longitude" DOUBLE PRECISION,
ADD COLUMN     "postalCode" TEXT,
ADD COLUMN     "respondedAt" TIMESTAMP(3),
ADD COLUMN     "scheduledEnd" TIMESTAMP(3),
ADD COLUMN     "scheduledStart" TIMESTAMP(3),
ADD COLUMN     "taskNotes" TEXT;

-- CreateIndex
CREATE INDEX "Installation_status_scheduledStart_idx" ON "Installation"("status", "scheduledStart");

-- CreateIndex
CREATE INDEX "Installation_customerUserId_idx" ON "Installation"("customerUserId");

-- AddForeignKey
ALTER TABLE "Installation" ADD CONSTRAINT "Installation_customerUserId_fkey" FOREIGN KEY ("customerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
