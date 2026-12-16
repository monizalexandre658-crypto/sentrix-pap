-- Reversão manual. Elimina o histórico de auditoria e os códigos de associação.
DROP TABLE IF EXISTS "AuditLog";
DROP INDEX IF EXISTS "Device_claimCodeHash_key";
ALTER TABLE "Device"
  DROP COLUMN IF EXISTS "claimCodeHash",
  DROP COLUMN IF EXISTS "claimCodeIssuedAt",
  DROP COLUMN IF EXISTS "claimCodeExpiresAt",
  DROP COLUMN IF EXISTS "claimCodeUsedAt";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261104000001_add_device_claim_and_audit';
