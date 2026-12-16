-- CreateEnum
CREATE TYPE "ServiceVisitStatus" AS ENUM ('REQUESTED', 'CONFIRMED', 'DECLINED', 'CANCELLED', 'DONE');

-- CreateTable
CREATE TABLE "ServiceVisit" (
    "id" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "deviceId" INTEGER,
    "status" "ServiceVisitStatus" NOT NULL DEFAULT 'REQUESTED',
    "anomalyCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "slotStart" TIMESTAMP(3) NOT NULL,
    "slotEnd" TIMESTAMP(3) NOT NULL,
    "address" TEXT NOT NULL,
    "postalCode" TEXT NOT NULL,
    "locality" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "notes" TEXT,
    "installerId" INTEGER,
    "decidedById" INTEGER,
    "decidedAt" TIMESTAMP(3),
    "declineReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "resultNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceVisit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ServiceVisit_number_key" ON "ServiceVisit"("number");

-- CreateIndex
CREATE INDEX "ServiceVisit_status_slotStart_idx" ON "ServiceVisit"("status", "slotStart");

-- CreateIndex
CREATE INDEX "ServiceVisit_vehicleId_createdAt_idx" ON "ServiceVisit"("vehicleId", "createdAt");

-- CreateIndex
CREATE INDEX "ServiceVisit_installerId_slotStart_idx" ON "ServiceVisit"("installerId", "slotStart");

-- AddForeignKey
ALTER TABLE "ServiceVisit" ADD CONSTRAINT "ServiceVisit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceVisit" ADD CONSTRAINT "ServiceVisit_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceVisit" ADD CONSTRAINT "ServiceVisit_installerId_fkey" FOREIGN KEY ("installerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

