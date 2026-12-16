// SentriX V6.5 — sessões do dispositivo, classificação de envelopes, suspeita de clone
// e revogação de chaves com coerência transacional.
//
// Âmbito desta implementação (Fase 3, parcial): lógica de servidor e base de dados, com
// verificação da assinatura ECDSA P-256 do dispositivo em cada HELLO e envelope.
// NÃO inclui: TLS, registo de sockets nem difusão entre instâncias. A "ligação" (ConnCtx)
// é passada por quem chama; num servidor real corresponde ao socket TLS e é criada na
// primeira mensagem autenticada.
//
// Formato assinado (big-endian), sempre interpretado a partir dos bytes e nunca de
// parâmetros de quem chama:
//   envelope: "SXE1" | deviceId u32 | epoch u64 | ctr u64 | corpo
//   HELLO:    "SXH1" | deviceId u32 | epoch u64 | salt (16 B)
// A assinatura cobre os bytes exatos (sem canonicalização) e é DER, como no mbedTLS.
//
// Regras (V6.5):
//  - só envelopes da sessão ativa (CURRENT) produzem efeitos; tudo o resto é evidência;
//  - "antes/depois da substituição" decide-se por sessionVersion na base de dados, não por relógios;
//  - CLONE_SUSPECTED só com conflito (mesmo msgId com outro conteúdo, conflito de época)
//    ou alternância repetida; atraso sozinho nunca é prova;
//  - ordem de bloqueios fixa: DeviceKey (FOR SHARE) → DeviceSession (FOR UPDATE).
//    A revogação só bloqueia DeviceKey, por isso não há ciclos de espera.

import { EventEmitter } from "events";
import { createHash, createPublicKey, randomUUID, verify as verifySignature } from "crypto";
import type { PrismaClient } from "../../generated/prisma/client";

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

export const REQUEST_TX_TIMEOUT_MS = 5000;
export const ALTERNATION_MIN_COUNT = 3;
export const ALTERNATION_MIN_CONNS = 2;
export const ALTERNATION_MIN_SPAN_MS = 10 * 60 * 1000;
// I5: os critérios da alternância têm de se cumprir dentro desta janela; depois recomeça do zero.
export const ALTERNATION_WINDOW_MS = 24 * 60 * 60 * 1000;
export const ALTERNATION_MAX_CONNS = 16;
// I6: uma transação parada (processo bloqueado ou morto) é terminada pelo PostgreSQL.
export const IDLE_TX_TIMEOUT = "10s";
// I4: limites da época (V6.4, ponto 4).
export const EPOCH_CEILING = (1n << 62n) - (1n << 40n);   // igual a FLOOR_MAX do firmware
export const CTR_MAX = (1n << 63n) - 1n;                  // limite da coluna BIGINT
export const EPOCH_STEP_BASE = 64n;                       // salto sempre permitido num HELLO
export const EPOCH_STEP_PER_DAY = 200n;                   // o salto permitido cresce com o tempo sem HELLO
export const HELLO_MAX_PER_HOUR = 30;
const DAY_MS = 24n * 60n * 60n * 1000n;

export interface ConnCtx {
  id: string;
  deviceId: number;
  // sessionVersion lida na PRIMEIRA mensagem autenticada desta ligação (null até lá). Correção M7.
  authVersion: number | null;
}

export type EnvelopeClass =
  | "CURRENT"
  | "DUPLICATE"
  | "INTEGRITY_CONFLICT"
  | "LATE"
  | "LATE_INFLIGHT"
  | "LATE_UNCERTAIN"
  | "UNKNOWN_EPOCH"
  | "QUARANTINED";

type Rejected =
  | { status: "REVOKED" }
  | { status: "BAD_SIGNATURE" }
  | { status: "MALFORMED" }
  | { status: "DEVICE_MISMATCH" }
  | { status: "ABORTED"; reason: string };

export type RequestOutcome =
  | { status: "OK"; classification: EnvelopeClass }
  | { status: "COMMITTED_NOT_SENT"; classification: EnvelopeClass }
  | Rejected;

export type HelloOutcome =
  | { status: "ACCEPTED"; sessionVersion: number }
  | { status: "DUPLICATE" }
  | { status: "EPOCH_CONFLICT" }
  | { status: "QUARANTINED" }
  // I4: recusados sem mudar nada e sem quarentena; o dispositivo honesto volta a conseguir
  // com o tempo (o salto permitido e o ritmo recuperam).
  | { status: "EPOCH_OUT_OF_RANGE" }
  | { status: "EPOCH_JUMP"; allowed: bigint }
  | { status: "RATE_LIMITED" }
  | Rejected;

