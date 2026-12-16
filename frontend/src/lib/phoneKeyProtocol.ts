// SentriX — protocolo da chave do telemóvel (igual ao firmware: firmware/lib/sxkey/src/sxk_wire.h e sxk_phonekey.h).
//
// O dispositivo publica um desafio (20 bytes): contador (4, BE) | nonce (16).
// A app responde com uma prova (47 bytes): phoneId | tipo ('P'/'A') | flags | latE7 | lonE7 | precisão | velocidade |
// etiqueta HMAC-SHA256 (32) calculada sobre a mensagem SXK2 (54 bytes):
//   "SXK2" | tipo | id do dispositivo (16) | nonce (16) | contador (BE) | flags | latE7 | lonE7 | precisão | velocidade
// Este ficheiro só monta e lê bytes: o HMAC é feito no cofre do Android (os segredos nunca ficam no JavaScript).

export const PHONEKEY_SERVICE_UUID = "7a1c0001-5e3b-4c8a-9d2f-53454e545258";
export const PHONEKEY_CHALLENGE_UUID = "7a1c0002-5e3b-4c8a-9d2f-53454e545258";
export const PHONEKEY_PROOF_UUID = "7a1c0003-5e3b-4c8a-9d2f-53454e545258";

export const DEVICE_ID_LEN = 16;
export const NONCE_LEN = 16;
export const TAG_LEN = 32;
export const SECRET_LEN = 32;
export const CHALLENGE_WIRE_LEN = 20;
export const PROOF_WIRE_LEN = 47;
export const PROOF_MSG_LEN = 54;
/** O dispositivo aceita cada desafio durante 5 s. */
export const CHALLENGE_TTL_MS = 5000;

export type ProofKind = "P" | "A";

export interface Challenge {
  counter: number;
  nonce: Uint8Array;
}

/** Contexto do telemóvel, assinado com a prova (quem retransmite o sinal não o consegue alterar). */
export interface PhoneContext {
  hasLocation: boolean;
  latE7: number;
  lonE7: number;
  accuracyM: number;
  /** Décimas de metro por segundo. */
  speedDms: number;
  moving: boolean;
}

export const NO_CONTEXT: PhoneContext = { hasLocation: false, latE7: 0, lonE7: 0, accuracyM: 0, speedDms: 0, moving: false };

/** Nome anunciado pelo dispositivo: "SentriX-" + 4 últimos caracteres do número de série. */
export function advertisedName(serial: string): string {
  return `SentriX-${serial.length > 4 ? serial.slice(-4) : serial}`;
}

export function decodeChallenge(bytes: Uint8Array): Challenge {
  if (bytes.length !== CHALLENGE_WIRE_LEN) throw new Error(`Desafio com ${bytes.length} bytes (esperados ${CHALLENGE_WIRE_LEN}).`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { counter: view.getUint32(0, false), nonce: bytes.slice(4, 4 + NONCE_LEN) };
}

function clampU16(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(0xffff, Math.round(value));
}

function clampI32(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-0x80000000, Math.min(0x7fffffff, Math.round(value)));
}

/** Converte uma leitura de posição do telemóvel no contexto assinado (sem posição → só a flag de movimento). */
export function contextFromPosition(
  position: { latitude: number; longitude: number; accuracy?: number | null; speed?: number | null } | null,
  moving = false,
): PhoneContext {
  if (!position || !Number.isFinite(position.latitude) || !Number.isFinite(position.longitude)) return { ...NO_CONTEXT, moving };
  const speedDms = clampU16((position.speed ?? 0) * 10);
  return {
    hasLocation: true,
    latE7: clampI32(position.latitude * 1e7),
    lonE7: clampI32(position.longitude * 1e7),
    accuracyM: clampU16(position.accuracy ?? 0),
    speedDms,
    // Com a velocidade do GPS a 1 m/s ou mais, o telemóvel está em movimento mesmo sem os sensores.
    moving: moving || speedDms >= 10,
  };
}

function flagsOf(ctx: PhoneContext): number {
  return (ctx.hasLocation ? 1 : 0) | (ctx.moving ? 2 : 0);
}

/** Mensagem que o cofre assina (54 bytes), exatamente como sxk::buildProofMessage. */
export function buildProofMessage(kind: ProofKind, deviceId: Uint8Array, challenge: Challenge, ctx: PhoneContext): Uint8Array {
  if (deviceId.length !== DEVICE_ID_LEN) throw new Error("Identificador do dispositivo inválido.");
  if (challenge.nonce.length !== NONCE_LEN) throw new Error("Desafio inválido.");
  const out = new Uint8Array(PROOF_MSG_LEN);
  const view = new DataView(out.buffer);
  out.set([0x53, 0x58, 0x4b, 0x32], 0); // "SXK2"
  out[4] = kind.charCodeAt(0);
  out.set(deviceId, 5);
  out.set(challenge.nonce, 5 + DEVICE_ID_LEN);
  let o = 5 + DEVICE_ID_LEN + NONCE_LEN;
  view.setUint32(o, challenge.counter >>> 0, false); o += 4;
  out[o++] = flagsOf(ctx);
  view.setInt32(o, ctx.hasLocation ? clampI32(ctx.latE7) : 0, false); o += 4;
  view.setInt32(o, ctx.hasLocation ? clampI32(ctx.lonE7) : 0, false); o += 4;
  view.setUint16(o, ctx.hasLocation ? clampU16(ctx.accuracyM) : 0, false); o += 2;
  view.setUint16(o, clampU16(ctx.speedDms), false);
  return out;
}

/** Pacote que a app escreve na característica "prova" (47 bytes), como sxk::encodeProof. */
export function encodeProof(phoneId: number, kind: ProofKind, ctx: PhoneContext, tag: Uint8Array): Uint8Array {
  if (!Number.isInteger(phoneId) || phoneId < 1 || phoneId > 255) throw new Error("Índice da chave inválido.");
  if (tag.length !== TAG_LEN) throw new Error("Assinatura inválida.");
  const out = new Uint8Array(PROOF_WIRE_LEN);
  const view = new DataView(out.buffer);
  out[0] = phoneId;
  out[1] = kind.charCodeAt(0);
  out[2] = flagsOf(ctx);
  // O firmware lê a posição como está no pacote; sem posição vai a zero (igual à mensagem assinada).
  view.setInt32(3, ctx.hasLocation ? clampI32(ctx.latE7) : 0, false);
  view.setInt32(7, ctx.hasLocation ? clampI32(ctx.lonE7) : 0, false);
  view.setUint16(11, ctx.hasLocation ? clampU16(ctx.accuracyM) : 0, false);
  view.setUint16(13, clampU16(ctx.speedDms), false);
  out.set(tag, 15);
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || /[^0-9a-f]/.test(clean)) throw new Error("Hexadecimal inválido.");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
