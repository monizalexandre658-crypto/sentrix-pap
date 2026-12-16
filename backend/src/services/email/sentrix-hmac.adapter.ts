/**
 * SentrixHmacAdapter — reference implementation of ProviderAdapter.
 *
 * Uses SentriX's own webhook format: the provider sends a JSON body whose
 * fields match ProviderWebhookEvent exactly, signed with HMAC-SHA256 using
 * the WEBHOOK_SECRET env var.
 *
 * Signature header: X-Webhook-Signature: sha256=<hex>
 *
 * This adapter is used in development and integration tests.
 * For a production SMTP provider, implement a provider-specific adapter
 * that maps the provider's event format to NormalizedWebhookEvent.
 *
 * TODO: replace or supplement with a provider-specific adapter once
 *       the production SMTP provider is chosen.
 *
 * Provider integration guides (do not invent formats — use official docs):
 *   - Resend:   https://resend.com/docs/dashboard/webhooks/introduction
 *   - Mailgun:  https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/
 *   - SendGrid: https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/event
 *   - SES:      https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-notifications.html
 */

import crypto from "crypto";
import type { ProviderAdapter, NormalizedWebhookEvent } from "./provider-adapter.interface";
import type { ProviderEventType } from "../webhook-delivery.service";

const ALLOWED_CLOCK_SKEW_MS = 5 * 60 * 1000;

export class SentrixHmacAdapter implements ProviderAdapter {
  normalize(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedWebhookEvent | null {
    // 1. Parse JSON
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }

    // 2. Validate required fields
    const { providerMessageId, event, timestamp, recipient, eventId } = parsed;
    if (
      typeof providerMessageId !== "string" ||
      typeof event !== "string" ||
      typeof timestamp !== "number" ||
      typeof recipient !== "string"
    ) {
      return null;
    }

    // 3. Map event type — unknown types are ignored
    const validEvents: ProviderEventType[] = ["delivered", "bounce", "complaint", "blocked", "deferred"];
    if (!validEvents.includes(event as ProviderEventType)) {
      return null;
    }

    // 4. Validate HMAC-SHA256 signature
    const secret = process.env.WEBHOOK_SECRET;
    const signatureHeader = headers["x-webhook-signature"];
    const sig = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;

    let signatureValid = false;
    if (secret && sig) {
      const expected = "sha256=" + crypto
        .createHmac("sha256", secret)
        .update(rawBody)
        .digest("hex");
      try {
        signatureValid = crypto.timingSafeEqual(
          Buffer.from(expected),
          Buffer.from(sig),
        );
      } catch {
        signatureValid = false;
      }
    }

    // 5. Timestamp validation (defence-in-depth — also checked in processEvent)
    const eventAgeMs = Math.abs(Date.now() - (timestamp as number) * 1000);
    if (eventAgeMs > ALLOWED_CLOCK_SKEW_MS) {
      // Return with signatureValid: false so the route returns 401/400 — but
      // we include all fields so the caller can distinguish timestamp from sig errors.
      // The route checks signatureValid and returns 401; processEvent checks timestamp
      // and returns 400. Either way the event is rejected.
      return {
        providerMessageId: providerMessageId as string,
        event: event as ProviderEventType,
        timestamp: timestamp as number,
        recipient: recipient as string,
        eventId: typeof eventId === "string" ? eventId : undefined,
        signatureValid: false,
      };
    }

    return {
      providerMessageId: providerMessageId as string,
      event: event as ProviderEventType,
      timestamp: timestamp as number,
      recipient: recipient as string,
      eventId: typeof eventId === "string" ? eventId : undefined,
      signatureValid,
    };
  }
}
