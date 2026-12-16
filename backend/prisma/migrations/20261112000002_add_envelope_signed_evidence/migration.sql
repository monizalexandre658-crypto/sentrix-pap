-- Correção C2 (auditoria V6.5): guardar como evidência os bytes que o dispositivo assinou e a assinatura.
-- Só esta alteração; as diferenças antigas (Device_vehicleId_fkey, OutboxEmail.updatedAt) ficaram de fora.

-- AlterTable
ALTER TABLE "DeviceEnvelope" ADD COLUMN     "signature" BYTEA,
ADD COLUMN     "signedBytes" BYTEA;
