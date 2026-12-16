-- Fase A do circuito sem papel: aceitação da instalação pelo cliente (PIN + posição GNSS do dispositivo) e
-- documentos assinados e encadeados por dispositivo (certificado, garantia, comprovativo de encomenda).
-- Só cria e acrescenta: os registos existentes não mudam.
-- CreateEnum
CREATE TYPE "SignedDocumentKind" AS ENUM ('INSTALLATION_CERTIFICATE', 'WARRANTY', 'ORDER_RECEIPT');

-- AlterTable
ALTER TABLE "Installation" ADD COLUMN     "acceptLatitude" DOUBLE PRECISION,
ADD COLUMN     "acceptLongitude" DOUBLE PRECISION,
ADD COLUMN     "acceptPositionAt" TIMESTAMP(3),
ADD COLUMN     "customerAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "customerAcceptedById" INTEGER;

-- CreateTable
CREATE TABLE "SignedDocument" (
    "id" SERIAL NOT NULL,
    "token" TEXT NOT NULL,
    "kind" "SignedDocumentKind" NOT NULL,
    "number" TEXT NOT NULL,
    "deviceId" INTEGER,
    "vehicleId" INTEGER,
    "userId" INTEGER,
    "installationId" INTEGER,
    "orderId" INTEGER,
    "payload" JSONB NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "prevHash" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "signerKeyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "SignedDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SignedDocument_token_key" ON "SignedDocument"("token");

-- CreateIndex
CREATE UNIQUE INDEX "SignedDocument_number_key" ON "SignedDocument"("number");

-- CreateIndex
CREATE INDEX "SignedDocument_deviceId_id_idx" ON "SignedDocument"("deviceId", "id");

-- CreateIndex
CREATE INDEX "SignedDocument_userId_createdAt_idx" ON "SignedDocument"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SignedDocument_installationId_idx" ON "SignedDocument"("installationId");

