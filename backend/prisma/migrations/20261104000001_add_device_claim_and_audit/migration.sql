-- Associação segura de dispositivos: guarda apenas o hash do código secreto.
ALTER TABLE "Device"
  ADD COLUMN "claimCodeHash" TEXT,
  ADD COLUMN "claimCodeIssuedAt" TIMESTAMP(3),
  ADD COLUMN "claimCodeExpiresAt" TIMESTAMP(3),
  ADD COLUMN "claimCodeUsedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Device_claimCodeHash_key" ON "Device"("claimCodeHash");

CREATE TABLE "AuditLog" (
    "id" SERIAL NOT NULL,
    "action" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "userId" INTEGER,
    "vehicleId" INTEGER,
    "deviceId" INTEGER,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");
CREATE INDEX "AuditLog_vehicleId_createdAt_idx" ON "AuditLog"("vehicleId", "createdAt");
