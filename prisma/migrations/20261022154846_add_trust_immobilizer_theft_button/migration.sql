-- CreateEnum
CREATE TYPE "ImmobilizerState" AS ENUM ('UNLOCKED', 'LOCK_PENDING', 'LOCKED', 'UNLOCK_PENDING', 'OFFLINE', 'FAULT');

-- AlterEnum
ALTER TYPE "VehicleEventType" ADD VALUE 'THEFT_BUTTON';

-- AlterTable
ALTER TABLE "Vehicle" ADD COLUMN     "immobilizerState" "ImmobilizerState" NOT NULL DEFAULT 'UNLOCKED',
ADD COLUMN     "trustState" "TrustState" NOT NULL DEFAULT 'NORMAL';
