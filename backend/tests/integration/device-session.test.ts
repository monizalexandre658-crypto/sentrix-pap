// SentriX V6.5 — testes de integração dos pontos 2 (clones) e 4 (revogação transacional).
// Correm só em sentrix_test (helpers.ts força o nome da base de dados).
// Duas instâncias do servidor são simuladas com dois PrismaClient independentes.

import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { PrismaPg } from "@prisma/adapter-pg";
import { TEST_DB_URL, testPrisma } from "./helpers.js";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "crypto";
import { spawn } from "child_process";
import { resolve as resolvePath } from "path";
import { EventEmitter } from "events";
import { getRedis } from "../../src/lib/redis.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { encodeServerTime, loadServerTimeKey, signServerTime, verifyServerTime } from "../../src/services/device-session/server-time.js";
import { attachRevocationBridge, ConnectionRegistry } from "../../src/services/device-session/connection-registry.js";
import {
  acceptHello,
  ALTERNATION_MAX_CONNS,
  computeRecoveryEpochFloor,
  computeRecoveryFloors,
  noteBootSessionId,
  encodeEnvelope,
  encodeHello,
  EPOCH_CEILING,
  HELLO_MAX_PER_HOUR,
  openConnection,
  processEnvelope,
  revokeDeviceKey,
  revokeDeviceKeyUntilConfirmed,
  REVOKE_LOCK_TIMEOUT,
  REVOKE_STATEMENT_TIMEOUT,
  REVOKE_TX_TIMEOUT_MS,
  type ConnCtx,
} from "../../src/services/device-session/device-session.service.js";

const instance2 = new PrismaClient({ adapter: new PrismaPg({ connectionString: TEST_DB_URL }) });
const STAMP = Date.now().toString().slice(-8);
const deviceIds: number[] = [];
const privateKeys = new Map<number, KeyObject>();
const MIN = 60 * 1000;

// Cada dispositivo de teste tem um par P-256 real; o servidor só conhece a chave pública.
async function newDevice(label: string, opts: { withPublicKey?: boolean } = {}): Promise<number> {
  const d = await testPrisma.device.create({ data: { serial: `TSESS-${STAMP}-${label}` } });
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  privateKeys.set(d.id, privateKey);
  const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  await testPrisma.deviceKey.create({
    data: { deviceId: d.id, keyId: 1, publicKey: opts.withPublicKey === false ? null : spki },
  });
  deviceIds.push(d.id);
  return d.id;
}

function signWith(deviceId: number, bytes: Buffer): Buffer {
  return sign("sha256", bytes, privateKeys.get(deviceId)!);   // DER, como no mbedTLS
}

function helloBytes(deviceId: number, epoch: number, variant: string): Buffer {
  const salt = createHash("sha256").update(`salt-${epoch}-${variant}`).digest().subarray(0, 16);
  return encodeHello(deviceId, BigInt(epoch), salt);
}

function hello(db: PrismaClient, deviceId: number, epoch: number, variant = "a", now?: Date) {
  const bytes = helloBytes(deviceId, epoch, variant);
  return acceptHello(db, { deviceId, keyId: 1, signedBytes: bytes, signature: signWith(deviceId, bytes), now });
}

function envBytes(deviceId: number, epoch: number, ctr: number, body?: string): Buffer {
  return encodeEnvelope(deviceId, BigInt(epoch), BigInt(ctr), Buffer.from(body ?? `h-${epoch}-${ctr}`));
}

function env(db: PrismaClient, deviceId: number, epoch: number, ctr: number, conn: ConnCtx,
             opts: { body?: string; now?: Date; hooks?: Parameters<typeof processEnvelope>[1]["hooks"] } = {}) {
  const bytes = envBytes(deviceId, epoch, ctr, opts.body);
  return processEnvelope(db, {
    deviceId, keyId: 1, signedBytes: bytes, signature: signWith(deviceId, bytes),
    conn, now: opts.now, hooks: opts.hooks,
  });
}

async function cloneAlerts(deviceId: number) {
  return testPrisma.auditLog.count({ where: { deviceId, action: "DEVICE_SECURITY", outcome: "CLONE_SUSPECTED" } });
}

async function snapshot(deviceId: number) {
  const d = await testPrisma.device.findUnique({ where: { id: deviceId } });
  const s = await testPrisma.deviceSession.findUnique({ where: { deviceId } });
  const current = await testPrisma.deviceEnvelope.count({ where: { deviceId, classification: "CURRENT" } });
  return JSON.stringify({ last: d?.lastContactAt?.toISOString() ?? null, e: String(s?.activeEpoch), v: s?.sessionVersion, current });
}

after(async () => {
  // I7: sem CASCADE, a evidência apaga-se explicitamente (só dados destes testes, na sentrix_test).
  const where = { deviceId: { in: deviceIds } };
  await testPrisma.auditLog.deleteMany({ where });
  await testPrisma.deviceEnvelope.deleteMany({ where });
  await testPrisma.deviceSessionEpoch.deleteMany({ where });
  await testPrisma.deviceSession.deleteMany({ where });
  await testPrisma.deviceKey.deleteMany({ where });
  await testPrisma.deviceBootSessionFloor.deleteMany({ where });
  await testPrisma.device.deleteMany({ where: { id: { in: deviceIds } } });
  await instance2.$disconnect();
  await testPrisma.$disconnect();
});

