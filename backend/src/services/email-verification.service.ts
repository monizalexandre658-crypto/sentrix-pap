import crypto from "crypto";
import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";
import { ValidationError } from "../errors/validation-error";
import { TransientError } from "../errors/transient-error";

const CODE_EXPIRY_MINUTES = 10;
const MAX_ATTEMPTS = 5;
// Exact policy: 6 RESENDS (isResend=true) per user per rolling hour window.
// The initial registration send (isResend=false) does NOT count against this limit.
const MAX_RESENDS_PER_HOUR = 6;
const RESEND_WINDOW_MS = 60 * 60 * 1000;
// Idempotency window: a repeated resend request with the same key within 10 min
// returns the existing code entry instead of creating a new one.
const IDEMPOTENCY_WINDOW_MS = 10 * 60 * 1000;
const MAX_SERIALIZATION_RETRIES = 3;

function generateSixDigitCode(): string {
  const max = Math.floor(0xffffff / 1_000_000) * 1_000_000;
  let n: number;
  do { n = crypto.randomBytes(3).readUIntBE(0, 3); } while (n >= max);
  return String(n % 1_000_000).padStart(6, "0");
}

function hashCode(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

export class EmailVerificationService {
  /**
   * Creates a verification code for the initial registration send (isResend=false).
   * Does NOT count against the resend quota.
   */
  async createCode(userId: number): Promise<{ code: string; codeId: number }> {
    return this._createCodeInternal(userId, false, undefined);
  }

  /**
   * Creates a verification code for a resend (isResend=true).
   * Counts against the 6-resend quota.
   * If idempotencyKey is supplied and a matching active entry exists within the
   * idempotency window, returns the existing entry without consuming a new slot.
   */
  async createResendCode(
    userId: number,
    idempotencyKey: string,
  ): Promise<{ code: string; codeId: number; wasIdempotent: boolean }> {
    for (let attempt = 0; attempt < MAX_SERIALIZATION_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // --- Idempotency check ---
            const idempWindow = new Date(Date.now() - IDEMPOTENCY_WINDOW_MS);
            const existing = await tx.emailVerification.findFirst({
              where: {
                userId,
                idempotencyKey,
                createdAt: { gte: idempWindow },
                usedAt: null,
                expiresAt: { gt: new Date() },
              },
            });
            if (existing) {
              // Same request repeated within window — return the existing slot.
              // The code itself is not stored in plaintext; we cannot return it.
              // The caller must treat this as "already in flight — do not resend".
              return { code: "", codeId: existing.id, wasIdempotent: true };
            }

            // --- Rate-limit check (isResend=true only) ---
            const windowStart = new Date(Date.now() - RESEND_WINDOW_MS);
            const resendCount = await tx.emailVerification.count({
              where: { userId, isResend: true, createdAt: { gte: windowStart } },
            });
            if (resendCount >= MAX_RESENDS_PER_HOUR) {
              throw new ValidationError(
                "Limite de reenvios atingido. Pode reenviar o código no máximo 6 vezes por hora.",
              );
            }

            // --- Cleanup: delete expired records outside the window ---
            await tx.emailVerification.deleteMany({
              where: { userId, createdAt: { lt: windowStart }, usedAt: null },
            });

            // --- Create new resend code ---
            const code = generateSixDigitCode();
            const codeHash = hashCode(code);
            const expiresAt = new Date(Date.now() + CODE_EXPIRY_MINUTES * 60 * 1000);
            const record = await tx.emailVerification.create({
              data: { userId, codeHash, expiresAt, isResend: true, idempotencyKey },
            });
            return { code, codeId: record.id, wasIdempotent: false };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof ValidationError) throw error;
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2034"
        ) {
          if (attempt < MAX_SERIALIZATION_RETRIES - 1) {
            await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
            continue;
          }
          throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
        }
        throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
      }
    }
    throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
  }

  private async _createCodeInternal(
    userId: number,
    isResend: boolean,
    idempotencyKey: string | undefined,
  ): Promise<{ code: string; codeId: number }> {
    for (let attempt = 0; attempt < MAX_SERIALIZATION_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            const windowStart = new Date(Date.now() - RESEND_WINDOW_MS);
            await tx.emailVerification.deleteMany({
              where: { userId, createdAt: { lt: windowStart }, usedAt: null },
            });
            const code = generateSixDigitCode();
            const codeHash = hashCode(code);
            const expiresAt = new Date(Date.now() + CODE_EXPIRY_MINUTES * 60 * 1000);
            const record = await tx.emailVerification.create({
              data: { userId, codeHash, expiresAt, isResend, idempotencyKey },
            });
            return { code, codeId: record.id };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (error instanceof ValidationError) throw error;
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2034"
        ) {
          if (attempt < MAX_SERIALIZATION_RETRIES - 1) {
            await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
            continue;
          }
          throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
        }
        throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
      }
    }
    throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
  }

  /**
   * Marks all codes for the user created before `beforeCodeId` as used (best-effort).
   * Called after successful SMTP acceptance to invalidate superseded codes.
   */
  async invalidatePreviousCodes(userId: number, beforeCodeId: number): Promise<void> {
    await prisma.emailVerification.updateMany({
      where: { userId, id: { lt: beforeCodeId }, usedAt: null },
      data: { usedAt: new Date() },
    });
  }

  /**
   * Deletes a code whose SMTP delivery definitively failed before acceptance.
   * Frees the rate-limit slot so the user can retry without penalty.
   * Only safe to call for SmtpDeliveryError.uncertain=false.
   */
  async rollbackCode(codeId: number): Promise<void> {
    await prisma.emailVerification.deleteMany({ where: { id: codeId } });
  }

  /**
   * Returns the current resend count for a user within the rolling window.
   * Only counts isResend=true entries.
   */
  async getResendCount(userId: number): Promise<number> {
    const windowStart = new Date(Date.now() - RESEND_WINDOW_MS);
    return prisma.emailVerification.count({
      where: { userId, isResend: true, createdAt: { gte: windowStart } },
    });
  }

  // ATOMIC: verifyCode runs inside a Serializable transaction.
  // The outcome pattern ensures the attempts increment persists even for wrong codes.
  async verifyCode(userId: number, code: string): Promise<void> {
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) {
      throw new ValidationError("Código inválido.");
    }
    const inputHash = hashCode(code);

    type Outcome =
      | { ok: "success" }
      | { ok: "not_found" }
      | { ok: "max_attempts" }
      | { ok: "wrong_code"; remaining: number };

    for (let attempt = 0; attempt < MAX_SERIALIZATION_RETRIES; attempt++) {
      let outcome: Outcome;
      try {
        outcome = await prisma.$transaction(
          async (tx): Promise<Outcome> => {
            const record = await tx.emailVerification.findFirst({
              where: { userId, usedAt: null, expiresAt: { gt: new Date() } },
              orderBy: { createdAt: "desc" },
            });
            if (!record) return { ok: "not_found" };
            if (record.attempts >= MAX_ATTEMPTS) return { ok: "max_attempts" };

            await tx.emailVerification.update({
              where: { id: record.id },
              data: { attempts: { increment: 1 } },
            });

            if (inputHash !== record.codeHash) {
              const remaining = MAX_ATTEMPTS - (record.attempts + 1);
              return { ok: "wrong_code", remaining: Math.max(0, remaining) };
            }

            await tx.emailVerification.update({
              where: { id: record.id },
              data: { usedAt: new Date() },
            });
            await tx.user.update({
              where: { id: userId },
              data: { emailVerified: true },
            });
            return { ok: "success" };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2034"
        ) {
          if (attempt < MAX_SERIALIZATION_RETRIES - 1) {
            await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
            continue;
          }
          throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
        }
        throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
      }

      if (outcome.ok === "not_found")
        throw new ValidationError("Código expirado ou inválido. Solicite um novo código.");
      if (outcome.ok === "max_attempts")
        throw new ValidationError("Número máximo de tentativas excedido. Solicite um novo código.");
      if (outcome.ok === "wrong_code") {
        if (outcome.remaining <= 0)
          throw new ValidationError("Número máximo de tentativas excedido. Solicite um novo código.");
        throw new ValidationError(`Código incorrecto. ${outcome.remaining} tentativa(s) restante(s).`);
      }
      return;
    }
    throw new TransientError("Serviço temporariamente indisponível. Tente novamente.");
  }

  /** Deletes expired verification codes. Safe to run concurrently (idempotent). */
  async cleanupExpiredCodes(): Promise<number> {
    const result = await prisma.emailVerification.deleteMany({
      where: { expiresAt: { lt: new Date() }, usedAt: null },
    });
    return result.count;
  }
}
