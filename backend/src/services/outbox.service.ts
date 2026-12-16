/**
 * OutboxService — Outbox pattern for email delivery.
 *
 * Separates code creation (synchronous, transactional) from SMTP delivery
 * (async, retriable). A server restart or SMTP failure leaves OutboxEmail
 * entries in QUEUED/DELIVERY_UNKNOWN state, which processOutbox() can retry.
 *
 * Semântica efectiva:
 *   - ACCEPTED_BY_PROVIDER means sendMail() resolved — the SMTP server accepted
 *     the message. It does NOT mean the recipient received it in their inbox.
 *   - DELIVERY_CONFIRMED requires a webhook from the provider (section 9).
 *     Until webhooks are configured, this state is never set automatically.
 *   - DELIVERY_UNKNOWN means the outcome is uncertain (timeout after DATA).
 *     The code remains active. processOutbox() will NOT retry uncertain entries
 *     automatically — a human or explicit retry is required.
 *
 * Concurrency: each processOutbox() call acquires a row-level lock
 * (SELECT FOR UPDATE SKIP LOCKED) so multiple server instances cannot
 * double-process the same entry.
 */

import { prisma } from "../lib/prisma";
import { EmailService } from "./email.service";
import { SmtpDeliveryError } from "../errors/smtp-delivery-error";
import { Prisma } from "../generated/prisma/client";
import type { EmailAttachment } from "./email.service";

/** Anexo guardado na fila (JSON): o conteúdo vai em base64. */
export interface OutboxAttachment { filename: string; contentType: string; contentBase64: string }

/** Lê os anexos guardados; ignora entradas mal formadas em vez de bloquear o envio. */
export function parseAttachments(raw: unknown): EmailAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a) => {
    if (!a || typeof a !== "object") return [];
    const { filename, contentType, contentBase64 } = a as Record<string, unknown>;
    if (typeof filename !== "string" || typeof contentType !== "string" || typeof contentBase64 !== "string") return [];
    return [{ filename, contentType, content: Buffer.from(contentBase64, "base64") }];
  });
}

// Progressive backoff delays (ms) for failed attempts.
const BACKOFF_DELAYS_MS = [0, 60_000, 300_000]; // immediate, 1 min, 5 min
const MAX_OUTBOX_ATTEMPTS = 3;
// Entries locked for more than this duration are considered stale (server restart mid-send).
const LOCK_STALE_MS = 5 * 60 * 1000;

export type OutboxResult = {
  processed: number;
  accepted: number;
  failed: number;
  unknown: number;
  skipped: number;
};

export class OutboxService {
  private emailService: EmailService;

  constructor(emailService?: EmailService) {
    this.emailService = emailService ?? new EmailService();
  }

  /**
   * Creates an OutboxEmail entry atomically with the verification code.
   * Must be called inside the same transaction as EmailVerification creation,
   * or immediately after — before any SMTP call is made.
   * Never opens a PG transaction across a network call.
   */
  async enqueue(
    userId: number,
    verificationId: number | null,
    toAddress: string,
    subject: string,
    htmlBody: string,
    // Anexos (PDF dos relatórios), guardados com a mensagem: um novo envio manda exatamente os mesmos.
    attachments?: OutboxAttachment[],
  ): Promise<number> {
    const entry = await prisma.outboxEmail.create({
      data: {
        userId,
        verificationId,
        toAddress,
        subject,
        htmlBody,
        ...(attachments && attachments.length > 0 ? { attachments: attachments as unknown as Prisma.InputJsonValue } : {}),
        status: "QUEUED",
        nextAttemptAt: new Date(),
      },
    });
    return entry.id;
  }