// ── Formato assinado ─────────────────────────────────────────────────────────

const ENVELOPE_MAGIC = Buffer.from("SXE1", "ascii");
const HELLO_MAGIC = Buffer.from("SXH1", "ascii");
const ENVELOPE_HEADER = 4 + 4 + 8 + 8;
const HELLO_SIZE = 4 + 4 + 8 + 16;
const U64_MAX = (1n << 64n) - 1n;

export function encodeEnvelope(deviceId: number, epoch: bigint, ctr: bigint, body: Buffer): Buffer {
  const h = Buffer.alloc(ENVELOPE_HEADER);
  ENVELOPE_MAGIC.copy(h, 0);
  h.writeUInt32BE(deviceId, 4);
  h.writeBigUInt64BE(epoch, 8);
  h.writeBigUInt64BE(ctr, 16);
  return Buffer.concat([h, body]);
}

export function encodeHello(deviceId: number, epoch: bigint, salt: Buffer): Buffer {
  if (salt.length !== 16) throw new Error("salt tem de ter 16 bytes");
  const h = Buffer.alloc(HELLO_SIZE);
  HELLO_MAGIC.copy(h, 0);
  h.writeUInt32BE(deviceId, 4);
  h.writeBigUInt64BE(epoch, 8);
  salt.copy(h, 16);
  return h;
}

function parseEnvelope(b: Buffer) {
  if (b.length < ENVELOPE_HEADER || !b.subarray(0, 4).equals(ENVELOPE_MAGIC)) return null;
  const epoch = b.readBigUInt64BE(8), ctr = b.readBigUInt64BE(16);
  // I4: valores que nenhum dispositivo honesto produz, e que a coluna BIGINT não guarda.
  if (epoch > EPOCH_CEILING || ctr > CTR_MAX) return null;
  return { deviceId: b.readUInt32BE(4), epoch, ctr };
}

function parseHello(b: Buffer) {
  if (b.length !== HELLO_SIZE || !b.subarray(0, 4).equals(HELLO_MAGIC)) return null;
  return { deviceId: b.readUInt32BE(4), epoch: b.readBigUInt64BE(8), salt: b.subarray(16, 32) };
}

function sha256Hex(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}

// Verifica a assinatura com a chave pública guardada (SPKI DER em base64, curva P-256).
// Qualquer problema com a chave ou com a assinatura conta como assinatura inválida.
function signatureValid(publicKeyB64: string | null, signedBytes: Buffer, signature: Buffer): boolean {
  if (!publicKeyB64) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return false;
    return verifySignature("sha256", signedBytes, key, signature);
  } catch {
    return false;
  }
}

export interface RequestHooks {
  beforeLock?: () => Promise<void>;          // pedido já chegou, ainda sem bloqueios
  beforeCommit?: () => Promise<void>;        // com os bloqueios adquiridos e os efeitos feitos
  afterCommitBeforeSend?: () => Promise<void>;
}

// Os sockets de cada instância escutam isto para fechar ligações revogadas.
// Nota: é só dentro do processo; a difusão entre instâncias (ex.: Redis pub/sub) não está feita.
export const revocationEvents = new EventEmitter();

class RevokedError extends Error {
  constructor() { super("DEVICE_KEY_REVOKED"); }
}

class BadSignatureError extends Error {
  constructor() { super("BAD_SIGNATURE"); }
}

async function setRequestTimeouts(tx: Tx) {
  await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
  await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '5s'");
  await tx.$executeRawUnsafe(`SET LOCAL idle_in_transaction_session_timeout = '${IDLE_TX_TIMEOUT}'`);
}

// Bloqueia a chave (partilhado), confirma que não está revogada e verifica a assinatura
// com a chave pública dessa mesma linha, tudo dentro da transação do pedido.
async function lockKeyAndVerify(tx: Tx, deviceId: number, keyId: number, signedBytes: Buffer, signature: Buffer) {
  const rows = await tx.$queryRaw<{ revoked: boolean; publicKey: string | null }[]>`
    SELECT "revoked", "publicKey" FROM "DeviceKey"
     WHERE "deviceId" = ${deviceId} AND "keyId" = ${keyId} FOR SHARE`;
  if (rows.length === 0 || rows[0].revoked) throw new RevokedError();
  if (!signatureValid(rows[0].publicKey, signedBytes, signature)) throw new BadSignatureError();
}