describe("V6.5 ponto 2 — sessões substituídas e suspeita de clone", () => {
  test("T-K-11b: mensagens antigas numa ligação antiga, muito atrasadas, não são clone nem têm efeito", async () => {
    const d = await newDevice("k11");
    const c1 = await openConnection(testPrisma, d);
    assert.equal((await hello(testPrisma, d, 1)).status, "ACCEPTED");
    for (let i = 0; i < 5; i++) assert.equal((await env(testPrisma, d, 1, i, c1)).status, "OK");
    await openConnection(testPrisma, d);
    assert.equal((await hello(testPrisma, d, 2)).status, "ACCEPTED");
    const before = await snapshot(d);
    for (let i = 0; i < 1000; i++) {
      const r = await env(testPrisma, d, 1, 5 + i, c1, { now: new Date(Date.now() + 10 * MIN) });
      assert.deepEqual(r, { status: "OK", classification: "LATE_INFLIGHT" });
    }
    assert.equal(await snapshot(d), before);
    assert.equal(await cloneAlerts(d), 0);
  });

  test("T-K-20: mensagem antiga numa ligação nova → LATE_UNCERTAIN, sem efeito e sem clone", async () => {
    const d = await newDevice("k20");
    const c1 = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    await env(testPrisma, d, 1, 0, c1);
    await hello(testPrisma, d, 2);
    const c3 = await openConnection(testPrisma, d);
    const before = await snapshot(d);
    assert.deepEqual(await env(testPrisma, d, 1, 50, c3), { status: "OK", classification: "LATE_UNCERTAIN" });
    assert.equal(await snapshot(d), before);
    assert.equal(await cloneAlerts(d), 0);
  });

  test("T-K-21: rede instável durante 2 h com rajadas antigas e duplicados → 0 alertas", async () => {
    const d = await newDevice("k21");
    const c1 = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    for (let i = 0; i < 5; i++) await env(testPrisma, d, 1, i, c1);
    const c2 = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 2);
    const t0 = Date.now();
    const seen: Record<string, number> = {};
    let oldCtr = 5, curCtr = 0;
    for (let step = 0; step < 50; step++) {
      const now = new Date(t0 + step * 2.4 * MIN);
      const burst = 1 + (step % 3);
      for (let b = 0; b < burst; b++) {
        const r = await env(testPrisma, d, 1, oldCtr++, c1, { now });                // antiga, ligação antiga
        seen[(r as { classification: string }).classification] = (seen[(r as { classification: string }).classification] ?? 0) + 1;
      }
      const dup = await env(testPrisma, d, 1, oldCtr - 1, c1, { now });               // duplicado exato
      seen[(dup as { classification: string }).classification] = (seen[(dup as { classification: string }).classification] ?? 0) + 1;
      const late = await env(testPrisma, d, 1, 2, c1, { now, body: "h-1-2" });        // ctr já visto
      seen[(late as { classification: string }).classification] = (seen[(late as { classification: string }).classification] ?? 0) + 1;
      assert.deepEqual(await env(testPrisma, d, 2, curCtr++, c2, { now }), { status: "OK", classification: "CURRENT" });
    }
    for (const k of Object.keys(seen)) assert.ok(["LATE_INFLIGHT", "DUPLICATE"].includes(k), `classe inesperada ${k}`);
    assert.equal(await cloneAlerts(d), 0);
    console.log("[T-K-21]", JSON.stringify(seen));
  });

  test("T-K-22: clone real com alternância → CLONE_SUSPECTED só quando os três critérios se cumprem", async () => {
    const d = await newDevice("k22");
    const t0 = Date.now();
    const at = (m: number) => new Date(t0 + m * MIN);
    const rc0 = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1, "real", at(0));
    for (let i = 0; i < 3; i++) await env(testPrisma, d, 1, i, rc0, { now: at(0) });
    const cc = await openConnection(testPrisma, d);
    assert.equal((await hello(testPrisma, d, 2, "clone", at(0))).status, "ACCEPTED");   // o clone ocupa a sessão
    const r1 = await openConnection(testPrisma, d);                                       // o real volta a ligar
    assert.equal((await env(testPrisma, d, 1, 10, r1, { now: at(1) }) as { classification: string }).classification, "LATE_UNCERTAIN");
    await env(testPrisma, d, 2, 0, cc, { now: at(2) });                                   // alternância 1
    const r2 = await openConnection(testPrisma, d);
    await env(testPrisma, d, 1, 11, r2, { now: at(6) });                                  // alternância 2
    await env(testPrisma, d, 2, 1, cc, { now: at(9) });                                   // alternância 3, só 7 min
    let s = await testPrisma.deviceSession.findUnique({ where: { deviceId: d } });
    assert.equal(s?.alternationCount, 3);
    assert.equal(s?.cloneSuspected, false, "ainda não passaram 10 minutos");
    await env(testPrisma, d, 1, 12, r2, { now: at(13) });                                 // alternância 4, 11 min
    s = await testPrisma.deviceSession.findUnique({ where: { deviceId: d } });
    assert.equal(s?.cloneSuspected, true);
    assert.equal(await cloneAlerts(d), 1);
    assert.equal((await hello(testPrisma, d, 3, "clone", at(14))).status, "QUARANTINED");
    assert.equal((await env(testPrisma, d, 2, 2, cc, { now: at(14) }) as { classification: string }).classification, "QUARANTINED");
  });

  test("T-K-23: mesmo msgId com conteúdo diferente → INTEGRITY_CONFLICT e CLONE_SUSPECTED", async () => {
    const d = await newDevice("k23");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    assert.equal((await env(testPrisma, d, 1, 0, c, { body: "A" }) as { classification: string }).classification, "CURRENT");
    assert.equal((await env(testPrisma, d, 1, 0, c, { body: "B" }) as { classification: string }).classification, "INTEGRITY_CONFLICT");
    assert.equal((await testPrisma.deviceSession.findUnique({ where: { deviceId: d } }))?.cloneSuspected, true);
    assert.equal(await cloneAlerts(d), 1);
  });

  test("T-K-24: um clone a reenviar mensagens antigas não produz efeitos", async () => {
    const d = await newDevice("k24");
    const c1 = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    for (let i = 0; i < 5; i++) await env(testPrisma, d, 1, i, c1);
    const c2 = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 2);
    await env(testPrisma, d, 2, 0, c2);
    const before = await snapshot(d);
    const cloneConn = await openConnection(testPrisma, d);
    for (let i = 0; i < 5; i++) await env(testPrisma, d, 1, i, cloneConn);          // duplicados da sessão antiga
    await env(testPrisma, d, 2, 0, cloneConn);                                         // duplicado da sessão atual
    await env(testPrisma, d, 1, 3, cloneConn, { body: "h-1-3" });
    assert.equal(await snapshot(d), before);
    assert.equal(await cloneAlerts(d), 0);
  });

  test("T-K-25: corrida HELLO (instância 1) × envelope da sessão antiga (instância 2), 1000 vezes", async () => {
    const d = await newDevice("k25");
    // HELLOs espaçados de 3 min de servidor, para ficar abaixo do limite de ritmo (I4).
    const t0 = Date.now();
    await hello(testPrisma, d, 1, "a", new Date(t0));
    const counts: Record<string, number> = {};
    for (let i = 1; i <= 1000; i++) {
      const conn = await openConnection(instance2, d);
      // M7: a versão da ligação é a da sua primeira mensagem autenticada. Uma ligação "em trânsito"
      // já se autenticou antes da corrida; por isso envia primeiro uma mensagem da sessão atual.
      assert.equal((await env(instance2, d, i, 0, conn) as { classification?: string }).classification, "CURRENT");
      const [h, e] = await Promise.all([
        hello(testPrisma, d, i + 1, "a", new Date(t0 + i * 3 * MIN)),
        env(instance2, d, i, 1, conn),
      ]);
      assert.equal(h.status, "ACCEPTED");
      const cls = (e as { classification?: string }).classification ?? e.status;
      counts[cls] = (counts[cls] ?? 0) + 1;
      assert.ok(["CURRENT", "LATE_INFLIGHT"].includes(cls), `iteração ${i}: ${cls}`);
    }
    // Nenhum envelope com efeito pode ter sido processado depois de a sua época ser substituída.
    const violations = await testPrisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*)::bigint AS n
        FROM "DeviceEnvelope" e
        JOIN "DeviceSessionEpoch" s ON s."deviceId" = e."deviceId" AND s.epoch = e.epoch
       WHERE e."deviceId" = ${d} AND e.classification = 'CURRENT'
         AND s."supersededAtVersion" IS NOT NULL AND e."processedAtVersion" >= s."supersededAtVersion"`;
    assert.equal(Number(violations[0].n), 0);
    console.log("[T-K-25]", JSON.stringify(counts));
  });
});

describe("Correção C2 — assinaturas verificadas antes de classificar", () => {
  const foreignKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;

  async function badSignatureAudits(deviceId: number) {
    return testPrisma.auditLog.count({ where: { deviceId, action: "DEVICE_SECURITY", outcome: "BAD_SIGNATURE" } });
  }

  test("T-S-01: assinatura de outra chave → BAD_SIGNATURE, sem efeitos nem suspeita de clone", async () => {
    const d = await newDevice("s01");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    const before = await snapshot(d);
    const bytes = envBytes(d, 1, 0);
    const r = await processEnvelope(testPrisma, { deviceId: d, keyId: 1, signedBytes: bytes, signature: sign("sha256", bytes, foreignKey), conn: c });
    assert.deepEqual(r, { status: "BAD_SIGNATURE" });
    assert.equal(await snapshot(d), before);
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0);
    assert.equal((await testPrisma.deviceSession.findUnique({ where: { deviceId: d } }))?.cloneSuspected, false);
    assert.equal(await badSignatureAudits(d), 1);
  });

  test("T-S-02: bytes alterados depois de assinados → BAD_SIGNATURE", async () => {
    const d = await newDevice("s02");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    const bytes = envBytes(d, 1, 0, "conteudo-original");
    const signature = signWith(d, bytes);
    const tampered = Buffer.from(bytes);
    tampered[tampered.length - 1] ^= 0x01;
    assert.deepEqual(await processEnvelope(testPrisma, { deviceId: d, keyId: 1, signedBytes: tampered, signature, conn: c }), { status: "BAD_SIGNATURE" });
    const ctrTampered = Buffer.from(bytes);
    ctrTampered.writeBigUInt64BE(99n, 16);                       // mudar o ctr invalida a assinatura
    assert.deepEqual(await processEnvelope(testPrisma, { deviceId: d, keyId: 1, signedBytes: ctrTampered, signature, conn: c }), { status: "BAD_SIGNATURE" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0);
  });

  test("T-S-03: conflito forjado sem a chave do dispositivo não põe o veículo em quarentena (cenário C2)", async () => {
    const d = await newDevice("s03");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    assert.equal((await env(testPrisma, d, 1, 0, c, { body: "A" }) as { classification: string }).classification, "CURRENT");
    const forged = envBytes(d, 1, 0, "B");                       // mesmo (epoch, ctr), outro conteúdo
    const r = await processEnvelope(testPrisma, { deviceId: d, keyId: 1, signedBytes: forged, signature: sign("sha256", forged, foreignKey), conn: c });
    assert.deepEqual(r, { status: "BAD_SIGNATURE" });
    assert.equal((await testPrisma.deviceSession.findUnique({ where: { deviceId: d } }))?.cloneSuspected, false);
    assert.equal(await cloneAlerts(d), 0);
  });

  test("T-S-04: identidade lida dos bytes — dispositivo errado → DEVICE_MISMATCH ou BAD_SIGNATURE", async () => {
    const a = await newDevice("s04a");
    const b = await newDevice("s04b");
    const cb = await openConnection(testPrisma, b);
    await hello(testPrisma, a, 1);
    await hello(testPrisma, b, 1);
    const claimsA = envBytes(a, 1, 0);                           // bytes dizem "dispositivo A"
    // Enviado como B, assinado por B → os bytes não são de B
    assert.deepEqual(await processEnvelope(testPrisma, { deviceId: b, keyId: 1, signedBytes: claimsA, signature: signWith(b, claimsA), conn: cb }), { status: "DEVICE_MISMATCH" });
    // Enviado como A, mas assinado por B → a chave de A não confirma
    const ca = await openConnection(testPrisma, a);
    assert.deepEqual(await processEnvelope(testPrisma, { deviceId: a, keyId: 1, signedBytes: claimsA, signature: signWith(b, claimsA), conn: ca }), { status: "BAD_SIGNATURE" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: { in: [a, b] } } }), 0);
  });

  test("T-S-05: evidência guardada — bytes e assinatura no envelope, as duas versões no conflito", async () => {
    const d = await newDevice("s05");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    const first = envBytes(d, 1, 0, "A");
    const firstSig = signWith(d, first);
    await processEnvelope(testPrisma, { deviceId: d, keyId: 1, signedBytes: first, signature: firstSig, conn: c });
    const row = await testPrisma.deviceEnvelope.findFirst({ where: { deviceId: d } });
    assert.ok(row?.signedBytes && Buffer.from(row.signedBytes).equals(first));
    assert.ok(row?.signature && Buffer.from(row.signature).equals(firstSig));
    const second = envBytes(d, 1, 0, "B");
    assert.equal((await processEnvelope(testPrisma, { deviceId: d, keyId: 1, signedBytes: second, signature: signWith(d, second), conn: c }) as { classification: string }).classification, "INTEGRITY_CONFLICT");
    const ev = await testPrisma.auditLog.findFirst({ where: { deviceId: d, outcome: "CLONE_SUSPECTED" } });
    const meta = ev?.metadata as Record<string, string>;
    assert.equal(meta.reason, "INTEGRITY_CONFLICT");
    assert.equal(meta.storedHash, createHash("sha256").update(first).digest("hex"));
    assert.equal(meta.conflictingHash, createHash("sha256").update(second).digest("hex"));
    assert.ok(Buffer.from(meta.conflictingSignedBytes, "base64").equals(second));
  });

  test("T-S-06: sem chave pública registada → BAD_SIGNATURE (falha fechada)", async () => {
    const d = await newDevice("s06", { withPublicKey: false });
    assert.deepEqual(await hello(testPrisma, d, 1), { status: "BAD_SIGNATURE" });
    assert.equal(await testPrisma.deviceSession.count({ where: { deviceId: d } }), 0);
  });

  test("T-S-07: bytes sem o formato → MALFORMED, sem efeitos", async () => {
    const d = await newDevice("s07");
    const c = await openConnection(testPrisma, d);
    const junk = Buffer.from("isto-nao-e-um-envelope");
    assert.deepEqual(await processEnvelope(testPrisma, { deviceId: d, keyId: 1, signedBytes: junk, signature: signWith(d, junk), conn: c }), { status: "MALFORMED" });
    assert.deepEqual(await acceptHello(testPrisma, { deviceId: d, keyId: 1, signedBytes: junk, signature: signWith(d, junk) }), { status: "MALFORMED" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0);
  });

  test("T-S-08: HELLO com assinatura inválida não cria nem substitui sessões", async () => {
    const d = await newDevice("s08");
    await hello(testPrisma, d, 1);
    const bytes = helloBytes(d, 2, "x");
    assert.deepEqual(await acceptHello(testPrisma, { deviceId: d, keyId: 1, signedBytes: bytes, signature: sign("sha256", bytes, foreignKey) }), { status: "BAD_SIGNATURE" });
    const s = await testPrisma.deviceSession.findUnique({ where: { deviceId: d } });
    assert.equal(s?.activeEpoch, 1n);
    assert.equal(s?.sessionVersion, 1);
    assert.equal(s?.cloneSuspected, false);
  });
});

describe("V6.5 ponto 4 — revogação com coerência transacional", () => {
  test("T-T-16a: pedido com o bloqueio antes da revogação faz COMMIT primeiro, com efeitos", async () => {
    const d = await newDevice("t16a");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    let locked!: () => void, release!: () => void;
    const lockedP = new Promise<void>((r) => (locked = r));
    const holdP = new Promise<void>((r) => (release = r));
    const order: string[] = [];
    const R = env(testPrisma, d, 1, 0, c, { hooks: { beforeCommit: async () => { locked(); await holdP; } } })
      .then((r) => { order.push("R"); return r; });
    await lockedP;
    const V = revokeDeviceKey(instance2, d, 1).then((v) => { order.push("V"); return v; });
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(order, [], "a revogação tem de esperar pelo bloqueio do pedido");
    release();
    const [r] = await Promise.all([R, V]);
    assert.equal(order[0], "R");
    assert.ok(r.status === "OK" || r.status === "COMMITTED_NOT_SENT");
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d, classification: "CURRENT" } }), 1);
  });

  test("T-T-16b: pedido depois da revogação confirmada → REVOKED e 0 efeitos", async () => {
    const d = await newDevice("t16b");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    await revokeDeviceKey(testPrisma, d, 1);
    assert.deepEqual(await env(testPrisma, d, 1, 0, c), { status: "REVOKED" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0);
    assert.equal((await testPrisma.device.findUnique({ where: { id: d } }))?.lastContactAt, null);
    assert.equal((await hello(testPrisma, d, 2)).status, "REVOKED");
  });

  test("T-T-16c: pedido chegado antes mas com o bloqueio depois da revogação → REVOKED", async () => {
    const d = await newDevice("t16c");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    let startRevoke!: () => void;
    const go = new Promise<void>((r) => (startRevoke = r));
    // A promessa existe ANTES de o gancho correr: antes, o gancho fazia "await revoked" quando a variável ainda
    // era undefined (só era atribuída depois do "await go"), não esperava pela revogação e o teste falhava às vezes.
    let finishRevoke!: (revocation: Promise<unknown>) => void;
    const revoked = new Promise<unknown>((r) => (finishRevoke = r));
    const R = env(testPrisma, d, 1, 0, c, {
      hooks: { beforeLock: async () => { startRevoke(); await revoked; } },
    });
    await go;
    finishRevoke(revokeDeviceKey(instance2, d, 1));
    assert.deepEqual(await R, { status: "REVOKED" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0);
  });

  test("T-T-16d: COMMIT antes da revogação, revogação antes do envio → resposta não enviada", async () => {
    const d = await newDevice("t16d");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    const r = await env(testPrisma, d, 1, 0, c, {
      hooks: { afterCommitBeforeSend: async () => { await revokeDeviceKey(instance2, d, 1); } },
    });
    assert.deepEqual(r, { status: "COMMITTED_NOT_SENT", classification: "CURRENT" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d, classification: "CURRENT" } }), 1);
  });

  test("T-T-16e: pedido pendurado com o bloqueio → abortado pelo limite; revogação em ≤ 6,5 s", async () => {
    const d = await newDevice("t16e");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    let locked!: () => void, release!: () => void;
    const lockedP = new Promise<void>((r) => (locked = r));
    const holdP = new Promise<void>((r) => (release = r));
    const R = env(testPrisma, d, 1, 0, c, { hooks: { beforeCommit: async () => { locked(); await holdP; } } });
    await lockedP;
    const t = Date.now();
    const rv = await revokeDeviceKey(instance2, d, 1);
    const waited = Date.now() - t;
    release();
    assert.equal(rv.status, "REVOKED");
    const r = await R;
    console.log(`[T-T-16e] revogação esperou ${waited} ms; pedido: ${JSON.stringify(r)}`);
    assert.ok(waited <= 6500, `revogação demorou ${waited} ms`);
    assert.equal(r.status, "ABORTED");
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0);
  });

  test("T-T-16f: 50 pedidos em paralelo + revogação + 50 pedidos depois → 0 deadlocks, 0 efeitos depois", async () => {
    const d = await newDevice("t16f");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    const wave1 = Array.from({ length: 50 }, (_, i) => env(i % 2 ? instance2 : testPrisma, d, 1, i, c));
    const confirmed = await revokeDeviceKey(instance2, d, 1);
    assert.equal(confirmed.status, "REVOKED");
    const wave2 = await Promise.all(Array.from({ length: 50 }, (_, i) => env(testPrisma, d, 1, 100 + i, c)));
    const w1 = await Promise.all(wave1);
    const statuses: Record<string, number> = {};
    for (const r of w1) {
      const k = r.status === "ABORTED" ? `ABORTED:${r.reason}` : r.status;
      statuses[k] = (statuses[k] ?? 0) + 1;
    }
    console.log("[T-T-16f] vaga 1:", JSON.stringify(statuses));
    assert.ok(!Object.keys(statuses).some((k) => k.includes("40P01")), "deadlock");
    for (const r of wave2) assert.deepEqual(r, { status: "REVOKED" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d, ctr: { gte: 100n } } }), 0);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Correções I3–I7 (auditoria pós-implementação V6.5)
// ═════════════════════════════════════════════════════════════════════════════

function helloBig(db: PrismaClient, deviceId: number, epoch: bigint, variant: string, now?: Date) {
  const salt = createHash("sha256").update(`salt-${epoch}-${variant}`).digest().subarray(0, 16);
  const bytes = encodeHello(deviceId, epoch, salt);
  return acceptHello(db, { deviceId, keyId: 1, signedBytes: bytes, signature: signWith(deviceId, bytes), now });
}

function envBig(db: PrismaClient, deviceId: number, epoch: bigint, ctr: bigint, conn: ConnCtx) {
  const bytes = encodeEnvelope(deviceId, epoch, ctr, Buffer.from("big"));
  return processEnvelope(db, { deviceId, keyId: 1, signedBytes: bytes, signature: signWith(deviceId, bytes), conn });
}

async function audits(deviceId: number, outcome: string) {
  return testPrisma.auditLog.count({ where: { deviceId, action: "DEVICE_SECURITY", outcome } });
}

describe("Correção I4 — limites da época", () => {
  test("T-I4-01: época acima do teto → EPOCH_OUT_OF_RANGE; valores acima de 2^63−1 já não dão ABORTED", async () => {
    const d = await newDevice("i4a");
    for (const e of [EPOCH_CEILING + 1n, 1n << 63n, (1n << 64n) - 1n]) {
      assert.deepEqual(await helloBig(testPrisma, d, e, "x"), { status: "EPOCH_OUT_OF_RANGE" });
    }
    assert.equal(await testPrisma.deviceSession.count({ where: { deviceId: d } }), 0);
    assert.equal((await helloBig(testPrisma, d, EPOCH_CEILING, "x")).status, "ACCEPTED");   // o teto é permitido
    const c = await openConnection(testPrisma, d);
    assert.deepEqual(await envBig(testPrisma, d, 1n << 63n, 0n, c), { status: "MALFORMED" });
    assert.deepEqual(await envBig(testPrisma, d, EPOCH_CEILING, 1n << 63n, c), { status: "MALFORMED" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0);
    assert.equal(await cloneAlerts(d), 0);
  });

  test("T-I4-02: salto maior do que o permitido → EPOCH_JUMP sem mudanças; o permitido cresce com o tempo", async () => {
    const d = await newDevice("i4b");
    const t0 = Date.now();
    await hello(testPrisma, d, 1, "a", new Date(t0));
    const before = await snapshot(d);
    assert.equal((await hello(testPrisma, d, 66, "a", new Date(t0))).status, "EPOCH_JUMP");   // +65 > 64
    assert.equal(await snapshot(d), before);
    assert.equal((await hello(testPrisma, d, 65, "a", new Date(t0))).status, "ACCEPTED");     // +64
    // 24 h sem HELLO: o permitido passa a 64 + 200 (um dispositivo offline que gastou épocas volta a entrar).
    const day = new Date(t0 + 24 * 60 * MIN);
    assert.equal((await hello(testPrisma, d, 65 + 265, "a", day)).status, "EPOCH_JUMP");
    assert.equal((await hello(testPrisma, d, 65 + 264, "a", day)).status, "ACCEPTED");
    assert.equal(await audits(d, "EPOCH_JUMP"), 2);
    assert.equal(await cloneAlerts(d), 0);
  });

  test("T-I4-03: clone com uma época enorme já não bloqueia o dispositivo verdadeiro", async () => {
    const d = await newDevice("i4c");
    const t0 = Date.now();
    await hello(testPrisma, d, 10, "real", new Date(t0));
    assert.equal((await helloBig(testPrisma, d, 1_000_000_000_000n, "clone", new Date(t0 + MIN))).status, "EPOCH_JUMP");
    // Antes da correção, o clone ficava ativo e este HELLO dava EPOCH_CONFLICT (quarentena).
    assert.equal((await hello(testPrisma, d, 11, "real", new Date(t0 + 2 * MIN))).status, "ACCEPTED");
    const s = await testPrisma.deviceSession.findUnique({ where: { deviceId: d } });
    assert.equal(s?.activeEpoch, 11n);
    assert.equal(s?.cloneSuspected, false);
  });

  test("T-I4-04: ritmo — no máximo 30 HELLOs aceites por hora; depois volta a aceitar", async () => {
    const d = await newDevice("i4d");
    const t0 = Date.now();
    for (let i = 1; i <= HELLO_MAX_PER_HOUR; i++) {
      assert.equal((await hello(testPrisma, d, i, "a", new Date(t0 + i * 1000))).status, "ACCEPTED", `HELLO ${i}`);
    }
    const before = await snapshot(d);
    assert.equal((await hello(testPrisma, d, HELLO_MAX_PER_HOUR + 1, "a", new Date(t0 + 60 * 1000))).status, "RATE_LIMITED");
    assert.equal(await snapshot(d), before);
    assert.equal((await hello(testPrisma, d, HELLO_MAX_PER_HOUR + 1, "a", new Date(t0 + 62 * MIN))).status, "ACCEPTED");
    assert.equal(await audits(d, "HELLO_RATE_LIMITED"), 1);
    assert.equal(await cloneAlerts(d), 0);
  });
});

describe("Correção I5 — a alternância decai e o conjunto de ligações é limitado", () => {
  test("T-I5-01: alternâncias raras em dias diferentes não somam até CLONE_SUSPECTED", async () => {
    const d = await newDevice("i5a");
    const t0 = Date.now();
    const at = (m: number) => new Date(t0 + m * MIN);
    const H = 60;
    const rc0 = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1, "real", at(0));
    for (let i = 0; i < 3; i++) await env(testPrisma, d, 1, i, rc0, { now: at(0) });
    const cc = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 2, "other", at(0));
    const r1 = await openConnection(testPrisma, d);
    await env(testPrisma, d, 1, 10, r1, { now: at(1) });
    await env(testPrisma, d, 2, 0, cc, { now: at(2) });             // alternância 1 (dia 1)
    const r2 = await openConnection(testPrisma, d);
    await env(testPrisma, d, 1, 11, r2, { now: at(6) });            // alternância 2 (dia 1)
    // 25 h depois: as anteriores já não contam
    await env(testPrisma, d, 2, 1, cc, { now: at(25 * H) });         // recomeça: 1
    const r3 = await openConnection(testPrisma, d);
    await env(testPrisma, d, 1, 12, r3, { now: at(25 * H + 20) });   // 2
    const s = await testPrisma.deviceSession.findUnique({ where: { deviceId: d } });
    console.log(`[T-I5-01] contagem depois de 25 h = ${s?.alternationCount}`);
    assert.equal(s?.alternationCount, 2);
    assert.equal(s?.cloneSuspected, false, "sem a janela, seriam 4 alternâncias em 2 ligações e > 10 min");
    assert.equal(await cloneAlerts(d), 0);
  });

  test("T-I5-02: 40 ligações diferentes → o conjunto fica com no máximo 16", async () => {
    const d = await newDevice("i5b");
    const t0 = Date.now();
    await hello(testPrisma, d, 1, "a", new Date(t0));
    await hello(testPrisma, d, 2, "a", new Date(t0));
    for (let i = 0; i < 40; i++) {
      const c = await openConnection(testPrisma, d);
      await env(testPrisma, d, 1, i, c, { now: new Date(t0 + i * 1000) });   // LATE_UNCERTAIN, ligação nova
    }
    const s = await testPrisma.deviceSession.findUnique({ where: { deviceId: d } });
    console.log(`[T-I5-02] ligações guardadas = ${s?.alternationConns.length}`);
    assert.equal(s?.alternationConns.length, ALTERNATION_MAX_CONNS);
    assert.equal(s?.cloneSuspected, false);
  });
});

describe("Correção I6 — transação parada num processo bloqueado", () => {
  test("T-I6-01: processo bloqueado com o bloqueio da chave → o PostgreSQL termina-o e a revogação confirma", async () => {
    const d = await newDevice("i6");
    await hello(testPrisma, d, 1);
    const bytes = envBytes(d, 1, 0);
    const child = spawn(process.execPath, ["--import", "tsx", resolvePath(__dirname, "support/stuck-request.ts")], {
      env: {
        ...process.env,
        SX_STUCK_DB_URL: TEST_DB_URL,
        SX_STUCK_DEVICE: String(d),
        SX_STUCK_BYTES: bytes.toString("base64"),
        SX_STUCK_SIG: signWith(d, bytes).toString("base64"),
        SX_STUCK_FREEZE_MS: "30000",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (out += b));
    const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
    try {
      // Espera até o processo filho estar parado dentro da transação COM o bloqueio da chave:
      // RowShareLock em "DeviceKey" (o FOR SHARE) e "idle in transaction" há mais de 1 s
      // (uma pausa normal entre dois comandos dura milissegundos).
      const deadline = Date.now() + 20000;
      let stuck = false;
      while (Date.now() < deadline && !stuck) {
        const rows = await testPrisma.$queryRaw<{ n: bigint }[]>`
          SELECT count(*)::bigint AS n
            FROM pg_stat_activity a
            JOIN pg_locks l ON l.pid = a.pid
           WHERE a.application_name = 'sx_stuck_request'
             AND a.state = 'idle in transaction'
             AND now() - a.state_change > interval '1 second'
             AND l.relation = '"DeviceKey"'::regclass AND l.mode = 'RowShareLock' AND l.granted`;
        stuck = Number(rows[0].n) > 0;
        if (!stuck) await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(stuck, `o processo filho não chegou a ficar parado com o bloqueio da chave: ${out}`);
      const t = Date.now();
      const rv = await revokeDeviceKey(instance2, d, 1);
      const waited = Date.now() - t;
      assert.equal(rv.status, "REVOKED", JSON.stringify(rv));
      console.log(`[T-I6-01] revogação confirmada ao fim de ${waited} ms (filho bloqueado durante 30 000 ms)`);
      // Esperou mesmo pelo bloqueio (> 2 s) e foi libertada pelo PostgreSQL (≈ 10 s), não pelo fim do bloqueio (30 s).
      assert.ok(waited > 2000, `revogação não esperou pelo bloqueio (${waited} ms): o teste não exercitou o caso`);
      assert.ok(waited < 15000, `revogação demorou ${waited} ms`);
      assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0, "os efeitos do pedido parado foram desfeitos");
      assert.equal((await testPrisma.device.findUnique({ where: { id: d } }))?.lastContactAt, null);
    } finally {
      child.kill();
      await exited;
    }
    const lines = out.trim().split("\n").filter((l) => /^(RESULT|ERROR)/.test(l));
    console.log(`[T-I6-01] saída do filho: ${lines.join(" | ") || "(terminado antes de responder)"}`);
  });
});

describe("Correção I3 — floor da época para a concessão de recuperação", () => {
  test("T-I3-01: o floor é a maior época vista, incluindo envelopes de épocas desconhecidas", async () => {
    const d = await newDevice("i3");
    assert.equal(await computeRecoveryEpochFloor(testPrisma, d), 0n);
    const t0 = Date.now();
    await hello(testPrisma, d, 5, "a", new Date(t0));
    await hello(testPrisma, d, 7, "a", new Date(t0));
    assert.equal(await computeRecoveryEpochFloor(testPrisma, d), 7n);
    const c = await openConnection(testPrisma, d);
    // Envelope assinado de uma época que o servidor nunca aceitou (HELLO perdido).
    assert.equal((await env(testPrisma, d, 40, 0, c) as { classification: string }).classification, "UNKNOWN_EPOCH");
    assert.equal(await computeRecoveryEpochFloor(testPrisma, d), 40n);
  });
});

describe("Correção I7 — a evidência de segurança não se apaga com o dispositivo", () => {
  test("T-I7-01: apagar um Device com sessões, chaves e envelopes é recusado (RESTRICT)", async () => {
    const d = await newDevice("i7");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    await env(testPrisma, d, 1, 0, c);
    await assert.rejects(testPrisma.device.delete({ where: { id: d } }), (e: unknown) => {
      const code = (e as { code?: string }).code;
      console.log(`[T-I7-01] erro ao apagar: ${code}`);
      return code === "P2003" || code === "P2014";
    });
    assert.equal(await testPrisma.device.count({ where: { id: d } }), 1);
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 1);
    assert.equal(await testPrisma.deviceKey.count({ where: { deviceId: d } }), 1);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Pendentes: hora assinada, bbSessionFloor, M2–M5, M7
// ═════════════════════════════════════════════════════════════════════════════

describe("Hora do servidor assinada (independente do HELLO)", () => {
  const nonce = Buffer.from([...Array(16).keys()]);

  test("T-TM-01: formato igual ao vetor do firmware; assinatura, dispositivo e nonce verificados", () => {
    // Mesmo vetor que firmware/test/test_journal.cpp (TIME_VECTOR).
    assert.equal(encodeServerTime(0x01020304, nonce, 1_800_000_000n).toString("hex"),
      "53584331" + "01020304" + "000102030405060708090a0b0c0d0e0f" + "000000006b49d200");
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const now = new Date(1_800_000_000_000);
    const r = signServerTime(privateKey, 77, nonce, now);
    assert.equal(r.serverSec, 1_800_000_000n);
    assert.equal(verifyServerTime(publicKey, r.bytes, r.signature, 77, nonce), 1_800_000_000n);
    assert.equal(verifyServerTime(publicKey, r.bytes, r.signature, 78, nonce), null, "outro dispositivo");
    assert.equal(verifyServerTime(publicKey, r.bytes, r.signature, 77, Buffer.alloc(16)), null, "outro nonce");
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey;
    assert.equal(verifyServerTime(other, r.bytes, r.signature, 77, nonce), null, "outra chave");
    const tampered = Buffer.from(r.bytes); tampered[31] ^= 1;
    assert.equal(verifyServerTime(publicKey, tampered, r.signature, 77, nonce), null, "hora alterada");
  });

  test("T-TM-02: chave só do ambiente; sem chave → indisponível; relógio injetado recusado em produção", () => {
    assert.equal(loadServerTimeKey({}), null);
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const k = loadServerTimeKey({ SERVER_TIME_SIGNING_KEY: pem });
    assert.ok(k);
    const r = signServerTime(k!.privateKey, 1, nonce);
    assert.ok(verifyServerTime(k!.publicKey, r.bytes, r.signature, 1, nonce));
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      assert.throws(() => signServerTime(k!.privateKey, 1, nonce, new Date(0)), /INJECTED_CLOCK_FORBIDDEN/);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});

describe("bbSessionFloor no servidor", () => {
  test("T-BS-01: só o J dedicado sobe o floor, nunca desce; os dois floors da concessão", async () => {
    const d = await newDevice("bs");
    assert.deepEqual(await computeRecoveryFloors(testPrisma, d), { epochFloor: 0n, bbSessionFloor: 0n });
    assert.equal(await noteBootSessionId(testPrisma, d, "J_DEDICATED", 12n), "RECORDED");
    assert.equal(await noteBootSessionId(testPrisma, d, "J_DEDICATED", 5n), "RECORDED");   // atrasado: não desce
    assert.equal(await noteBootSessionId(testPrisma, d, "P", 999_999n), "IGNORED");
    assert.equal(await noteBootSessionId(testPrisma, d, "W", 999_999n), "IGNORED");
    assert.equal(await noteBootSessionId(testPrisma, d, "J_EPOCH", 999_999n), "IGNORED");
    assert.equal(await noteBootSessionId(testPrisma, d, "J_DEDICATED", EPOCH_CEILING + 1n), "OUT_OF_RANGE");
    assert.equal(await noteBootSessionId(testPrisma, d, "J_DEDICATED", 0n), "OUT_OF_RANGE");
    await Promise.all([20n, 31n, 17n, 30n].map((v) => noteBootSessionId(instance2, d, "J_DEDICATED", v)));
    await hello(testPrisma, d, 9);
    assert.deepEqual(await computeRecoveryFloors(testPrisma, d), { epochFloor: 9n, bbSessionFloor: 31n });
  });
});

describe("Correções M2–M5", () => {
  test("T-M2-01: em produção, um relógio vindo de quem chama é recusado antes de qualquer escrita", async () => {
    const d = await newDevice("m2");
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await assert.rejects(hello(testPrisma, d, 1, "a", new Date(0)), /INJECTED_CLOCK_FORBIDDEN/);
      const c = await openConnection(testPrisma, d);
      await assert.rejects(env(testPrisma, d, 1, 0, c, { now: new Date(0) }), /INJECTED_CLOCK_FORBIDDEN/);
      assert.equal((await hello(testPrisma, d, 1)).status, "ACCEPTED");   // sem relógio injetado: normal
    } finally {
      process.env.NODE_ENV = prev;
    }
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d } }), 0);
  });

  test("T-M3-01: falha da auditoria não muda o resultado e fica registada no log", async (t) => {
    const d = await newDevice("m3");
    const broken = new Proxy(testPrisma, {
      get(target, prop, recv) {
        if (prop === "auditLog") return { create: async () => { throw Object.assign(new Error("db down"), { code: "P1001" }); } };
        return Reflect.get(target, prop, recv);
      },
    }) as PrismaClient;
    const logged = t.mock.method(console, "error", () => {});
    const c = await openConnection(testPrisma, d);
    const r = await processEnvelope(broken, { deviceId: d, keyId: 1, signedBytes: Buffer.from("lixo"), signature: Buffer.alloc(8), conn: c });
    assert.deepEqual(r, { status: "MALFORMED" });
    const calls = logged.mock.calls.filter((x) => String(x.arguments[0]).includes("auditoria não registada"));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].arguments[1], { deviceId: d, outcome: "MALFORMED", err: "P1001" });
  });

  test("T-M4-01: falha na verificação depois do COMMIT → resposta retida (COMMITTED_NOT_SENT)", async (t) => {
    const d = await newDevice("m4");
    const c = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    t.mock.method(console, "error", () => {});
    const r = await env(testPrisma, d, 1, 0, c, {
      hooks: { afterCommitBeforeSend: async () => { throw new Error("ligação à base de dados perdida"); } },
    });
    assert.deepEqual(r, { status: "COMMITTED_NOT_SENT", classification: "CURRENT" });
    assert.equal(await testPrisma.deviceEnvelope.count({ where: { deviceId: d, classification: "CURRENT" } }), 1);
  });

  test("T-M5-01: o motivo distingue sal diferente de época abaixo da ativa (rollback ou clone)", async () => {
    const reasons = async (deviceId: number) =>
      (await testPrisma.auditLog.findMany({ where: { deviceId, outcome: "CLONE_SUSPECTED" } }))
        .map((a) => (a.metadata as { reason: string }).reason);
    const a = await newDevice("m5a");
    await hello(testPrisma, a, 5);
    assert.equal((await hello(testPrisma, a, 3)).status, "EPOCH_CONFLICT");
    assert.deepEqual(await reasons(a), ["EPOCH_ROLLBACK_OR_CLONE"]);
    const b = await newDevice("m5b");
    await hello(testPrisma, b, 5, "um");
    assert.equal((await hello(testPrisma, b, 5, "outro")).status, "EPOCH_CONFLICT");
    assert.deepEqual(await reasons(b), ["EPOCH_SALT_CONFLICT"]);
  });
});

describe("Correção M7 — versão na primeira mensagem, registo de ligações e difusão", () => {
  test("T-M7-01: ligação aberta antes do HELLO mas autenticada depois conta como 'depois'", async () => {
    const d = await newDevice("m7a");
    const early = await openConnection(testPrisma, d);     // aberta, ainda sem mensagens
    const used = await openConnection(testPrisma, d);
    await hello(testPrisma, d, 1);
    await env(testPrisma, d, 1, 0, used);                   // autentica-se na sessão 1
    await hello(testPrisma, d, 2);
    assert.equal(early.authVersion, null);
    assert.deepEqual(await env(testPrisma, d, 1, 5, early), { status: "OK", classification: "LATE_UNCERTAIN" });
    assert.equal(early.authVersion, 2);
    assert.deepEqual(await env(testPrisma, d, 1, 6, used), { status: "OK", classification: "LATE_INFLIGHT" });
    assert.equal(used.authVersion, 1);
  });

  test("T-M7-02: uma primeira mensagem recusada não autentica a ligação", async () => {
    const d = await newDevice("m7b");
    await hello(testPrisma, d, 1);
    const c = await openConnection(testPrisma, d);
    const bytes = envBytes(d, 1, 0);
    const r = await processEnvelope(testPrisma, { deviceId: d, keyId: 1, signedBytes: bytes, signature: Buffer.alloc(70, 1), conn: c });
    assert.deepEqual(r, { status: "BAD_SIGNATURE" });
    assert.equal(c.authVersion, null);
  });

  test("T-M7-03: a revogação fecha as ligações registadas, nesta e noutra instância (Redis)", async () => {
    const redis = getRedis();
    const channel = `${redisNamespace()}:device-key-revoked:test-${STAMP}`;
    const evA = new EventEmitter(), evB = new EventEmitter();
    const conns = [redis.duplicate(), redis.duplicate(), redis.duplicate(), redis.duplicate()];
    // O cliente do projeto usa lazyConnect e não tem fila offline: ligar explicitamente.
    await Promise.all(conns.map((c) => c.connect()));
    const regA = new ConnectionRegistry(evA), regB = new ConnectionRegistry(evB);
    const detachA = await attachRevocationBridge(conns[0], conns[1], { channel, events: evA, instanceId: "A" });
    const detachB = await attachRevocationBridge(conns[2], conns[3], { channel, events: evB, instanceId: "B" });
    try {
      const d = await newDevice("m7c");
      const other = await newDevice("m7d");
      const closed: string[] = [];
      const cA = await openConnection(testPrisma, d), cB1 = await openConnection(instance2, d), cB2 = await openConnection(instance2, d);
      const cOther = await openConnection(instance2, other);
      regA.register(cA, () => closed.push("A"));
      regB.register(cB1, () => closed.push("B1"));
      const unregB2 = regB.register(cB2, () => closed.push("B2"));
      regB.register(cOther, () => closed.push("outro"));
      unregB2();                                            // socket já fechado: sai do registo
      const gotB = new Promise<void>((r) => evB.once("revoked", () => setImmediate(r)));
      await revokeDeviceKey(testPrisma, d, 1, { events: evA });  // revogado na instância A
      await Promise.race([gotB, new Promise((_, j) => setTimeout(() => j(new Error("difusão não chegou")), 5000))]);
      console.log(`[T-M7-03] ligações fechadas: ${closed.join(", ")}`);
      assert.deepEqual(closed.sort(), ["A", "B1"]);
      assert.equal(regB.size(d), 0);
      assert.equal(regB.size(other), 1, "as ligações de outros dispositivos ficam abertas");
    } finally {
      await detachA(); await detachB();
      regA.dispose(); regB.dispose();
      await Promise.all(conns.map((c) => c.quit().catch(() => {})));
      if (redis.status !== "wait") await redis.quit().catch(() => {});
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// V6.6 Fase 1 — L7 (limites da revogação no PostgreSQL) e L8 (revogação concorrente)
// ═════════════════════════════════════════════════════════════════════════════

function namedClient(app: string, max?: number): PrismaClient {
  const u = new URL(TEST_DB_URL);
  u.searchParams.set("application_name", app);
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: u.toString(), ...(max ? { max } : {}) }) });
}

// Outra ligação segura o FOR SHARE da chave e fica ATIVA (pg_sleep), não "idle in transaction":
// o limite de 10 s de transação parada não a termina; só o lock_timeout da revogação resolve.
async function holdKeyActive(db: PrismaClient, deviceId: number, sleepSec = 60) {
  let pidOf!: (p: number) => void;
  const pidP = new Promise<number>((r) => (pidOf = r));
  const done = db.$transaction(async (tx) => {
    const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    await tx.$queryRaw`SELECT 1 FROM "DeviceKey" WHERE "deviceId" = ${deviceId} AND "keyId" = 1 FOR SHARE`;
    pidOf(pid);
    await tx.$queryRaw`SELECT pg_sleep(${sleepSec})`;
  }, { timeout: (sleepSec + 30) * 1000, maxWait: 10000 }).catch((e: unknown) => e);
  const pid = await pidP;
  const terminate = async () => {
    await testPrisma.$queryRaw`SELECT pg_terminate_backend(${pid})`;
    await done;
  };
  return { pid, terminate };
}

async function keyRow(deviceId: number) {
  return testPrisma.deviceKey.findUnique({ where: { deviceId_keyId: { deviceId, keyId: 1 } } });
}

async function sessionsNotIdle(app: string): Promise<number> {
  const r = await testPrisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n FROM pg_stat_activity
     WHERE application_name = ${app} AND state IS DISTINCT FROM 'idle'`;
  return Number(r[0].n);
}