  /**
   * Processes QUEUED entries that are ready (nextAttemptAt <= now).
   * Skips entries locked by another instance (SKIP LOCKED semantics via status=SENDING).
   * Returns a summary of the processing run.
   *
   * Note: this method is designed to be called by a periodic job or on startup.
   * It must NOT be awaited inside an HTTP request handler.
   */
  async processOutbox(limit = 10): Promise<OutboxResult> {
    const result: OutboxResult = { processed: 0, accepted: 0, failed: 0, unknown: 0, skipped: 0 };

    const now = new Date();
    const staleThreshold = new Date(Date.now() - LOCK_STALE_MS);

    // Release stale SENDING locks (server restarted mid-send → treat as DELIVERY_UNKNOWN).
    await prisma.outboxEmail.updateMany({
      where: {
        status: "SENDING",
        lockedUntil: { lt: staleThreshold },
      },
      data: {
        status: "DELIVERY_UNKNOWN",
        errorCode: "STALE_LOCK",
        errorMessage: "Entry was in SENDING state longer than allowed — treated as uncertain.",
        updatedAt: now,
      },
    });

    // Pick up to `limit` QUEUED entries ready to send.
    const entries = await prisma.outboxEmail.findMany({
      where: {
        status: "QUEUED",
        nextAttemptAt: { lte: now },
        attempts: { lt: MAX_OUTBOX_ATTEMPTS },
      },
      orderBy: { createdAt: "asc" },
      take: limit,
    });

    for (const entry of entries) {
      // Acquire lock: mark as SENDING atomically (skip if another worker grabbed it).
      const locked = await prisma.outboxEmail.updateMany({
        where: { id: entry.id, status: "QUEUED" },
        data: {
          status: "SENDING",
          lockedUntil: new Date(Date.now() + LOCK_STALE_MS),
          updatedAt: now,
        },
      });
      if (locked.count === 0) {
        result.skipped++;
        continue;
      }

      result.processed++;
      const attemptNum = entry.attempts + 1;

      try {
        // Send via EmailService. The htmlBody was stored at enqueue time.
        const { messageId } = await this.emailService.sendRawHtml(
          entry.toAddress, entry.subject, entry.htmlBody, parseAttachments(entry.attachments),
        );

        await prisma.outboxEmail.update({
          where: { id: entry.id },
          data: {
            status: "ACCEPTED_BY_PROVIDER",
            // Store the provider message ID so webhook lookups can find this entry.
            // Brevo webhook field: `message-id` — matches messageId after stripping `<>`.
            // Hypothesis: not yet validated with a real Brevo send.
            providerMessageId: messageId || null,
            attempts: attemptNum,
            lastAttemptAt: now,
            lockedUntil: null,
            updatedAt: now,
          },
        });
        result.accepted++;
      } catch (raw) {
        const smtpErr = raw instanceof SmtpDeliveryError
          ? raw
          : new SmtpDeliveryError("Erro desconhecido.", true, undefined);

        const nextStatus = smtpErr.uncertain ? "DELIVERY_UNKNOWN" : (
          attemptNum >= MAX_OUTBOX_ATTEMPTS ? "DELIVERY_FAILED" : "QUEUED"
        );

        const nextAttemptAt = nextStatus === "QUEUED"
          ? new Date(Date.now() + (BACKOFF_DELAYS_MS[attemptNum] ?? 300_000))
          : null;

        await prisma.outboxEmail.update({
          where: { id: entry.id },
          data: {
            status: nextStatus,
            attempts: attemptNum,
            lastAttemptAt: now,
            nextAttemptAt,
            lockedUntil: null,
            errorCode: smtpErr.originalCode ?? null,
            errorMessage: smtpErr.message,
            updatedAt: now,
          },
        });

        if (smtpErr.uncertain) {
          result.unknown++;
        } else {
          result.failed++;
        }
      }
    }

    return result;
  }

  /**
   * Cleans up terminal OutboxEmail entries older than retentionDays.
   * Only removes ACCEPTED_BY_PROVIDER, DELIVERY_CONFIRMED, DELIVERY_FAILED,
   * BOUNCED, and COMPLAINT entries — never QUEUED, SENDING, or DELIVERY_UNKNOWN.
   * Safe to run concurrently (idempotent).
   */
  async cleanupOldEntries(retentionDays = 30): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const result = await prisma.outboxEmail.deleteMany({
      where: {
        status: { in: ["ACCEPTED_BY_PROVIDER", "DELIVERY_CONFIRMED", "DELIVERY_FAILED", "BOUNCED", "COMPLAINT"] },
        updatedAt: { lt: cutoff },
      },
    });
    return result.count;
  }
}
