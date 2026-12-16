import { createHash, randomBytes, timingSafeEqual } from "crypto";

// Base32 de Crockford: sem I, L, O nem U, para evitar enganos ao escrever à mão.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 16; // 16 × 5 bits = 80 bits de entropia

export const SERIAL_REGEX = /^[A-Z0-9-]{4,32}$/;

export function generateClaimCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  for (const byte of bytes) code += ALPHABET[byte & 31];
  return code.match(/.{4}/g)!.join("-");
}

export function normalizeClaimCode(raw: string): string | null {
  const normalized = raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");

  if (normalized.length !== CODE_LENGTH) return null;
  for (const char of normalized) {
    if (!ALPHABET.includes(char)) return null;
  }
  return normalized;
}

export function hashClaimCode(normalizedCode: string): string {
  return createHash("sha256").update(normalizedCode).digest("hex");
}

export function claimCodeMatches(normalizedCode: string, storedHash: string): boolean {
  const a = Buffer.from(hashClaimCode(normalizedCode), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function buildClaimPayload(serial: string, code: string): string {
  return `sentrix://claim?v=1&serial=${encodeURIComponent(serial)}&code=${encodeURIComponent(code)}`;
}