async function revokeUpdatesWaiting(): Promise<number> {
  const r = await testPrisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock'
       AND query ILIKE '%UPDATE "DeviceKey"%' AND pid <> pg_backend_pid()`;
  return Number(r[0].n);
}

describe("V6.6 L7 — limites da revogação aplicados pelo PostgreSQL", () => {
  test("T-L7-01: lock_timeout e statement_timeout valem dentro da transação e não ficam na ligação", async () => {
    const d = await newDevice("l7a");
    const single = namedClient("sx_revoker_l7a", 1);   // uma só ligação: a mesma antes e depois
    try {
      let inside: Record<string, unknown> | undefined;
      const r = await revokeDeviceKey(single, d, 1, {
        events: new EventEmitter(),
        hooks: {
          inTx: async (tx) => {
            [inside] = await tx.$queryRaw<Record<string, unknown>[]>`
              SELECT current_setting('lock_timeout') AS lt, current_setting('statement_timeout') AS st,
                     current_setting('idle_in_transaction_session_timeout') AS it, pg_backend_pid() AS pid`;
          },
        },
      });
      const [outside] = await single.$queryRaw<Record<string, unknown>[]>`
        SELECT current_setting('lock_timeout') AS lt, current_setting('statement_timeout') AS st,
               current_setting('idle_in_transaction_session_timeout') AS it, pg_backend_pid() AS pid`;
      console.log(`[T-L7-01] dentro: ${JSON.stringify({ lt: inside?.lt, st: inside?.st, it: inside?.it })} fora: ${JSON.stringify({ lt: outside.lt, st: outside.st, it: outside.it })} mesma ligação: ${inside?.pid === outside.pid}`);
      assert.equal(r.status, "REVOKED");
      assert.equal(inside?.lt, REVOKE_LOCK_TIMEOUT);
      assert.equal(inside?.st, REVOKE_STATEMENT_TIMEOUT);
      assert.equal(inside?.it, "10s");
      assert.equal(inside?.pid, outside.pid, "o teste tem de ler a mesma ligação");
      assert.notEqual(outside.lt, REVOKE_LOCK_TIMEOUT, "SET LOCAL não pode ficar na ligação devolvida ao pool");
      assert.notEqual(outside.st, REVOKE_STATEMENT_TIMEOUT);
    } finally {
      await single.$disconnect();
    }
  });

  test("T-L7-02: bloqueio segurado por consulta ativa → PostgreSQL cancela (LOCK_TIMEOUT) antes do Prisma; nada pendurado; sem sucesso", async () => {
    const d = await newDevice("l7b");
    const holderDb = namedClient("sx_lock_holder_l7b");
    const revoker = namedClient("sx_revoker_l7b");
    const ev = new EventEmitter();
    let events = 0;
    ev.on("revoked", () => events++);
    const before = await keyRow(d);
    const holder = await holdKeyActive(holderDb, d);
    try {
      const t = Date.now();
      const r = await revokeDeviceKey(revoker, d, 1, { events: ev });
      const waited = Date.now() - t;
      const holderState = await testPrisma.$queryRaw<{ state: string }[]>`
        SELECT state FROM pg_stat_activity WHERE pid = ${holder.pid}`;
      const notIdle = await sessionsNotIdle("sx_revoker_l7b");
      const waiting = await revokeUpdatesWaiting();
      const after = await keyRow(d);
      console.log(`[T-L7-02] resultado ${JSON.stringify(r)} ao fim de ${waited} ms; limite Prisma ${REVOKE_TX_TIMEOUT_MS} ms; ` +
        `holder: ${holderState[0]?.state}; sessões do revogador não-idle: ${notIdle}; UPDATE à espera de bloqueio: ${waiting}`);
      assert.deepEqual(r, { status: "REVOCATION_NOT_CONFIRMED", reason: "LOCK_TIMEOUT" });
      assert.ok(waited >= 14000 && waited < 20000, `cancelado aos ${waited} ms (esperado ≈ 15 s, nunca os 30 s do Prisma)`);
      assert.equal(holderState[0]?.state, "active", "o bloqueio continuava segurado: foi a revogação que o PostgreSQL cancelou");
      assert.equal(notIdle, 0, "nenhuma sessão da revogação fica ativa ou em transação");
      assert.equal(waiting, 0, "nenhum UPDATE da revogação fica à espera");
      assert.equal(after?.revoked, false);
      assert.equal(after?.revocationVersion, before?.revocationVersion);
      assert.equal(events, 0, "sem COMMIT não há evento");
      assert.equal(await audits(d, "KEY_REVOKED"), 0);
      assert.equal(await audits(d, "KEY_REVOKE_NOT_CONFIRMED"), 1);
    } finally {
      await holder.terminate();
    }
    // Nova tentativa depois de o bloqueio sair → REVOKED.
    const r2 = await revokeDeviceKey(revoker, d, 1, { events: ev });
    assert.deepEqual(r2, { status: "REVOKED", revocationVersion: (before?.revocationVersion ?? 0) + 1 });
    assert.equal(events, 1);
    await holderDb.$disconnect();
    await revoker.$disconnect();
  });

  test("T-L7-03: consulta lenta sem bloqueio → STATEMENT_TIMEOUT pelo PostgreSQL (≈ 20 s), sem sucesso", async () => {
    const d = await newDevice("l7c");
    const revoker = namedClient("sx_revoker_l7c");
    const ev = new EventEmitter();
    let events = 0;
    ev.on("revoked", () => events++);
    try {
      const t = Date.now();
      const r = await revokeDeviceKey(revoker, d, 1, {
        events: ev,
        hooks: { inTx: async (tx) => { await tx.$queryRaw`SELECT pg_sleep(25)`; } },
      });
      const waited = Date.now() - t;
      const notIdle = await sessionsNotIdle("sx_revoker_l7c");
      console.log(`[T-L7-03] resultado ${JSON.stringify(r)} ao fim de ${waited} ms; sessões não-idle: ${notIdle}`);
      assert.deepEqual(r, { status: "REVOCATION_NOT_CONFIRMED", reason: "STATEMENT_TIMEOUT" });
      assert.ok(waited >= 19000 && waited < 25000, `cancelado aos ${waited} ms`);
      assert.equal(notIdle, 0);
      assert.equal((await keyRow(d))?.revoked, false);
      assert.equal(events, 0);
    } finally {
      await revoker.$disconnect();
    }
  });

  test("T-L7-04: nova tentativa — COMMIT ambíguo (confirmação perdida) → ALREADY_REVOKED na 2.ª tentativa e um evento", async () => {
    const d = await newDevice("l7d");
    const holderDb = namedClient("sx_lock_holder_l7d");
    const revoker = namedClient("sx_revoker_l7d");
    const ev = new EventEmitter();
    let events = 0;
    ev.on("revoked", () => events++);
    const holder = await holdKeyActive(holderDb, d);
    // Quando a 1.ª tentativa falhar: simula o COMMIT cuja confirmação se perdeu e liberta o bloqueio.
    const watcher = (async () => {
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline && (await audits(d, "KEY_REVOKE_NOT_CONFIRMED")) === 0) {
        await new Promise((r) => setTimeout(r, 200));
      }
      await holder.terminate();
      await testPrisma.$executeRaw`
        UPDATE "DeviceKey" SET "revoked" = true, "revokedAt" = now(), "revocationVersion" = "revocationVersion" + 1
         WHERE "deviceId" = ${d} AND "keyId" = 1`;
    })();
    try {
      const r = await revokeDeviceKeyUntilConfirmed(revoker, d, 1, { events: ev, delaysMs: [3000] });
      await watcher;
      console.log(`[T-L7-04] resultado ${JSON.stringify(r)}; eventos ${events}`);
      assert.equal(r.status, "ALREADY_REVOKED");
      assert.equal(r.attempts, 2);
      assert.equal(events, 1, "a tentativa ambígua não emitiu; a seguinte emite uma vez");
      assert.equal((await keyRow(d))?.revocationVersion, 1);
    } finally {
      await watcher.catch(() => {});
      await holderDb.$disconnect();
      await revoker.$disconnect();
    }
  });
});

describe("V6.6 L8 — revogação concorrente em processos independentes", () => {
  function startWorker(deviceId: number, app: string) {
    const child = spawn(process.execPath, ["--import", "tsx", resolvePath(__dirname, "support/revoke-worker.ts")], {
      env: { ...process.env, SX_REVOKE_DB_URL: TEST_DB_URL, SX_REVOKE_DEVICE: String(deviceId), SX_REVOKE_APP: app },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let readyOf!: () => void;
    const ready = new Promise<void>((r) => (readyOf = r));
    child.stdout.on("data", (b) => { out += b; if (out.includes("READY")) readyOf(); });
    child.stderr.on("data", (b) => (out += b));
    const exited = new Promise<number | null>((r) => child.on("exit", (code) => r(code)));
    const result = exited.then((code) => {
      const line = out.split("\n").find((l) => l.startsWith("RESULT "));
      if (!line) throw new Error(`processo ${app} saiu (${code}) sem resultado: ${out}`);
      return JSON.parse(line.slice(7)) as { status: string; revocationVersion?: number; emitted: number };
    });
    return { child, ready, result, pid: child.pid, go: () => child.stdin.write("GO\n") };
  }

  test("T-L8-01: duas revogações simultâneas em dois processos Node → versão +1, um evento, um ALREADY_REVOKED (10 rondas)", async () => {
    const ROUNDS = 10;
    const holderDb = namedClient("sx_lock_holder_l8");
    try {
      for (let round = 1; round <= ROUNDS; round++) {
        const d = await newDevice(`l8-${round}`);
        const before = (await keyRow(d))!.revocationVersion;
        const appA = `sx_revoke_a_${round}`, appB = `sx_revoke_b_${round}`;
        const A = startWorker(d, appA), B = startWorker(d, appB);
        try {
          await Promise.all([A.ready, B.ready]);
          assert.notEqual(A.pid, B.pid);
          assert.notEqual(A.pid, process.pid);
          // Segura o FOR SHARE para obrigar os dois UPDATE a esperar ao mesmo tempo pela mesma linha.
          let release!: () => void;
          const hold = new Promise<void>((r) => (release = r));
          let lockedOf!: () => void;
          const locked = new Promise<void>((r) => (lockedOf = r));
          const holderTx = holderDb.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT 1 FROM "DeviceKey" WHERE "deviceId" = ${d} AND "keyId" = 1 FOR SHARE`;
            lockedOf();
            await hold;
          }, { timeout: 15000, maxWait: 5000 });
          await locked;
          A.go(); B.go();
          const deadline = Date.now() + 8000;
          let both = 0;
          while (Date.now() < deadline) {
            const r = await testPrisma.$queryRaw<{ n: bigint }[]>`
              SELECT count(*)::bigint AS n FROM pg_stat_activity
               WHERE application_name IN (${appA}, ${appB}) AND wait_event_type = 'Lock'`;
            both = Number(r[0].n);
            if (both === 2) break;
            await new Promise((res) => setTimeout(res, 50));
          }
          release();
          await holderTx;
          assert.equal(both, 2, `ronda ${round}: os dois processos não chegaram a esperar ao mesmo tempo`);
          const [ra, rb] = await Promise.all([A.result, B.result]);
          const after = (await keyRow(d))!;
          const statuses = [ra.status, rb.status].sort();
          if (round === 1 || round === ROUNDS) {
            console.log(`[T-L8-01] ronda ${round}: pids ${A.pid}/${B.pid} A=${JSON.stringify(ra)} B=${JSON.stringify(rb)} versão ${before}→${after.revocationVersion}`);
          }
          assert.deepEqual(statuses, ["ALREADY_REVOKED", "REVOKED"], `ronda ${round}`);
          assert.equal(ra.revocationVersion, before + 1);
          assert.equal(rb.revocationVersion, before + 1);
          assert.equal(after.revocationVersion, before + 1, "a versão sobe exatamente uma vez");
          assert.equal(after.revoked, true);
          assert.equal(ra.emitted + rb.emitted, 1, "um só evento no total dos dois processos");
          assert.equal(await audits(d, "KEY_REVOKED"), 1);
        } finally {
          A.child.kill(); B.child.kill();
        }
      }
      console.log(`[T-L8-01] ${ROUNDS}/${ROUNDS} rondas com disputa real (2 UPDATE à espera do mesmo bloqueio)`);
    } finally {
      await holderDb.$disconnect();
    }
  });

  test("T-L8-02: segunda chamada sequencial → ALREADY_REVOKED, sem evento, versão inalterada", async () => {
    const d = await newDevice("l8s");
    const ev = new EventEmitter();
    let events = 0;
    ev.on("revoked", () => events++);
    const r1 = await revokeDeviceKey(testPrisma, d, 1, { events: ev });
    const r2 = await revokeDeviceKey(instance2, d, 1, { events: ev });
    console.log(`[T-L8-02] 1.ª ${JSON.stringify(r1)} 2.ª ${JSON.stringify(r2)} eventos ${events}`);
    assert.deepEqual(r1, { status: "REVOKED", revocationVersion: 1 });
    assert.deepEqual(r2, { status: "ALREADY_REVOKED", revocationVersion: 1 });
    assert.equal(events, 1);
    assert.equal((await keyRow(d))?.revocationVersion, 1);
    assert.equal(await audits(d, "KEY_REVOKED"), 1);
    await assert.rejects(revokeDeviceKey(testPrisma, d, 99), /DEVICE_KEY_NOT_FOUND/);
  });
});
