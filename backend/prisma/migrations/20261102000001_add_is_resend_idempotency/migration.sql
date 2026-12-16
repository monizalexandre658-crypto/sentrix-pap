-- Migration: add_is_resend_idempotency
-- Date: 2026-11-02
-- Description:
--   Adds isResend flag to EmailVerification to distinguish the initial registration
--   send from user-requested resends, enabling an exact 6-resend policy.
--   Adds idempotencyKey (optional) so a repeated resend request within the same
--   client retry window does not consume an additional quota slot or create a
--   duplicate code.

ALTER TABLE "EmailVerification"
  ADD COLUMN "isResend" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "idempotencyKey" TEXT;

-- Index to look up active entries by idempotency key per user.
CREATE INDEX "EmailVerification_userId_idempotencyKey_idx"
  ON "EmailVerification"("userId", "idempotencyKey")
  WHERE "idempotencyKey" IS NOT NULL;
