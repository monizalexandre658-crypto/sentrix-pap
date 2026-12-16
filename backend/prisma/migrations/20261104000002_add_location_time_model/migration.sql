-- Separa a hora de receção pelo servidor da hora de armazenamento e regista a última sincronização.
ALTER TABLE "VehicleLocation" ADD COLUMN "receivedAt" TIMESTAMP(3);
UPDATE "VehicleLocation" SET "receivedAt" = "createdAt";
ALTER TABLE "VehicleLocation"
  ALTER COLUMN "receivedAt" SET NOT NULL,
  ALTER COLUMN "receivedAt" SET DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "Device" ADD COLUMN "lastSyncAt" TIMESTAMP(3);