// Rejeições comuns a HELLO e envelopes: registadas na auditoria, sem efeitos e sem marcar clone
// (uma assinatura inválida não prova nada sobre a chave do dispositivo).
async function rejectionFromError(
  db: PrismaClient, deviceId: number, keyId: number, type: string, err: unknown,
): Promise<Rejected | null> {
  if (err instanceof RevokedError) {
    await auditSafe(db, deviceId, "REVOKED_KEY_USE", { keyId, type });
    return { status: "REVOKED" };
  }
  if (err instanceof BadSignatureError) {
    await auditSafe(db, deviceId, "BAD_SIGNATURE", { keyId, type });
    return { status: "BAD_SIGNATURE" };
  }
  return null;
}

async function lockSession(tx: Tx, deviceId: number) {
  await tx.$queryRaw`SELECT 1 FROM "DeviceSession" WHERE "deviceId" = ${deviceId} FOR UPDATE`;
  return tx.deviceSession.findUnique({ where: { deviceId } });
}

async function audit(tx: Tx | PrismaClient, deviceId: number, outcome: string, metadata: Record<string, unknown>) {
  await tx.auditLog.create({
    data: { action: "DEVICE_SECURITY", outcome, deviceId, metadata: JSON.parse(JSON.stringify(metadata, jsonBig)) },
  });
}

// M3: uma falha da auditoria não muda o resultado do pedido, mas nunca fica em silêncio.
async function auditSafe(db: Tx | PrismaClient, deviceId: number, outcome: string, metadata: Record<string, unknown>) {
  try {
    await audit(db, deviceId, outcome, metadata);
  } catch (err) {
    console.error("[device-session] auditoria não registada", { deviceId, outcome, err: describe(err) });
  }
}

// M2: o relógio vem sempre do servidor. `now` só existe para os testes e é recusado em produção.
function serverNow(injected: Date | undefined): Date {
  if (injected && process.env.NODE_ENV === "production") throw new Error("INJECTED_CLOCK_FORBIDDEN");
  return injected ?? new Date();
}

function jsonBig(_k: string, v: unknown) {
  return typeof v === "bigint" ? v.toString() : v;
}

async function isRevoked(db: PrismaClient, deviceId: number, keyId: number): Promise<boolean> {
  const k = await db.deviceKey.findUnique({ where: { deviceId_keyId: { deviceId, keyId } } });
  return !k || k.revoked;
}

function describe(err: unknown): string {
  if (err && typeof err === "object" && "code" in err) return String((err as { code: unknown }).code);
  return err instanceof Error ? err.message : String(err);
}

// ── Ligações ─────────────────────────────────────────────────────────────────

// A ligação nasce sem versão; a versão é lida dentro da transação da primeira mensagem
// autenticada e só fica gravada na ligação se essa transação fizer COMMIT.
export async function openConnection(_db: PrismaClient, deviceId: number): Promise<ConnCtx> {
  return { id: randomUUID(), deviceId, authVersion: null };
}

// ── HELLO ────────────────────────────────────────────────────────────────────

