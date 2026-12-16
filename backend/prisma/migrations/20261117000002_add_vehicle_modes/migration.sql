-- Motor de modos (etapa 3): modo de vigilância por veículo e evento MODE_CHANGED.
-- Cria um tipo e uma tabela novos e acrescenta um valor ao tipo de evento; não altera dados existentes.
-- Sem linha em VehicleModeState, o veículo está em PROTECTED (o comportamento de hoje).

-- CreateEnum
CREATE TYPE "VehicleMode" AS ENUM ('PROTECTED', 'WORKSHOP', 'LONG_ABSENCE');

-- AlterEnum
ALTER TYPE "VehicleEventType" ADD VALUE 'MODE_CHANGED';

-- CreateTable
CREATE TABLE "VehicleModeState" (
    "vehicleId" INTEGER NOT NULL,
    "mode" "VehicleMode" NOT NULL DEFAULT 'PROTECTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "zoneLat" DOUBLE PRECISION,
    "zoneLon" DOUBLE PRECISION,
    "zoneRadiusM" INTEGER,
    "zoneOutside" BOOLEAN NOT NULL DEFAULT false,
    "deviceAppliedVersion" INTEGER,
    "deviceAppliedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VehicleModeState_pkey" PRIMARY KEY ("vehicleId")
);

-- CreateIndex
CREATE INDEX "VehicleModeState_expiresAt_idx" ON "VehicleModeState"("expiresAt");

-- AddForeignKey
ALTER TABLE "VehicleModeState" ADD CONSTRAINT "VehicleModeState_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
