-- Reversão manual. O PostgreSQL não permite remover um valor de um enum diretamente, por isso o tipo é recriado.
-- Falha de propósito se ainda existirem eventos THEFT_CLEARED: decidir primeiro o que fazer com eles.
ALTER TABLE "Vehicle" DROP COLUMN IF EXISTS "nickname", DROP COLUMN IF EXISTS "year";

ALTER TYPE "VehicleEventType" RENAME TO "VehicleEventType_old";
CREATE TYPE "VehicleEventType" AS ENUM (
  'GNSS_LOST', 'GNSS_RECOVERED', 'MOVEMENT_DETECTED', 'IGNITION_ON', 'IGNITION_OFF',
  'GEOFENCE_EXIT', 'GEOFENCE_ENTRY', 'OWNER_AUTHORIZED', 'OWNER_NOT_AUTHORIZED',
  'TAMPER_DETECTED', 'POWER_LOST', 'POWER_RECOVERED', 'COMMUNICATION_LOST',
  'COMMUNICATION_RECOVERED', 'BACKUP_ACTIVE', 'THEFT_BUTTON', 'TRUST_STATE_CHANGED'
);
ALTER TABLE "VehicleEvent"
  ALTER COLUMN "type" TYPE "VehicleEventType" USING ("type"::text::"VehicleEventType");
DROP TYPE "VehicleEventType_old";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261104000003_add_vehicle_profile_and_theft_cleared';