export async function acceptHello(
  db: PrismaClient,
  input: { deviceId: number; keyId: number; signedBytes: Buffer; signature: Buffer; now?: Date },
): Promise<HelloOutcome> {
  const parsed = parseHello(input.signedBytes);
  if (!parsed) {
    await auditSafe(db, input.deviceId, "MALFORMED", { keyId: input.keyId, type: "HELLO" });
    return { status: "MALFORMED" };
  }
  if (parsed.deviceId !== input.deviceId) {
    await auditSafe(db, input.deviceId, "DEVICE_MISMATCH", { keyId: input.keyId, type: "HELLO", claimed: parsed.deviceId });
    return { status: "DEVICE_MISMATCH" };
  }
  if (parsed.epoch > EPOCH_CEILING) {
    await auditSafe(db, input.deviceId, "EPOCH_OUT_OF_RANGE", { keyId: input.keyId, epoch: parsed.epoch });
    return { status: "EPOCH_OUT_OF_RANGE" };
  }
  const req = {
    deviceId: input.deviceId, keyId: input.keyId,
    epoch: parsed.epoch, saltHash: sha256Hex(parsed.salt),
  };
  const now = serverNow(input.now);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        await setRequestTimeouts(tx);
        await lockKeyAndVerify(tx, req.deviceId, req.keyId, input.signedBytes, input.signature);
        const sess = await lockSession(tx, req.deviceId);

        if (!sess) {
          await tx.deviceSession.create({
            data: { deviceId: req.deviceId, activeEpoch: req.epoch, activeSaltHash: req.saltHash, sessionVersion: 1 },
          });
          await tx.deviceSessionEpoch.create({
            data: { deviceId: req.deviceId, epoch: req.epoch, saltHash: req.saltHash, acceptedAtVersion: 1, createdAt: now },
          });
          return { status: "ACCEPTED", sessionVersion: 1 } as const;
        }
        if (sess.cloneSuspected) return { status: "QUARANTINED" } as const;

        const known = await tx.deviceSessionEpoch.findUnique({
          where: { deviceId_epoch: { deviceId: req.deviceId, epoch: req.epoch } },
        });
        if (known) {
          if (known.saltHash === req.saltHash) return { status: "DUPLICATE" } as const;
          // Mesma época com outro salt: dois emissores com a mesma chave (ou o diário reposto
          // a meio de uma escrita). Não se distingue sem mais evidência.
          await markClone(tx, req.deviceId, now, "EPOCH_SALT_CONFLICT", { epoch: req.epoch });
          return { status: "EPOCH_CONFLICT" } as const;
        }
        if (req.epoch <= sess.activeEpoch) {
          // Época abaixo da ativa e nunca vista: diário revertido (rollback) OU clone. Correção M5:
          // o nome deixa de afirmar clone; a quarentena mantém-se até decisão humana.
          await markClone(tx, req.deviceId, now, "EPOCH_ROLLBACK_OR_CLONE", { epoch: req.epoch, active: sess.activeEpoch });
          return { status: "EPOCH_CONFLICT" } as const;
        }

        // I4: salto e ritmo. Sem efeitos e sem quarentena (um atraso de rede não é prova).
        const active = await tx.deviceSessionEpoch.findUnique({
          where: { deviceId_epoch: { deviceId: req.deviceId, epoch: sess.activeEpoch } },
        });
        const sinceMs = active ? BigInt(Math.max(0, now.getTime() - active.createdAt.getTime())) : 0n;
        const allowed = EPOCH_STEP_BASE + (sinceMs * EPOCH_STEP_PER_DAY) / DAY_MS;
        if (req.epoch - sess.activeEpoch > allowed) {
          await audit(tx, req.deviceId, "EPOCH_JUMP", { epoch: req.epoch, active: sess.activeEpoch, allowed });
          return { status: "EPOCH_JUMP", allowed } as const;
        }
        const lastHour = await tx.deviceSessionEpoch.count({
          where: { deviceId: req.deviceId, createdAt: { gt: new Date(now.getTime() - 60 * 60 * 1000) } },
        });
        if (lastHour >= HELLO_MAX_PER_HOUR) {
          await audit(tx, req.deviceId, "HELLO_RATE_LIMITED", { epoch: req.epoch, lastHour });
          return { status: "RATE_LIMITED" } as const;
        }

        const v = sess.sessionVersion + 1;
        await tx.deviceSessionEpoch.update({
          where: { deviceId_epoch: { deviceId: req.deviceId, epoch: sess.activeEpoch } },
          data: { supersededAtVersion: v },
        });
        await tx.deviceSessionEpoch.create({
          data: { deviceId: req.deviceId, epoch: req.epoch, saltHash: req.saltHash, acceptedAtVersion: v, createdAt: now },
        });
        await tx.deviceSession.update({
          where: { deviceId: req.deviceId },
          data: { activeEpoch: req.epoch, activeSaltHash: req.saltHash, sessionVersion: v },
        });
        return { status: "ACCEPTED", sessionVersion: v } as const;
      }, { timeout: REQUEST_TX_TIMEOUT_MS, maxWait: REQUEST_TX_TIMEOUT_MS });
    } catch (err) {
      const rejected = await rejectionFromError(db, req.deviceId, req.keyId, "HELLO", err);
      if (rejected) return rejected;
      // Duas primeiras HELLO em simultâneo: uma cria a sessão, a outra repete com a linha já existente.
      if (describe(err) === "P2002" && attempt < 2) continue;
      return { status: "ABORTED", reason: describe(err) };
    }
  }
  return { status: "ABORTED", reason: "RETRIES_EXHAUSTED" };
}

async function markClone(tx: Tx, deviceId: number, now: Date, reason: string, detail: Record<string, unknown>) {
  await tx.deviceSession.update({ where: { deviceId }, data: { cloneSuspected: true } });
  await audit(tx, deviceId, "CLONE_SUSPECTED", { reason, at: now.toISOString(), ...detail });
}

// ── Envelopes ────────────────────────────────────────────────────────────────

