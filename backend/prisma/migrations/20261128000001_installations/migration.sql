-- F6: instalações (montagem de um dispositivo num carro pelo instalador). Só cria uma tabela e um tipo novos.
-- CreateEnum
CREATE TYPE "InstallationStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateTable
CREATE TABLE "Installation" (
    "id" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "deviceId" INTEGER NOT NULL,
    "vehicleId" INTEGER,
    "plate" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "mountLocation" TEXT NOT NULL,
    "notes" TEXT,
    "installerId" INTEGER,
    "installerName" TEXT NOT NULL,
    "status" "InstallationStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "checklist" JSONB,
    "testAt" TIMESTAMP(3),
    "testPassed" BOOLEAN,
    "testResult" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Installation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Installation_number_key" ON "Installation"("number");

-- CreateIndex
CREATE INDEX "Installation_deviceId_idx" ON "Installation"("deviceId");

-- CreateIndex
CREATE INDEX "Installation_installerId_startedAt_idx" ON "Installation"("installerId", "startedAt");

-- CreateIndex
CREATE INDEX "Installation_status_startedAt_idx" ON "Installation"("status", "startedAt");

-- AddForeignKey
ALTER TABLE "Installation" ADD CONSTRAINT "Installation_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Installation" ADD CONSTRAINT "Installation_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Installation" ADD CONSTRAINT "Installation_installerId_fkey" FOREIGN KEY ("installerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

