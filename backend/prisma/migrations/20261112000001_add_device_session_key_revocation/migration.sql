-- V6.5: sessões do dispositivo, revogação de chaves e caixa de entrada de envelopes.
-- Só as tabelas novas; as diferenças antigas entre o esquema e as migrações (Device_vehicleId_fkey,
-- OutboxEmail.updatedAt) ficaram de fora de propósito.

-- CreateTable
CREATE TABLE "DeviceKey" (
    "id" SERIAL NOT NULL,
    "deviceId" INTEGER NOT NULL,
    "keyId" INTEGER NOT NULL,
    "publicKey" TEXT,
    "revoked" BOOLEAN NOT NULL DEFAULT false,
    "revokedAt" TIMESTAMP(3),
    "revocationVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceSession" (
    "deviceId" INTEGER NOT NULL,
    "activeEpoch" BIGINT NOT NULL,
    "activeSaltHash" TEXT NOT NULL,
    "sessionVersion" INTEGER NOT NULL DEFAULT 1,
    "cloneSuspected" BOOLEAN NOT NULL DEFAULT false,
    "lastAdvancedEpoch" BIGINT,
    "lastAdvanceUncertain" BOOLEAN NOT NULL DEFAULT false,
    "alternationCount" INTEGER NOT NULL DEFAULT 0,
    "alternationFirstAt" TIMESTAMP(3),
    "alternationConns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceSession_pkey" PRIMARY KEY ("deviceId")
);

-- CreateTable
CREATE TABLE "DeviceSessionEpoch" (
    "id" SERIAL NOT NULL,
    "deviceId" INTEGER NOT NULL,
    "epoch" BIGINT NOT NULL,
    "saltHash" TEXT NOT NULL,
    "acceptedAtVersion" INTEGER NOT NULL,
    "supersededAtVersion" INTEGER,
    "maxCtr" BIGINT NOT NULL DEFAULT -1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceSessionEpoch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceEnvelope" (
    "id" SERIAL NOT NULL,
    "deviceId" INTEGER NOT NULL,
    "epoch" BIGINT NOT NULL,
    "ctr" BIGINT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "classification" TEXT NOT NULL,
    "processedAtVersion" INTEGER NOT NULL,
    "connectionId" TEXT NOT NULL,
    "connectionAuthVersion" INTEGER NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceEnvelope_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeviceKey_deviceId_keyId_key" ON "DeviceKey"("deviceId", "keyId");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceSessionEpoch_deviceId_epoch_key" ON "DeviceSessionEpoch"("deviceId", "epoch");

-- CreateIndex
CREATE INDEX "DeviceEnvelope_deviceId_classification_idx" ON "DeviceEnvelope"("deviceId", "classification");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceEnvelope_deviceId_epoch_ctr_key" ON "DeviceEnvelope"("deviceId", "epoch", "ctr");

-- AddForeignKey
ALTER TABLE "DeviceKey" ADD CONSTRAINT "DeviceKey_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceSession" ADD CONSTRAINT "DeviceSession_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceSessionEpoch" ADD CONSTRAINT "DeviceSessionEpoch_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceEnvelope" ADD CONSTRAINT "DeviceEnvelope_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

