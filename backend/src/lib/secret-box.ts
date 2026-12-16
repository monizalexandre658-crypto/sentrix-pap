// Cifra de segredos guardados na base de dados (segredos dos telemóveis-chave): AES-256-GCM.
//
// Chave: PHONE_KEY_ENC_KEY (32 bytes em base64), se existir; senão derivada do JWT_SECRET com HKDF-SHA256 e um
// rótulo próprio (nunca é a mesma chave dos tokens). O prefixo diz qual foi usada ("e1" = variável própria,
// "d1" = derivada), para que se possa passar a usar PHONE_KEY_ENC_KEY sem perder os segredos antigos.
// Formato: "<prefixo>:" + base64(iv 12 | etiqueta 16 | texto cifrado).

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export class SecretBoxError extends Error {
  constructor(message: string) { super(message); this.name = "SecretBoxError"; }
}

function envKey(): Buffer | null {
  const raw = process.env.PHONE_KEY_ENC_KEY;
  if (!raw) return null;
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new SecretBoxError("PHONE_KEY_ENC_KEY tem de ter 32 bytes em base64.");
  return k;
}

function derivedKey(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new SecretBoxError("JWT_SECRET não está definida.");
  return Buffer.from(hkdfSync("sha256", secret, "sentrix-secret-box", "phone-key-v1", 32));
}

function keyFor(prefix: string): Buffer {
  if (prefix === "e1") {
    const k = envKey();
    if (!k) throw new SecretBoxError("Segredo cifrado com PHONE_KEY_ENC_KEY, mas a variável não está definida.");
    return k;
  }
  if (prefix === "d1") return derivedKey();
  throw new SecretBoxError("Formato de segredo cifrado desconhecido.");
}

export function sealSecret(plain: Buffer): string {
  const env = envKey();
  const prefix = env ? "e1" : "d1";
  const key = env ?? derivedKey();
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return `${prefix}:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}

/**
 * Estado da configuração (para o arranque do servidor). Lança se PHONE_KEY_ENC_KEY existir mas for inválida,
 * ou se não houver nenhuma chave possível. Nunca devolve nem regista a chave.
 */
export function secretBoxStatus(): { mode: "env" | "derived" } {
  if (envKey()) return { mode: "env" };
  derivedKey();
  return { mode: "derived" };
}

/** O segredo foi cifrado com uma chave diferente da atual (ex.: derivada, e já existe PHONE_KEY_ENC_KEY)? */
export function needsReseal(sealed: string): boolean {
  const i = sealed.indexOf(":");
  const prefix = i < 0 ? "" : sealed.slice(0, i);
  return prefix !== (envKey() ? "e1" : "d1");
}

/** Decifra com a chave antiga e volta a cifrar com a atual. */
export function reseal(sealed: string): string {
  const plain = openSecret(sealed);
  try { return sealSecret(plain); } finally { plain.fill(0); }
}

export function openSecret(sealed: string): Buffer {
  const i = sealed.indexOf(":");
  if (i < 0) throw new SecretBoxError("Formato de segredo cifrado desconhecido.");
  const key = keyFor(sealed.slice(0, i));
  const raw = Buffer.from(sealed.slice(i + 1), "base64");
  if (raw.length < 28) throw new SecretBoxError("Segredo cifrado truncado.");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}
