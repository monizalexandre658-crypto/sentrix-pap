-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledByName" TEXT,
ADD COLUMN     "deletedAt" TIMESTAMP(3);