export async function processEnvelope(
  db: PrismaClient,
  input: {
    deviceId: number;
    keyId: number;
    signedBytes: Buffer;
    signature: Buffer;
    conn: ConnCtx;
    now?: Date;
    hooks?: RequestHooks;
  },
): Promise<RequestOutcome> {
  const parsed = parseEnvelope(input.signedBytes);
  if (!parsed) {
    await auditSafe(db, input.deviceId, "MALFORMED", { keyId: input.keyId, type: "ENVELOPE" });
    return { status: "MALFORMED" };
  }
  if (parsed.deviceId !== input.deviceId) {
    await auditSafe(db, input.deviceId, "DEVICE_MISMATCH", { keyId: input.keyId, type: "ENVELOPE", claimed: parsed.deviceId });
    return { status: "DEVICE_MISMATCH" };
  }
  // epoch e ctr vêm só dos bytes assinados.
  const req = {
    deviceId: input.deviceId, keyId: input.keyId, epoch: parsed.epoch, ctr: parsed.ctr,
    contentHash: sha256Hex(input.signedBytes), signedBytes: input.signedBytes, signature: input.signature,
    conn: input.conn, hooks: input.hooks,
  };
  const now = serverNow(input.now);
  let classification: EnvelopeClass;
  let authVersion = req.conn.authVersion;
  try {
    if (req.hooks?.beforeLock) await req.hooks.beforeLock();
    classification = await db.$transaction(async (tx) => {
      await setRequestTimeouts(tx);
      await lockKeyAndVerify(tx, req.deviceId, req.keyId, req.signedBytes, req.signature);
      const sess = await lockSession(tx, req.deviceId);
      const av = req.conn.authVersion ?? sess?.sessionVersion ?? 0;
      const cls = await classifyAndApply(tx, { ...req, authVersion: av }, sess, now);
      authVersion = av;
      if (req.hooks?.beforeCommit) await req.hooks.beforeCommit();
      return cls;
    }, { timeout: REQUEST_TX_TIMEOUT_MS, maxWait: REQUEST_TX_TIMEOUT_MS });
  } catch (err) {
    const rejected = await rejectionFromError(db, req.deviceId, req.keyId, "ENVELOPE", err);
    if (rejected) return rejected;
    return { status: "ABORTED", reason: describe(err) };
  }

  if (req.conn.authVersion === null) req.conn.authVersion = authVersion;   // só depois do COMMIT

  // Depois do COMMIT: se a chave foi revogada entretanto, a resposta não sai.
  // M4: se a verificação falhar, a resposta também não sai (o efeito já está gravado).
  try {
    if (req.hooks?.afterCommitBeforeSend) await req.hooks.afterCommitBeforeSend();
    if (await isRevoked(db, req.deviceId, req.keyId)) return { status: "COMMITTED_NOT_SENT", classification };
  } catch (err) {
    console.error("[device-session] verificação pós-COMMIT falhou; resposta retida", { deviceId: req.deviceId, err: describe(err) });
    return { status: "COMMITTED_NOT_SENT", classification };
  }
  return { status: "OK", classification };
}

type SessionRow = NonNullable<Awaited<ReturnType<typeof lockSession>>>;

async function classifyAndApply(
  tx: Tx,
  req: {
    deviceId: number; epoch: bigint; ctr: bigint; contentHash: string;
    signedBytes: Buffer; signature: Buffer; conn: ConnCtx; authVersion: number;
  },
  sess: SessionRow | null,
  now: Date,
): Promise<EnvelopeClass> {
  const { deviceId, epoch, ctr, contentHash, signedBytes, signature, conn, authVersion } = req;

  const existing = await tx.deviceEnvelope.findUnique({
    where: { deviceId_epoch_ctr: { deviceId, epoch, ctr } },
  });
  if (existing) {
    if (existing.contentHash === contentHash) return "DUPLICATE";
    // As duas versões têm assinatura válida da mesma chave: guarda-se a segunda como evidência.
    const evidence = {
      epoch, ctr,
      storedHash: existing.contentHash, conflictingHash: contentHash,
      conflictingSignedBytes: signedBytes.toString("base64"), conflictingSignature: signature.toString("base64"),
    };
    if (sess) await markClone(tx, deviceId, now, "INTEGRITY_CONFLICT", evidence);
    else await audit(tx, deviceId, "INTEGRITY_CONFLICT", evidence);
    return "INTEGRITY_CONFLICT";
  }

  const version = sess?.sessionVersion ?? 0;
  const store = (classification: EnvelopeClass) =>
    tx.deviceEnvelope.create({
      data: {
        deviceId, epoch, ctr, contentHash, classification,
        signedBytes: new Uint8Array(signedBytes), signature: new Uint8Array(signature),
        processedAtVersion: version, connectionId: conn.id, connectionAuthVersion: authVersion,
      },
    });

  const epochRow = sess
    ? await tx.deviceSessionEpoch.findUnique({ where: { deviceId_epoch: { deviceId, epoch } } })
    : null;
  if (!sess || !epochRow) {
    await store("UNKNOWN_EPOCH");
    return "UNKNOWN_EPOCH";
  }
  if (sess.cloneSuspected) {
    await store("QUARANTINED");
    return "QUARANTINED";
  }

  const advances = ctr > epochRow.maxCtr;
  if (advances) {
    await tx.deviceSessionEpoch.update({ where: { id: epochRow.id }, data: { maxCtr: ctr } });
  }

  if (epoch === sess.activeEpoch) {
    await store("CURRENT");
    await tx.device.update({ where: { id: deviceId }, data: { lastContactAt: now } });   // o efeito
    if (advances) await trackAlternation(tx, sess, epoch, false, conn.id, now);
    return "CURRENT";
  }

  let cls: EnvelopeClass;
  if (!advances) cls = "LATE";
  else if (epochRow.supersededAtVersion !== null && authVersion < epochRow.supersededAtVersion) cls = "LATE_INFLIGHT";
  else cls = "LATE_UNCERTAIN";
  await store(cls);
  if (cls === "LATE_UNCERTAIN") await trackAlternation(tx, sess, epoch, true, conn.id, now);
  return cls;
}

