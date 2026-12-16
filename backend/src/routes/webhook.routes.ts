import { Router, Request, Response } from "express";
import { WebhookDeliveryService } from "../services/webhook-delivery.service";
import { BrevoAdapter } from "../services/email/brevo.adapter";
import type { ProviderAdapter } from "../services/email/provider-adapter.interface";

const router = Router();
const webhookService = new WebhookDeliveryService();

// Active provider adapter.
// SentrixHmacAdapter is preserved for development/testing (HMAC-signed internal format).
// BrevoAdapter is the production adapter for Brevo transactional webhooks.
// To revert to the HMAC adapter: import SentrixHmacAdapter and replace BrevoAdapter below.
const adapter: ProviderAdapter = new BrevoAdapter();

/**
 * POST /api/webhooks/delivery
 *
 * Receives delivery status events from Brevo.
 *
 * Requirements (Brevo):
 *   - Content-Type: application/json
 *   - URL: POST /api/webhooks/delivery?token=<WEBHOOK_SECRET>
 *   - No request signing — Brevo does not sign webhook payloads with HMAC.
 *   - Body: Brevo transactional webhook JSON payload.
 *
 * The route MUST be registered with express.raw() middleware, BEFORE express.json().
 * See app.ts for the correct middleware ordering.
 *
 * SECURITY: The ?token= query parameter must never appear in application logs.
 * Configure your reverse proxy to redact query strings for this path.
 * Do not call console.log(req.url) or console.log(req.originalUrl) here.
 *
 * To switch to a different provider adapter:
 *   1. Implement ProviderAdapter in src/services/email/<provider>.adapter.ts.
 *   2. Replace BrevoAdapter above with the new adapter.
 *   3. Update the authentication mechanism accordingly.
 *   4. Do NOT store WEBHOOK_SECRET in code.
 */
router.post("/delivery", async (req: Request, res: Response) => {
  const rawBody: Buffer = req.body;
  if (!Buffer.isBuffer(rawBody)) {
    return res.status(400).json({ success: false, message: "Raw body required." });
  }

  // Inject the URL token as a synthetic header so BrevoAdapter can validate it
  // via the standard headers argument without changing the ProviderAdapter interface.
  // NEVER log req.query.token or include it in responses.
  const queryToken = req.query["token"] as string | undefined;
  const augmentedHeaders: Record<string, string | string[] | undefined> = {
    ...req.headers as Record<string, string | string[] | undefined>,
    "x-brevo-token": queryToken,
  };

  // Delegate parsing, field mapping and authentication to the adapter.
  // Returns null for irrelevant event types — respond 200 to prevent Brevo retries.
  const normalized = adapter.normalize(rawBody, augmentedHeaders);
  if (normalized === null) {
    return res.status(200).json({ success: true, message: "Event ignored." });
  }

  if (!normalized.signatureValid) {
    // Do not log the token or the full URL.
    console.warn("[webhook] Authentication failed for Brevo event (providerMessageId=%s)", normalized.providerMessageId);
    return res.status(401).json({ success: false, message: "Unauthorized." });
  }

  // processEvent handles timestamp validation, idempotency and state transitions.
  // skipSignatureValidation=true: auth already done by BrevoAdapter (token-based).
  const result = await webhookService.processEvent(rawBody, undefined, normalized, true);

  if (!result.ok) {
    console.error("[webhook] Rejected event: %s (providerMessageId=%s)", result.reason, normalized.providerMessageId);
    return res.status(result.status).json({ success: false, message: result.reason });
  }

  return res.status(200).json({ success: true });
});

export default router;
