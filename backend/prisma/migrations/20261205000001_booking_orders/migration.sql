-- AlterTable
ALTER TABLE "InstallationBooking" ADD COLUMN     "quotedDeviceCents" INTEGER,
ADD COLUMN     "quotedInstallationCents" INTEGER;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "installationId" INTEGER,
ADD COLUMN     "paymentRecordedAt" TIMESTAMP(3),
ADD COLUMN     "paymentRecordedByName" TEXT;

-- CreateTable
CREATE TABLE "PriceTable" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "deviceCents" INTEGER NOT NULL,
    "installationCents" INTEGER NOT NULL,
    "updatedByName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PriceTable_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Order_installationId_key" ON "Order"("installationId");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "Installation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

