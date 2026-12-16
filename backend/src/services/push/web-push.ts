// Notificações Web Push (iPhone com a app no ecrã principal, Chrome, Firefox, Edge), sem dependências:
// cifra do conteúdo "aes128gcm" (RFC 8291 + RFC 8188) e identificação do servidor por VAPID (RFC 8292),
// só com o módulo crypto do Node.
//
// Configuração (no servidor, fora do código): WEBPUSH_VAPID_FILE = ficheiro JSON {"publicKey","privateKey"}
// em base64url (chave pública não comprimida de 65 bytes e escalar privado de 32 bytes). Sem ele, o Web Push
// fica desligado e os avisos seguem por email e para a app Android (nunca falha).

import { createECDH, createHmac, createCipheriv, createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PushMessage, PushSender } from "./push.service";

const RECORD_SIZE = 4096;
const SEND_TIMEOUT_MS = 5_000;
const VAPID_SUBJECT = "https://sentrixguard.pt";

export const b64url = {
  encode: (b: Buffer) => b.toString("base64url"),
  decode: (s: string) => Buffer.from(s, "base64url"),
};

export interface WebSubscription { endpoint: string; keys: { p256dh: string; auth: string } }

export class WebSubscriptionError extends Error {
  constructor(message: string) { super(message); this.name = "WebSubscriptionError"; }
}

/**
 * Só os serviços de push dos browsers: o servidor faz um pedido para este endereço, por isso um endereço
 * qualquer (rede interna, outro site) é recusado.
 */
export function isAllowedPushEndpoint(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" || u.port !== "" || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return h === "fcm.googleapis.com" || h === "web.push.apple.com" || h.endsWith(".push.apple.com")
    || h.endsWith(".push.services.mozilla.com") || h.endsWith(".notify.windows.com");
}

/** Valida a subscrição enviada pelo browser e devolve-a normalizada (só os campos usados). */
export function parseWebSubscription(raw: unknown): WebSubscription {
  let v: unknown = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { throw new WebSubscriptionError("Subscrição inválida."); }
  }
  const o = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!o || typeof o.endpoint !== "string" || o.endpoint.length > 1024 || !isAllowedPushEndpoint(o.endpoint)) {
    throw new WebSubscriptionError("Serviço de notificações não suportado.");
  }
  const p256dh = o.keys?.p256dh, auth = o.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string") throw new WebSubscriptionError("Subscrição inválida.");
  const pk = b64url.decode(p256dh), au = b64url.decode(auth);
  if (pk.length !== 65 || pk[0] !== 0x04 || au.length !== 16) throw new WebSubscriptionError("Subscrição inválida.");
  return { endpoint: o.endpoint, keys: { p256dh: b64url.encode(pk), auth: b64url.encode(au) } };
}

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

/**
 * Cifra o conteúdo para um browser (RFC 8291). `test` só serve para os testes reproduzirem o exemplo do RFC.
 * Devolve o corpo do pedido: cabeçalho (sal, tamanho do registo, chave pública do servidor) + registo cifrado.
 */
export function encryptWebPush(
  payload: Buffer,
  uaPublicB64: string,
  authB64: string,
  test?: { asPrivate: Buffer; salt: Buffer },
): Buffer {
  const uaPublic = b64url.decode(uaPublicB64);
  const authSecret = b64url.decode(authB64);
  const ecdh = createECDH("prime256v1");
  if (test) ecdh.setPrivateKey(test.asPrivate); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = test?.salt ?? randomBytes(16);

  const prkKey = hmac(authSecret, shared);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hmac(prkKey, keyInfo);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export interface VapidKeys { publicKey: string; privateKey: string }

function vapidPrivateKey(keys: VapidKeys): KeyObject {
  const pub = b64url.decode(keys.publicKey);
  if (pub.length !== 65 || pub[0] !== 0x04) throw new Error("chave pública VAPID inválida");
  return createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64url.encode(pub.subarray(1, 33)), y: b64url.encode(pub.subarray(33)) },
    format: "jwk",
  });
}

/** Cabeçalho Authorization VAPID (RFC 8292): JWT ES256 para a origem do serviço de push, válido 12 horas. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, nowSec = Math.floor(Date.now() / 1000), key = vapidPrivateKey(keys)): string {
  const header = b64url.encode(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url.encode(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: VAPID_SUBJECT })));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64url.encode(signature)}, k=${keys.publicKey}`;
}

/** O que o service worker recebe (só texto). */
export function webPayload(m: PushMessage): Buffer {
  return Buffer.from(JSON.stringify({ title: m.title, body: m.body, urgent: m.urgent === true, data: m.data ?? {} }));
}

let config: { keys: VapidKeys; key: KeyObject } | null | undefined;

/** Chaves VAPID deste servidor, ou null se o Web Push não estiver configurado. */
export function loadVapid(): { keys: VapidKeys; key: KeyObject } | null {
  if (config !== undefined) return config;
  const file = process.env.WEBPUSH_VAPID_FILE;
  if (!file) { config = null; return null; }
  try {
    const keys = JSON.parse(readFileSync(file, "utf8")) as VapidKeys;
    config = { keys, key: vapidPrivateKey(keys) };
  } catch (err) {
    console.error("[SentriX Web Push] Chaves VAPID inválidas; Web Push desligado:", err instanceof Error ? err.message : String(err));
    config = null;
  }
  return config;
}

/** Remetente real para subscrições web (o token é a subscrição em JSON), ou null sem configuração. */
export function webPushSender(): PushSender | null {
  const vapid = loadVapid();
  if (!vapid) return null;
  return async (token, message) => {
    let sub: WebSubscription;
    try { sub = parseWebSubscription(token); } catch { return "INVALID_TOKEN"; }
    try {
      const res = await fetch(sub.endpoint, {
        method: "POST",
        headers: {
          Authorization: vapidAuthorization(sub.endpoint, vapid.keys, undefined, vapid.key),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: message.urgent ? "300" : "3600",
          Urgency: message.urgent ? "high" : "normal",
        },
        body: new Uint8Array(encryptWebPush(webPayload(message), sub.keys.p256dh, sub.keys.auth)),
        redirect: "error",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (res.status >= 200 && res.status < 300) return "SENT";
      if (res.status === 404 || res.status === 410) return "INVALID_TOKEN";
      console.error(`[SentriX Web Push] O serviço respondeu ${res.status}`);
      return "FAILED";
    } catch (err) {
      console.error("[SentriX Web Push] Envio falhou:", err instanceof Error ? err.message : String(err));
      return "FAILED";
    }
  };
}