// Alternância: atividade nova a passar de uma sessão para outra, com pelo menos um dos lados
// a chegar por uma ligação autenticada depois da substituição.
async function trackAlternation(
  tx: Tx, sess: SessionRow, epoch: bigint, uncertain: boolean, connId: string, now: Date,
) {
  let count = sess.alternationCount;
  let firstAt = sess.alternationFirstAt;
  let conns = [...sess.alternationConns];
  // I5: fora da janela, anomalias antigas deixam de contar.
  if (firstAt !== null && now.getTime() - firstAt.getTime() > ALTERNATION_WINDOW_MS) {
    count = 0;
    firstAt = null;
    conns = [];
  }
  if (sess.lastAdvancedEpoch !== null && sess.lastAdvancedEpoch !== epoch && (uncertain || sess.lastAdvanceUncertain)) {
    count += 1;
    firstAt = firstAt ?? now;
  }
  if (uncertain && !conns.includes(connId)) {
    conns.push(connId);
    if (conns.length > ALTERNATION_MAX_CONNS) conns = conns.slice(-ALTERNATION_MAX_CONNS);
  }
  await tx.deviceSession.update({
    where: { deviceId: sess.deviceId },
    data: {
      lastAdvancedEpoch: epoch,
      lastAdvanceUncertain: uncertain,
      alternationCount: count,
      alternationFirstAt: firstAt,
      alternationConns: conns,
    },
  });
  if (
    count >= ALTERNATION_MIN_COUNT &&
    conns.length >= ALTERNATION_MIN_CONNS &&
    firstAt !== null &&
    now.getTime() - firstAt.getTime() >= ALTERNATION_MIN_SPAN_MS
  ) {
    await markClone(tx, sess.deviceId, now, "ALTERNATION", { count, conns: conns.length });
  }
}

// ── Revogação ────────────────────────────────────────────────────────────────

// V6.6 L7: limites aplicados pelo PRÓPRIO PostgreSQL dentro da transação da revogação, abaixo do
// limite do Prisma (REVOKE_TX_TIMEOUT_MS). O temporizador do Prisma abandona a transação no Node mas
// não cancela a consulta no servidor; estes cancelam-na lá (55P03 / 57014).
export const REVOKE_LOCK_TIMEOUT = "15s";
export const REVOKE_STATEMENT_TIMEOUT = "20s";
export const REVOKE_TX_TIMEOUT_MS = 30000;
export const REVOKE_RETRY_DELAYS_MS: readonly number[] = [2000, 5000];

export type RevokeNotConfirmedReason = "LOCK_TIMEOUT" | "STATEMENT_TIMEOUT" | "TX_TIMEOUT" | "CONNECTION" | "UNKNOWN";

// REVOKED só depois do COMMIT confirmado por esta chamada. Qualquer erro → REVOCATION_NOT_CONFIRMED:
// nunca se afirma que a chave foi revogada sem COMMIT. (Num COMMIT cuja confirmação se perdeu, a
// chave PODE estar revogada; a nova tentativa esclarece, porque a revogação é idempotente.)
export type RevokeOutcome =
  | { status: "REVOKED"; revocationVersion: number }
  | { status: "ALREADY_REVOKED"; revocationVersion: number }
  | { status: "REVOCATION_NOT_CONFIRMED"; reason: RevokeNotConfirmedReason };

