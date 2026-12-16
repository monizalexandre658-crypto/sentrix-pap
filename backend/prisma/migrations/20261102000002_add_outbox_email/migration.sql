-- Migration: add_outbox_email
-- Date: 2026-11-02
-- Description:
--   Implements the Outbox pattern for email delivery.
--   Separates code creation (immediate, transactional) from SMTP delivery
--   (async, retriable). Enables recovery of interrupted operations and
--   auditable delivery state without exposing sensitive content.
--
--   Delivery states:
--     QUEUED              – created, not yet attempted
--     SENDING             – attempt in progress (lock guard)
--     ACCEPTED_BY_PROVIDER – sendMail() resolved (not delivery confirmed)
--     DELIVERY_CONFIRMED  – webhook from provider confirmed inbox delivery
--     DELIVERY_FAILED     – definitive pre-acceptance failure
--     DELIVERY_UNKNOWN    – uncertain: timeout or post-DATA disconnect
--     BOUNCED             – provider webhook: permanent bounce
--     COMPLAINT           – provider webhook: spam complaint

CREATE TYPE "EmailDeliveryStatus" AS ENUM (
  'QUEUED',
  'SENDING',
  'ACCEPTED_BY_PROVIDER',
  'DELIVERY_CONFIRMED',
  'DELIVERY_FAILED',
  'DELIVERY_UNKNOWN',
  'BOUNCED',
  'COMPLAINT'
);

CREATE TABLE "OutboxEmail" (
  "id"                SERIAL        NOT NULL,
  "userId"            INTEGER       NOT NULL,
  "verificationId"    INTEGER,
  "toAddress"         TEXT          NOT NULL,
  "subject"           TEXT          NOT NULL,
  "htmlBody"          TEXT          NOT NULL,
  "status"            "EmailDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
  "attempts"          INTEGER       NOT NULL DEFAULT 0,
  "maxAttempts"       INTEGER       NOT NULL DEFAULT 3,
  "lastAttemptAt"     TIMESTAMP(3),
  "nextAttemptAt"     TIMESTAMP(3),
  "providerMessageId" TEXT,
  "errorCode"         TEXT,
  "errorMessage"      TEXT,
  "lockedUntil"       TIMESTAMP(3),
  "createdAt"         TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OutboxEmail_pkey" PRIMARY KEY ("id")
);

-- Foreign keys
ALTER TABLE "OutboxEmail"
  ADD CONSTRAINT "OutboxEmail_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OutboxEmail"
  ADD CONSTRAINT "OutboxEmail_verificationId_fkey"
  FOREIGN KEY ("verificationId") REFERENCES "EmailVerification"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Index: pick up QUEUED/UNKNOWN entries ready to process
CREATE INDEX "OutboxEmail_status_nextAttemptAt_idx"
  ON "OutboxEmail"("status", "nextAttemptAt")
  WHERE "status" IN ('QUEUED', 'DELIVERY_UNKNOWN');

-- Index: look up all outbox entries for a user
CREATE INDEX "OutboxEmail_userId_idx" ON "OutboxEmail"("userId");

-- Index: correlate by provider message id (webhooks)
CREATE UNIQUE INDEX "OutboxEmail_providerMessageId_key"
  ON "OutboxEmail"("providerMessageId")
  WHERE "providerMessageId" IS NOT NULL;
