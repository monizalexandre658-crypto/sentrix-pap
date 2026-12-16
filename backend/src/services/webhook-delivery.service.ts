/**
 * WebhookDeliveryService — Interface for provider delivery webhooks.
 *
 * This module defines the contract for receiving delivery status events from
 * an SMTP/email provider. The actual signature validation is provider-specific
 * and must be implemented when the provider is chosen.
 *
 * Supported events (mapped to EmailDeliveryStatus):
 *   delivered    → DELIVERY_CONFIRMED
 *   bounce       → BOUNCED
 *   complaint    → COMPLAINT
 *   blocked      → DELIVERY_FAILED
 *
 * Security requirements (must be fulfilled before going live):
 *   1. Validate the request signature using the provider's shared secret
 *      (stored in WEBHOOK_SECRET env var — never in code).
 *   2. Verify the event timestamp is within an acceptable window (±5 min)
 *      to prevent replay attacks.
 *   3. Reject events whose providerMessageId is not in OutboxEmail.
 *   4. Events are idempotent: processing the same event twice is safe.
 *   5. A webhook must never update any OutboxEmail entry that belongs to a
 *      different user than the one in the event payload.
 *
 * PENDING: provider not yet chosen — signature validation is a stub.
 * DELIVERY_CONFIRMED is not set by any automated path until webhooks are live.
 */

import crypto from "crypto";
import { prisma } from "../lib/prisma";

export type ProviderEventType =
  | "delivered"
  | "bounce"
  | "complaint"
  | "blocked"
  | "deferred";

export interface ProviderWebhookEvent {
  providerMessageId: string;
  event: ProviderEventType;
  timestamp: number; // unix seconds
  recipient: string;
  eventId?: string; // provider-assigned unique id for this event (idempotency key)
}

export type WebhookResult =
  | { ok: true }
  | { ok: false; reason: string; status: number };

const ALLOWED_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Validates the HMAC-SHA256 signature of an incoming webhook request.
 * The implementation is provider-specific — this stub must be replaced.
 *
 * Returns true if the signature is valid, false otherwise.
 * Never throws — a signature error is returned as { ok: false }.
 */
function validateSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
): boolean {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) {
    // Webhook secret not configured — reject all events until configured.
    return false;
  }
  if (!signatureHeader) return false;

  // Example for providers that use HMAC-SHA256 with a "sha256=" prefix:
  const expected = "sha256=" + crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");

  // Constant-time comparison to prevent timing attacks.
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader));
  } catch {
    return false;
  }
}

export class WebhookDeliveryService {
  /**
   * Processes a single delivery event from the provider.
   * Idempotent: safe to call multiple times for the same event.
   *
   * @param skipSignatureValidation  When true, skips the internal HMAC check.
   *   Use this when the adapter (e.g. BrevoAdapter) already authenticated the
   *   request before calling processEvent. Defaults to false so that existing
   *   callers (tests, SentrixHmacAdapter flow) keep their HMAC validation.
   */
  async processEvent(
    rawBody: Buffer,
    signatureHeader: string | undefined,
    event: ProviderWebhookEvent,
    skipSignatureValidation = false,
  ): Promise<WebhookResult> {
    // 1. Signature validation (skipped when adapter already verified auth)
    if (!skipSignatureValidation && !validateSignature(rawBody, signatureHeader)) {
      return { ok: false, reason: "Invalid signature", status: 401 };
    }
    // Defence-in-depth: when HMAC is skipped (Brevo path), the adapter marks
    // signatureValid on NormalizedWebhookEvent. Reject unless it is explicitly true.
    // This blocks undefined, null, false, and missing property — any value that is
    // not the boolean true is treated as unauthenticated.
    if (skipSignatureValidation && (event as { signatureValid?: boolean }).signatureValid !== true) {
      return { ok: false, reason: "Invalid signature", status: 401 };
    }

    // 2. Timestamp validation (replay protection)
    const eventAgeMs = Date.now() - event.timestamp * 1000;
    if (Math.abs(eventAgeMs) > ALLOWED_CLOCK_SKEW_MS) {
      return { ok: false, reason: "Event timestamp out of range", status: 400 };
    }

    // 3. Find the OutboxEmail entry by provider message id
    const entry = await prisma.outboxEmail.findUnique({
      where: { providerMessageId: event.providerMessageId },
    });

    if (!entry) {
      // Unknown message id — not our message, or already cleaned up. Safe to ignore.
      return { ok: true };
    }

    // 4. Map provider event to delivery status
    const statusMap: Record<ProviderEventType, string | null> = {
      delivered: "DELIVERY_CONFIRMED",
      bounce: "BOUNCED",
      complaint: "COMPLAINT",
      blocked: "DELIVERY_FAILED",
      deferred: null, // not a terminal state — ignore
    };
    const newStatus = statusMap[event.event];
    if (!newStatus) return { ok: true };

    // 5. Idempotency by eventId: if we already processed this exact event, skip.
    if (event.eventId && entry.lastWebhookEventId === event.eventId) {
      return { ok: true };
    }

    // 6. Update only if not already in a truly terminal state.
    // DELIVERY_FAILED is intentionally excluded: the outbox gave up retrying, but the
    // provider may still deliver the message, so a later webhook must be accepted.
    // updateMany with the status condition is atomic at the DB level: two concurrent
    // requests for the same entry both issue UPDATE WHERE status NOT IN (terminal),
    // and the second one finds 0 rows because the first already moved the status.
    const terminalStatuses = ["DELIVERY_CONFIRMED", "BOUNCED", "COMPLAINT"];
    await prisma.outboxEmail.updateMany({
      where: {
        id: entry.id,
        status: { notIn: terminalStatuses as never[] },
      },
      data: {
        status: newStatus as never,
        lastWebhookEventId: event.eventId ?? null,
        updatedAt: new Date(),
      },
    });

    return { ok: true };
  }
}
