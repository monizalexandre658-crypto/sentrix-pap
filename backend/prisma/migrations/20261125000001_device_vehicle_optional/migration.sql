-- O dispositivo existe antes de ser associado a um veículo (série + código de associação),
-- por isso "vehicleId" tem de aceitar NULL, como já está em schema.prisma.

-- DropForeignKey
ALTER TABLE "Device" DROP CONSTRAINT "Device_vehicleId_fkey";

-- AlterTable
ALTER TABLE "Device" ALTER COLUMN "vehicleId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "OutboxEmail" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;