export interface RevokeOptions {
  events?: EventEmitter;
  // Só para testes: corre dentro da transação, depois dos SET LOCAL e antes do UPDATE.
  hooks?: { inTx?: (tx: Tx) => Promise<void> };
}

class KeyNotFoundError extends Error {
  constructor() { super("DEVICE_KEY_NOT_FOUND"); }
}

// Procura o código do erro em todos os sítios onde o Prisma / adaptador pg o pode pôr.
function revokeFailureReason(err: unknown): RevokeNotConfirmedReason {
  const codes = new Set<string>();
  const texts: string[] = [];
  const seen = new Set<unknown>();
  const visit = (e: unknown, depth: number) => {
    if (!e || typeof e !== "object" || seen.has(e) || depth > 5) return;
    seen.add(e);
    const o = e as Record<string, unknown>;
    for (const k of ["code", "originalCode", "kind"]) if (typeof o[k] === "string") codes.add(o[k] as string);
    if (typeof o.message === "string") texts.push(o.message);
    for (const k of ["cause", "meta", "driverAdapterError"]) visit(o[k], depth + 1);
  };
  visit(err, 0);
  const text = texts.join(" | ").toLowerCase();
  if (codes.has("55P03") || text.includes("lock timeout")) return "LOCK_TIMEOUT";
  if (codes.has("57014") || text.includes("statement timeout")) return "STATEMENT_TIMEOUT";
  if (codes.has("P2028") || text.includes("transaction already closed") || text.includes("expired")) return "TX_TIMEOUT";
  if (["P1001", "P1002", "P1017", "ECONNRESET", "ECONNREFUSED", "EPIPE", "57P01", "08006", "08003"].some((c) => codes.has(c)) ||
      text.includes("connection terminated") || text.includes("connection closed")) {
    return "CONNECTION";
  }
  return "UNKNOWN";
}

// Uma tentativa. Espera pelos pedidos que já têm o bloqueio partilhado (esses ficam ordenados antes
// da revogação, com efeitos válidos), no máximo REVOKE_LOCK_TIMEOUT.
// V6.6 L8: idempotente — só a chamada que muda revoked de false para true sobe revocationVersion e
// emite o evento; as outras devolvem ALREADY_REVOKED com a versão existente.
// Uma chave inexistente continua a lançar DEVICE_KEY_NOT_FOUND.
export async function revokeDeviceKey(
  db: PrismaClient, deviceId: number, keyId: number, opts: RevokeOptions = {},
): Promise<RevokeOutcome> {
  let result: { changed: boolean; revocationVersion: number };
  try {
    result = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${REVOKE_LOCK_TIMEOUT}'`);
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${REVOKE_STATEMENT_TIMEOUT}'`);
      await tx.$executeRawUnsafe(`SET LOCAL idle_in_transaction_session_timeout = '${IDLE_TX_TIMEOUT}'`);
      if (opts.hooks?.inTx) await opts.hooks.inTx(tx);
      const rows = await tx.$queryRaw<{ revocationVersion: number }[]>`
        UPDATE "DeviceKey"
           SET "revoked" = true, "revokedAt" = now(), "revocationVersion" = "revocationVersion" + 1
         WHERE "deviceId" = ${deviceId} AND "keyId" = ${keyId} AND "revoked" = false
     RETURNING "revocationVersion"`;
      if (rows.length === 1) return { changed: true, revocationVersion: rows[0].revocationVersion };
      // 0 linhas: não existe, ou já estava revogada (em READ COMMITTED esta leitura vê o COMMIT
      // da revogação concorrente que fez o UPDATE reavaliar a condição).
      const cur = await tx.$queryRaw<{ revoked: boolean; revocationVersion: number }[]>`
        SELECT "revoked", "revocationVersion" FROM "DeviceKey"
         WHERE "deviceId" = ${deviceId} AND "keyId" = ${keyId}`;
      if (cur.length === 0) throw new KeyNotFoundError();
      if (!cur[0].revoked) throw new Error("REVOKE_STATE_INCONSISTENT");
      return { changed: false, revocationVersion: cur[0].revocationVersion };
    }, { timeout: REVOKE_TX_TIMEOUT_MS, maxWait: REVOKE_TX_TIMEOUT_MS });
  } catch (err) {
    if (err instanceof KeyNotFoundError) throw err;
    const reason = revokeFailureReason(err);
    await auditSafe(db, deviceId, "KEY_REVOKE_NOT_CONFIRMED", { keyId, reason, error: describe(err) });
    return { status: "REVOCATION_NOT_CONFIRMED", reason };
  }
  if (!result.changed) return { status: "ALREADY_REVOKED", revocationVersion: result.revocationVersion };
  await auditSafe(db, deviceId, "KEY_REVOKED", { keyId, revocationVersion: result.revocationVersion });
  (opts.events ?? revocationEvents).emit("revoked", { deviceId, keyId, revocationVersion: result.revocationVersion });
  return { status: "REVOKED", revocationVersion: result.revocationVersion };
}

