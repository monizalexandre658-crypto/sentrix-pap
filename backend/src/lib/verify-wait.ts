import { createHmac, timingSafeEqual } from "node:crypto";

// Senha do ecrã "confirme o email": quem acabou de criar a conta pode perguntar se o email DESSA conta já foi
// confirmado, sem sessão e sem que mais ninguém possa perguntar por outras contas. Não dá acesso a mais nada.
const TTL_MS = 60 * 60 * 1000;

function sign(userId: number, expiresAt: number): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET não está definida.");
  return createHmac("sha256", secret).update(`verify-wait:${userId}:${expiresAt}`).digest("base64url");
}

export function createVerifyWaitToken(userId: number, now = Date.now()): string {
  const expiresAt = now + TTL_MS;
  return `${userId}.${expiresAt}.${sign(userId, expiresAt)}`;
}

/** Devolve o id da conta, ou null se a senha for inválida ou tiver expirado. */
export function readVerifyWaitToken(token: unknown, now = Date.now()): number | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const match = /^(\d{1,10})\.(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const userId = Number(match[1]);
  const expiresAt = Number(match[2]);
  if (expiresAt <= now) return null;
  const given = Buffer.from(match[3]!);
  const expected = Buffer.from(sign(userId, expiresAt));
  return given.length === expected.length && timingSafeEqual(given, expected) ? userId : null;
}
