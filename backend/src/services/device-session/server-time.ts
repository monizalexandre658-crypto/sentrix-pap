// Hora do servidor assinada, pedida pelo dispositivo sem depender da sessão (HELLO).
//
// Porquê: o orçamento de escritas do firmware só se repõe com hora do servidor
// (sxj_boot.h, correção I1). Se essa hora só chegasse com o HELLO, um dispositivo com o
// orçamento gasto não conseguiria escrever a época, não enviaria HELLO e nunca obteria a hora.
//
// Pedido:   o dispositivo envia deviceId e um nonce de 16 bytes, novo em cada arranque.
// Resposta: "SXC1" | deviceId u32 | nonce (16 B) | hora do servidor em segundos u64  (big-endian)
//           + assinatura ECDSA P-256 (DER) com a chave do servidor.
// O nonce liga a resposta ao pedido (uma resposta antiga não serve noutro arranque).
//
// A chave privada fica só no servidor (variável de ambiente SERVER_TIME_SIGNING_KEY, PEM).
// O dispositivo guarda só a chave pública. Nada disto passa pelo frontend.

import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "crypto";

export const TIME_MAGIC = Buffer.from("SXC1", "ascii");
export const TIME_SIZE = 4 + 4 + 16 + 8;

export function encodeServerTime(deviceId: number, nonce: Buffer, serverSec: bigint): Buffer {
  if (nonce.length !== 16) throw new Error("nonce tem de ter 16 bytes");
  const b = Buffer.alloc(TIME_SIZE);
  TIME_MAGIC.copy(b, 0);
  b.writeUInt32BE(deviceId, 4);
  nonce.copy(b, 8);
  b.writeBigUInt64BE(serverSec, 24);
  return b;
}

// Assina a hora atual do servidor. `now` só é aceite fora de produção (testes), como no
// resto do serviço (correção M2).
export function signServerTime(
  key: KeyObject, deviceId: number, nonce: Buffer, now?: Date,
): { bytes: Buffer; signature: Buffer; serverSec: bigint } {
  if (now && process.env.NODE_ENV === "production") throw new Error("INJECTED_CLOCK_FORBIDDEN");
  if (key.type !== "private" || key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("a chave da hora tem de ser EC P-256 privada");
  }
  const serverSec = BigInt(Math.floor((now ?? new Date()).getTime() / 1000));
  const bytes = encodeServerTime(deviceId, nonce, serverSec);
  return { bytes, signature: sign("sha256", bytes, key), serverSec };
}

// Verificação de referência (a mesma que o firmware faz com mbedTLS).
export function verifyServerTime(
  publicKey: KeyObject, bytes: Buffer, signature: Buffer, deviceId: number, nonce: Buffer,
): bigint | null {
  if (bytes.length !== TIME_SIZE || !bytes.subarray(0, 4).equals(TIME_MAGIC)) return null;
  if (bytes.readUInt32BE(4) !== deviceId || !bytes.subarray(8, 24).equals(nonce)) return null;
  try {
    if (!verify("sha256", bytes, publicKey, signature)) return null;
  } catch {
    return null;
  }
  return bytes.readBigUInt64BE(24);
}

// Carrega a chave do ambiente. Sem chave configurada devolve null (o pedido fica indisponível,
// e o firmware continua com o caminho de 24 h de funcionamento contínuo).
export function loadServerTimeKey(env: NodeJS.ProcessEnv = process.env): { privateKey: KeyObject; publicKey: KeyObject } | null {
  const pem = env.SERVER_TIME_SIGNING_KEY;
  if (!pem) return null;
  const privateKey = createPrivateKey(pem.replace(/\\n/g, "\n"));
  return { privateKey, publicKey: createPublicKey(privateKey) };
}
