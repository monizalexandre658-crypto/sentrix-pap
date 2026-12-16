/**
 * BrevoAdapter — ProviderAdapter implementation for Brevo transactional email.
 *
 * Brevo webhook format (source: https://developers.brevo.com/docs/transactional-webhooks):
 * {
 *   "event":      "delivered" | "hard_bounce" | "soft_bounce" | "spam" | "blocked" | "deferred" | ...
 *   "email":      "recipient@domain.com",
 *   "message-id": "201798300811.5787683@relay.domain.com",
 *   "ts_event":   1604933654,    // unix seconds UTC
 *   "id":         12345,         // webhook configuration ID — NOT a per-event unique ID
 *   "tags":       ["transac_messages"]  // optional
 * }
 *
 * Authentication: Brevo does NOT sign webhook payloads with HMAC.
 * Authentication is done via a secret token in the URL query string:
 *   POST /api/webhooks/delivery?token=<WEBHOOK_SECRET>
 *
 * The route injects req.query.token as headers["x-brevo-token"] before calling
 * normalize(), so this adapter validates it from headers. This keeps the
 * ProviderAdapter interface unchanged and the SentrixHmacAdapter unaffected.
 *
 * SECURITY NOTE: The token appears in the URL query string, which may be logged
 * by reverse proxies, CDNs and monitoring tools. Mitigations:
 *   - Configure your proxy/load balancer to redact query strings in access logs.
 *   - Restrict the /api/webhooks/* prefix to Brevo's published IP ranges at the
 *     network/firewall level (additional layer — do not rely on IPs alone).
 *   - Rotate WEBHOOK_SECRET if a log exposure is suspected.
 *   - Never log req.url or req.originalUrl for this route.
 *
 * Idempotency: Brevo does not send a per-event unique ID. The adapter derives a
 * deterministic eventId as SHA-256(message-id + ":" + event + ":" + ts_event).
 * This is NOT a perfect deduplication key — two events of the same type for the
 * same message at the same second (e.g. two retries of "delivered" within 1s)
 * produce the same hash. In practice this is extremely unlikely for delivery events.
 * The downstream state machine is also idempotent, so duplicates cause no harm.
 *
 * Hypothesis (unvalidated): Nodemailer info.messageId (angle-brackets stripped)
 * matches Brevo's webhook `message-id` field. This must be confirmed with a real
 * send once SMTP credentials and domain are available.
 *
 * Event mapping:
 *   delivered    → "delivered"  → DELIVERY_CONFIRMED
 *   hard_bounce  → "bounce"     → BOUNCED  (hard and soft both map to BOUNCED;
 *   soft_bounce  → "bounce"     →           distinction lost — see limitation below)
 *   spam         → "complaint"  → COMPLAINT
 *   blocked      → "blocked"    → DELIVERY_FAILED
 *   deferred     → ignored (null)
 *   request      → ignored (null)
 *   opened       → ignored (null)
 *   click        → ignored (null)
 *   unique_opened → ignored (null)
 *   invalid_email → ignored (null) — Brevo rejects before send; no OutboxEmail to update
 *   error        → ignored (null) — Brevo internal error; not actionable without more context
 *   unsubscribed → ignored (null) — marketing event, not relevant here
 *   (unknown)    → ignored (null)
 *
 * LIMITATION: soft_bounce (temporary, e.g. server down) and hard_bounce (permanent,
 * e.g. invalid email) both map to BOUNCED. The distinction is lost at the internal
 * state level. Future improvement: add a SOFT_BOUNCED state if needed.
 */

import crypto from "crypto";
import type { ProviderAdapter, NormalizedWebhookEvent } from "./provider-adapter.interface";
import type { ProviderEventType } from "../webhook-delivery.service";

/** TypeScript representation of a Brevo transactional webhook payload. */
interface BrevoWebhookPayload {
  event: string;
  email: string;
  "message-id": string;
  ts_event: number;
  id: number;          // webhook config ID — do NOT use for idempotency
  subject?: string;
  tags?: string[];
  reason?: string;
  sending_ip?: string;
}

/**
 * Maps Brevo event names to internal ProviderEventType.
 * null = event is ignored (no state update).
 */
const BREVO_EVENT_MAP: Partial<Record<string, ProviderEventType | null>> = {
  delivered:     "delivered",
  hard_bounce:   "bounce",
  soft_bounce:   "bounce",    // mapped to same as hard_bounce; distinction lost
  spam:          "complaint",
  blocked:       "blocked",
  deferred:      null,
  request:       null,
  opened:        null,
  unique_opened: null,
  click:         null,
  invalid_email: null,
  error:         null,
  unsubscribed:  null,
};

export class BrevoAdapter implements ProviderAdapter {
  normalize(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedWebhookEvent | null {
    // 1. Token authentication (token injected by route as x-brevo-token)
    const secret = process.env.WEBHOOK_SECRET;
    const tokenHeader = headers["x-brevo-token"];
    const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;

    let signatureValid = false;
    if (secret && token) {
      try {
        // timingSafeEqual requires equal-length buffers; pad/hash to avoid
        // length leakage. Use HMAC keyed with a fixed key so comparison is
        // always on equal-length digests regardless of input lengths.
        const hmac = (s: string) =>
          crypto.createHmac("sha256", "brevo-token-compare").update(s).digest();
        signatureValid = crypto.timingSafeEqual(hmac(secret), hmac(token));
      } catch {
        signatureValid = false;
      }
    }

    // 2. Parse JSON — if unparseable, return null (200 "Event ignored")
    //    even if auth failed, to avoid revealing endpoint existence to scanners.
    let payload: BrevoWebhookPayload;
    try {
      payload = JSON.parse(rawBody.toString("utf8")) as BrevoWebhookPayload;
    } catch {
      return null;
    }

    // 3. Validate required fields
    if (
      typeof payload.event !== "string" || payload.event.trim() === "" ||
      typeof payload.email !== "string" || payload.email.trim() === "" ||
      typeof payload["message-id"] !== "string" || payload["message-id"].trim() === "" ||
      typeof payload.ts_event !== "number" || !Number.isFinite(payload.ts_event)
    ) {
      return null;
    }

    // 4. Map event type — unknown/irrelevant events are silently ignored
    if (!(payload.event in BREVO_EVENT_MAP)) {
      return null;
    }
    const mappedEvent = BREVO_EVENT_MAP[payload.event];
    if (mappedEvent === null || mappedEvent === undefined) {
      return null; // explicitly ignored
    }

    // 5. Derive deterministic eventId for idempotency.
    //    NOT a perfect deduplication key — see module docstring.
    //    SHA-256 output fits comfortably in VARCHAR without schema changes.
    const eventId = crypto
      .createHash("sha256")
      .update(`${payload["message-id"]}:${payload.event}:${payload.ts_event}`)
      .digest("hex");

    return {
      providerMessageId: payload["message-id"],
      event: mappedEvent,
      timestamp: payload.ts_event,
      recipient: payload.email,
      eventId,
      signatureValid,
    };
  }
}
