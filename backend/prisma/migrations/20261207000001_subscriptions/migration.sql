-- AlterTable
ALTER TABLE "InstallationBooking" ADD COLUMN     "quotedAnnualCents" INTEGER;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "subscriptionId" INTEGER;

-- AlterTable
ALTER TABLE "PriceTable" ADD COLUMN     "annualCents" INTEGER;

-- CreateTable
CREATE TABLE "Subscription" (
    "id" SERIAL NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "annualCents" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "paidUntil" TIMESTAMP(3) NOT NULL,
    "reminderStage" INTEGER NOT NULL DEFAULT 0,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_vehicleId_key" ON "Subscription"("vehicleId");

-- CreateIndex
CREATE INDEX "Subscription_paidUntil_idx" ON "Subscription"("paidUntil");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

