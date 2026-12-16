-- I7: apagar um Device deixa de apagar em cascata a evidência de segurança
-- (chaves, sessões, épocas e envelopes). Passa a ser recusado (RESTRICT).

-- DropForeignKey
ALTER TABLE "DeviceKey" DROP CONSTRAINT "DeviceKey_deviceId_fkey";

-- DropForeignKey
ALTER TABLE "DeviceSession" DROP CONSTRAINT "DeviceSession_deviceId_fkey";

-- DropForeignKey
ALTER TABLE "DeviceSessionEpoch" DROP CONSTRAINT "DeviceSessionEpoch_deviceId_fkey";

-- DropForeignKey
ALTER TABLE "DeviceEnvelope" DROP CONSTRAINT "DeviceEnvelope_deviceId_fkey";

-- AddForeignKey
ALTER TABLE "DeviceKey" ADD CONSTRAINT "DeviceKey_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceSession" ADD CONSTRAINT "DeviceSession_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceSessionEpoch" ADD CONSTRAINT "DeviceSessionEpoch_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceEnvelope" ADD CONSTRAINT "DeviceEnvelope_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
