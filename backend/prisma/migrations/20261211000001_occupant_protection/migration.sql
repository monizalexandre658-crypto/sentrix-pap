-- CreateEnum
CREATE TYPE "OccupantAlertStep" AS ENUM ('OWNER', 'GUARDIANS', 'EMERGENCY');

-- CreateEnum
CREATE TYPE "OccupantAlertOutcome" AS ENUM ('RESCUED', 'FALSE_ALARM', 'OWNER_RETURNED', 'SENSOR_CLEARED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "VehicleEventType" ADD VALUE 'OCCUPANT_LEFT_BEHIND';
ALTER TYPE "VehicleEventType" ADD VALUE 'OCCUPANT_CLEARED';

-- AlterTable
ALTER TABLE "Vehicle" ADD COLUMN     "occupantProtection" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "occupantProtectionChangedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "OccupantAlert" (
    "id" SERIAL NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "deviceId" INTEGER,
    "eventDbId" INTEGER,
    "detectedAt" TIMESTAMP(3) NOT NULL,
    "step" "OccupantAlertStep" NOT NULL DEFAULT 'OWNER',
    "cabinTempC" DOUBLE PRECISION,
    "maxCabinTempC" DOUBLE PRECISION,
    "lastReadingAt" TIMESTAMP(3),
    "late" BOOLEAN NOT NULL DEFAULT false,
    "ownerNotifiedAt" TIMESTAMP(3),
    "guardiansNotifiedAt" TIMESTAMP(3),
    "emergencyNotifiedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "outcome" "OccupantAlertOutcome",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OccupantAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushToken" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'android',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OccupantAlert_resolvedAt_step_idx" ON "OccupantAlert"("resolvedAt", "step");

-- CreateIndex
CREATE INDEX "OccupantAlert_vehicleId_createdAt_idx" ON "OccupantAlert"("vehicleId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PushToken_token_key" ON "PushToken"("token");

-- CreateIndex
CREATE INDEX "PushToken_userId_idx" ON "PushToken"("userId");

-- AddForeignKey
ALTER TABLE "OccupantAlert" ADD CONSTRAINT "OccupantAlert_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OccupantAlert" ADD CONSTRAINT "OccupantAlert_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushToken" ADD CONSTRAINT "PushToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

