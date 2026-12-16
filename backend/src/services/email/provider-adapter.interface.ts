/**
 * ProviderAdapter — interface between a specific email provider's webhook format
 * and SentriX's internal ProviderWebhookEvent format.
 *
 * Each provider has its own:
 *   - Signature algorithm and header names
 *   - Event type names (e.g. Resend: "email.delivered", Mailgun: "delivered")
 *   - Field names for message ID, recipient, timestamp
 *
 * To integrate a provider:
 *   1. Implement this interface in a new file (e.g. resend.adapter.ts).
 *   2. Set WEBHOOK_PROVIDER=resend (or similar) in the environment.
 *   3. Register the adapter in webhook.routes.ts.
 *   4. Never store the WEBHOOK_SECRET in code — use the env var.
 *
 * Security contract:
 *   - normalize() MUST validate the provider signature before returning data.
 *   - normalize() MUST return null for event types that SentriX does not handle.
 *   - normalize() MUST NOT throw on invalid signatures — return null instead
 *     and let the route return 401.
 *   - The rawBody passed to normalize() is the original, unmodified request body
 *     (required for HMAC computation).
 */

import type { ProviderEventType } from "../webhook-delivery.service";

export interface NormalizedWebhookEvent {
  /** Our internal message ID (value stored in OutboxEmail.providerMessageId). */
  providerMessageId: string;
  /** Mapped to our internal ProviderEventType. */
  event: ProviderEventType;
  /** Unix timestamp (seconds) of the event. */
  timestamp: number;
  /** Recipient email address. */
  recipient: string;
  /** Provider-assigned unique event ID for idempotency (if available). */
  eventId?: string;
  /**
   * true if the provider signature was validated successfully.
   * The route MUST return 401 if this is false.
   */
  signatureValid: boolean;
}

export interface ProviderAdapter {
  /**
   * Validates the provider-specific signature and normalizes the raw payload
   * into NormalizedWebhookEvent.
   *
   * Returns null when:
   *   - The event type is irrelevant (e.g. "open", "click" — not delivery events).
   *   - The payload structure is unrecognisable.
   *
   * Never throws — all errors map to null or signatureValid: false.
   */
  normalize(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedWebhookEvent | null;
}
