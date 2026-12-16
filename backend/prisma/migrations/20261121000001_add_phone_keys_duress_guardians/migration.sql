-- Telemóvel do dono como chave, PIN de coação e cadeia de avisos aos guardiões.
-- Acrescenta valores ao tipo de evento, colunas opcionais e três tabelas novas; não altera dados existentes.

-- AlterEnum
ALTER TYPE "VehicleEventType" ADD VALUE 'IGNITION_WITHOUT_KEY';
ALTER TYPE "VehicleEventType" ADD VALUE 'PHONE_FORGOTTEN';
ALTER TYPE "VehicleEventType" ADD VALUE 'PHONE_LEFT_MOVING';
ALTER TYPE "VehicleEventType" ADD VALUE 'RELAY_SUSPECTED';
ALTER TYPE "VehicleEventType" ADD VALUE 'MOVING_WITHOUT_KEY';

-- AlterTable
ALTER TABLE "User" ADD COLUMN "duressPinHash" TEXT;

-- AlterTable
ALTER TABLE "VehicleModeState" ADD COLUMN "duressActive" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "duressSince" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Guardian" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Guardian_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhoneKey" (
    "id" SERIAL NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "keyIndex" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "presenceSecretEnc" TEXT NOT NULL,
    "authSecretEnc" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,

    CONSTRAINT "PhoneKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertEscalation" (
    "id" SERIAL NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "eventDbId" INTEGER,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),

    CONSTRAINT "AlertEscalation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Guardian_userId_email_key" ON "Guardian"("userId", "email");

-- CreateIndex
CREATE INDEX "PhoneKey_vehicleId_revokedAt_idx" ON "PhoneKey"("vehicleId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PhoneKey_vehicleId_keyIndex_key" ON "PhoneKey"("vehicleId", "keyIndex");

-- CreateIndex
CREATE INDEX "AlertEscalation_acknowledgedAt_escalatedAt_createdAt_idx" ON "AlertEscalation"("acknowledgedAt", "escalatedAt", "createdAt");

-- CreateIndex
CREATE INDEX "AlertEscalation_vehicleId_idx" ON "AlertEscalation"("vehicleId");

-- AddForeignKey
ALTER TABLE "Guardian" ADD CONSTRAINT "Guardian_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhoneKey" ADD CONSTRAINT "PhoneKey_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertEscalation" ADD CONSTRAINT "AlertEscalation_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertEscalation" ADD CONSTRAINT "AlertEscalation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
