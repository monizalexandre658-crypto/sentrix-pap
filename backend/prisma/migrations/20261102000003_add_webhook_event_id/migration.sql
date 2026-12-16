-- Add lastWebhookEventId to OutboxEmail for per-event idempotency.
-- This field stores the eventId of the last successfully processed webhook,
-- preventing the same event from being applied twice.

ALTER TABLE "OutboxEmail" ADD COLUMN "lastWebhookEventId" TEXT;
