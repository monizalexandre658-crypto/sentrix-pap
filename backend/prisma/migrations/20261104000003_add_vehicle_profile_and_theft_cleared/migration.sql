-- Campos opcionais do veículo e fim formal de uma declaração de roubo.
ALTER TABLE "Vehicle"
  ADD COLUMN "nickname" TEXT,
  ADD COLUMN "year" INTEGER;

ALTER TYPE "VehicleEventType" ADD VALUE 'THEFT_CLEARED';
