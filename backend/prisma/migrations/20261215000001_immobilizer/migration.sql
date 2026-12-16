-- Imobilizador real (só o arranque). Só acrescenta: não altera nem apaga dados.

-- AlterEnum
ALTER TYPE "VehicleEventType" ADD VALUE 'IMMOBILIZER_REQUESTED';
ALTER TYPE "VehicleEventType" ADD VALUE 'IMMOBILIZER_LOCKED';
ALTER TYPE "VehicleEventType" ADD VALUE 'IMMOBILIZER_UNLOCKED';

-- AlterTable
ALTER TABLE "VehicleModeState" ADD COLUMN     "immobRequested" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "immobReason" TEXT,
ADD COLUMN     "immobVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "immobAppliedVersion" INTEGER;
