// Assinatura dos relatórios de ocorrência (Ed25519, sem dependências: node:crypto).
//
// Semente de 32 bytes: REPORT_SIGNING_SEED (base64), se existir; senão derivada do JWT_SECRET com HKDF e um
// rótulo próprio. A chave pública é publicada (GET /api/public/reports/key) e guardada em cada relatório pelo
// seu identificador (signerKeyId = primeiros 16 hex do SHA-256 da chave pública).

import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign, verify, type KeyObject } from "node:crypto";

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function seed(): Buffer {
  const raw = process.env.REPORT_SIGNING_SEED;
  if (raw) {
    const s = Buffer.from(raw, "base64");
    if (s.length !== 32) throw new Error("REPORT_SIGNING_SEED tem de ter 32 bytes em base64.");
    return s;
  }
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET não está definida.");
  return Buffer.from(hkdfSync("sha256", secret, "sentrix-report-signing", "ed25519-v1", 32));
}

function privateKey(): KeyObject {
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed()]), format: "der", type: "pkcs8" });
}

/** Chave pública em bruto (32 bytes, base64) e o seu identificador. */
export function reportPublicKey(): { publicKey: string; keyId: string } {
  const der = createPublicKey(privateKey()).export({ format: "der", type: "spki" }) as Buffer;
  const raw = der.subarray(der.length - 32);
  return { publicKey: raw.toString("base64"), keyId: createHash("sha256").update(raw).digest("hex").slice(0, 16) };
}

export function signReport(message: string): string {
  return sign(null, Buffer.from(message, "utf8"), privateKey()).toString("base64");
}

export function verifyReportSignature(message: string, signatureB64: string, publicKeyB64: string): boolean {
  const pub = createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(publicKeyB64, "base64")]), format: "der", type: "spki" });
  return verify(null, Buffer.from(message, "utf8"), pub, Buffer.from(signatureB64, "base64"));
}
