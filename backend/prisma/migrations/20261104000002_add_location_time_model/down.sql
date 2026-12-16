-- Reversão manual.
ALTER TABLE "VehicleLocation" DROP COLUMN IF EXISTS "receivedAt";
ALTER TABLE "Device" DROP COLUMN IF EXISTS "lastSyncAt";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261104000002_add_location_time_model';
