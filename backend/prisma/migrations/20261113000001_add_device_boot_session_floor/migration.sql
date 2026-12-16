-- bbSessionFloor no servidor: maior J dedicado visto de cada dispositivo.

-- CreateTable
CREATE TABLE "DeviceBootSessionFloor" (
    "deviceId" INTEGER NOT NULL,
    "maxDedicated" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceBootSessionFloor_pkey" PRIMARY KEY ("deviceId")
);

-- AddForeignKey
ALTER TABLE "DeviceBootSessionFloor" ADD CONSTRAINT "DeviceBootSessionFloor_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