// Nova tentativa depois de REVOCATION_NOT_CONFIRMED (no máximo 1 + delays.length tentativas).
// Segura porque revokeDeviceKey é idempotente. Se uma tentativa anterior foi ambígua e a seguinte
// encontra a chave já revogada, emite o evento uma vez: a tentativa ambígua pode ter feito COMMIT
// sem o emitir (fechar ligações duas vezes não tem efeito).
export async function revokeDeviceKeyUntilConfirmed(
  db: PrismaClient, deviceId: number, keyId: number,
  opts: RevokeOptions & { delaysMs?: readonly number[] } = {},
): Promise<RevokeOutcome & { attempts: number }> {
  const delays = opts.delaysMs ?? REVOKE_RETRY_DELAYS_MS;
  let ambiguous = false;
  for (let attempt = 1; ; attempt++) {
    const r = await revokeDeviceKey(db, deviceId, keyId, opts);
    if (r.status === "REVOKED") return { ...r, attempts: attempt };
    if (r.status === "ALREADY_REVOKED") {
      if (ambiguous) {
        (opts.events ?? revocationEvents).emit("revoked", { deviceId, keyId, revocationVersion: r.revocationVersion });
      }
      return { ...r, attempts: attempt };
    }
    ambiguous = true;
    if (attempt > delays.length) return { ...r, attempts: attempt };
    await new Promise((res) => setTimeout(res, delays[attempt - 1]));
  }
}

// ── Concessão de recuperação (I3, lado do servidor) ──────────────────────────

// Maior época que o servidor viu deste dispositivo: HELLOs aceites e envelopes assinados de
// épocas desconhecidas (um HELLO perdido pode ter usado essa época). O firmware guarda-a como base
// e a próxima época que usar fica acima dela.
// O bbSessionFloor vem de noteBootSessionId (ver computeRecoveryFloors).
export async function computeRecoveryEpochFloor(db: PrismaClient, deviceId: number): Promise<bigint> {
  const [e, v] = await Promise.all([
    db.deviceSessionEpoch.aggregate({ where: { deviceId }, _max: { epoch: true } }),
    db.deviceEnvelope.aggregate({ where: { deviceId }, _max: { epoch: true } }),
  ]);
  let floor = 0n;
  for (const x of [e._max.epoch, v._max.epoch]) if (x !== null && x > floor) floor = x;
  return floor > EPOCH_CEILING ? EPOCH_CEILING : floor;
}

// Regista um id de sessão da caixa negra recebido numa mensagem já autenticada do dispositivo.
// Só o J dedicado alimenta o floor; J_EPOCH já está coberto pelas épocas; P e W não têm ordem.
export type BootSessionKind = "J_EPOCH" | "J_DEDICATED" | "P" | "W";

export async function noteBootSessionId(
  db: PrismaClient, deviceId: number, kind: BootSessionKind, value: bigint,
): Promise<"RECORDED" | "IGNORED" | "OUT_OF_RANGE"> {
  if (kind !== "J_DEDICATED") return "IGNORED";
  if (value < 1n || value > EPOCH_CEILING) {
    await auditSafe(db, deviceId, "BOOT_SESSION_OUT_OF_RANGE", { value });
    return "OUT_OF_RANGE";
  }
  await db.$executeRaw`
    INSERT INTO "DeviceBootSessionFloor" ("deviceId", "maxDedicated", "updatedAt")
    VALUES (${deviceId}, ${value}, now())
    ON CONFLICT ("deviceId") DO UPDATE
      SET "maxDedicated" = GREATEST("DeviceBootSessionFloor"."maxDedicated", EXCLUDED."maxDedicated"),
          "updatedAt" = now()`;
  return "RECORDED";
}

// Os dois floors da concessão de recuperação (I3).
export async function computeRecoveryFloors(
  db: PrismaClient, deviceId: number,
): Promise<{ epochFloor: bigint; bbSessionFloor: bigint }> {
  const [epochFloor, row] = await Promise.all([
    computeRecoveryEpochFloor(db, deviceId),
    db.deviceBootSessionFloor.findUnique({ where: { deviceId } }),
  ]);
  return { epochFloor, bbSessionFloor: row?.maxDedicated ?? 0n };
}
