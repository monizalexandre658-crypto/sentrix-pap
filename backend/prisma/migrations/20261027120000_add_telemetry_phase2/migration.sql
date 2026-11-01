-- Phase 2: Telemetry Protocol
-- Adds tokenHash, lastContactAt, lastGnssAt to Device
-- Adds deviceId, positionId, deviceTimestamp, hdop, satellites to VehicleLocation
-- Adds unique constraint (deviceId, positionId) and index (vehicleId, deviceTimestamp)

-- Device: telemetry fields
ALTER TABLE "Device" ADD COLUMN     "tokenHash" TEXT;
ALTER TABLE "Device" ADD COLUMN     "lastContactAt" TIMESTAMP(3);
ALTER TABLE "Device" ADD COLUMN     "lastGnssAt" TIMESTAMP(3);

-- Device: unique constraint on tokenHash (allows NULL for unprovisioned devices)
CREATE UNIQUE INDEX "Device_tokenHash_key" ON "Device"("tokenHash");

-- VehicleLocation: device association fields
ALTER TABLE "VehicleLocation" ADD COLUMN     "deviceId" INTEGER;
ALTER TABLE "VehicleLocation" ADD COLUMN     "positionId" TEXT;
ALTER TABLE "VehicleLocation" ADD COLUMN     "deviceTimestamp" TIMESTAMP(3);
ALTER TABLE "VehicleLocation" ADD COLUMN     "hdop" DOUBLE PRECISION;
ALTER TABLE "VehicleLocation" ADD COLUMN     "satellites" INTEGER;

-- VehicleLocation: FK to Device with SET NULL on delete
-- (if Device is deleted, locations are preserved with deviceId=NULL)
ALTER TABLE "VehicleLocation" ADD CONSTRAINT "VehicleLocation_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "Device"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

-- VehicleLocation: unique constraint for deduplication by (deviceId, positionId)
-- PostgreSQL ISO SQL: multiple NULLs are allowed in a UNIQUE constraint
-- This protects only rows where both fields are non-NULL (device telemetry)
-- Legacy rows (deviceId=NULL, positionId=NULL) are unaffected
CREATE UNIQUE INDEX "VehicleLocation_deviceId_positionId_key"
    ON "VehicleLocation"("deviceId", "positionId");

-- VehicleLocation: index for time-range queries on device timestamp
CREATE INDEX "VehicleLocation_vehicleId_deviceTimestamp_idx"
    ON "VehicleLocation"("vehicleId", "deviceTimestamp");
