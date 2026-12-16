/**
 * Caixa negra verificável — selagem em cadeia, relatórios assinados e deteção de adulteração — LG1–LG8.
 * Só sentrix_test.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma, createActiveTestUser, createTestVehicle,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import {
  canonicalJson, canonicalEvent, chainHash, genesisHash, reportMessage, verifyReportChain, type ReportPayload,
} from "../../src/lib/event-chain.js";
import { verifyReportSignature, reportPublicKey } from "../../src/lib/report-signing.js";
import { EventLedgerService } from "../../src/services/ledger/event-ledger.service.js";

const RUN = "lg" + Date.now().toString(36);
const emails: string[] = [];
let other: { token: string };
const ledger = new EventLedgerService();

interface Fx { userId: number; vehicleId: number; token: string; plate: string }
async function fixture(tag: string): Promise<Fx> {
  const u = await createActiveTestUser(`${RUN}-${tag}`);
  emails.push(u.email);
  const v = await createTestVehicle(u.id, `${RUN}-${tag}`);
  return { userId: u.id, vehicleId: v.id, token: generateToken(u.id), plate: v.plate };
}
async function addEvents(f: Fx, n: number, baseMs = Date.now() - 3600_000) {
  for (let i = 0; i < n; i++) {
    await testPrisma.vehicleEvent.create({ data: {
      vehicleId: f.vehicleId, type: i % 2 ? "IGNITION_ON" : "MOVEMENT_DETECTED", source: "DEVICE",
      occurredAt: new Date(baseMs + i * 60_000), latitude: 41.15 + i / 1000, longitude: -8.61,
      metadata: { eventId: `${RUN}-${i}`, extra: { alert: true, kind: "TILT", n: i } },
    } });
  }
}
const iso = (ms: number) => new Date(ms).toISOString();
const createReport = (f: Fx, from: number, to: number, token = f.token) =>
  httpRequest({ method: "POST", path: `/api/vehicles/${f.vehicleId}/reports`, headers: authHeader(token), body: { from: iso(from), to: iso(to) } });
const getPublic = (t: string) => httpRequest({ method: "GET", path: `/api/public/reports/${t}` });

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
  const o = await createActiveTestUser(`${RUN}-other`);
  emails.push(o.email);
  other = { token: generateToken(o.id) };
});
after(async () => {
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Cadeia de hashes", () => {
  test("LG1: forma canónica e vetor fixo (o mesmo do browser)", () => {
    assert.equal(canonicalJson({ b: 1, a: [true, null, "x"], c: { z: 1, y: undefined } }), '{"a":[true,null,"x"],"b":1,"c":{"z":1}}');
    assert.throws(() => canonicalJson({ a: Number.NaN }));
    const e = { eventId: 42, type: "IGNITION_WITHOUT_KEY", source: "DEVICE", occurredAt: "2026-11-21T09:30:00.000Z",
      latitude: 41.15, longitude: -8.61, speed: null, previousTrustState: null, newTrustState: null,
      metadata: { extra: { ownerPresent: true, mode: "PROTECTED", alert: true }, eventId: "ev-1", sequenceNumber: 7 } };
    assert.equal(genesisHash(7), "2e8f27ca074ca5287569e891e4a9db48a594e31b9de3641d7dc0e3c41be8263a");
    assert.equal(canonicalEvent(7, 1, e),
      '["SXE1",7,1,42,"IGNITION_WITHOUT_KEY","DEVICE","2026-11-21T09:30:00.000Z",41.15,-8.61,null,null,null,{"eventId":"ev-1","extra":{"alert":true,"mode":"PROTECTED","ownerPresent":true},"sequenceNumber":7}]');
    assert.equal(chainHash(genesisHash(7), 7, 1, e), "e38236ace957edab18d91a3656250fa4343659dcd2034e37d0cb429f45c315f2");
  });

  test("LG2: selagem — sequência contínua, encadeada, idempotente; espera de 5 s", async () => {
    const f = await fixture("a");
    await addEvents(f, 5);
    assert.equal(await ledger.sealPending({ vehicleId: f.vehicleId }), 0);                  // acabados de criar: esperam
    assert.equal(await ledger.sealPending({ vehicleId: f.vehicleId, graceMs: 0 }), 5);
    assert.equal(await ledger.sealPending({ vehicleId: f.vehicleId, graceMs: 0 }), 0);
    let seals = await testPrisma.eventSeal.findMany({ where: { vehicleId: f.vehicleId }, orderBy: { seq: "asc" } });
    assert.deepEqual(seals.map((s) => s.seq), [1, 2, 3, 4, 5]);
    assert.equal(seals[0].prevHash, genesisHash(f.vehicleId));
    for (let i = 1; i < seals.length; i++) assert.equal(seals[i].prevHash, seals[i - 1].hash);
    await addEvents(f, 1);
    await ledger.sealPending({ vehicleId: f.vehicleId, graceMs: 0 });
    seals = await testPrisma.eventSeal.findMany({ where: { vehicleId: f.vehicleId }, orderBy: { seq: "asc" } });
    assert.equal(seals[5].seq, 6);
    assert.equal(seals[5].prevHash, seals[4].hash);
  });

  test("LG3: duas selagens em paralelo não repetem nem saltam números", async () => {
    const f = await fixture("b");
    // Várias rondas com várias selagens ao mesmo tempo: nenhuma pode falhar (sem o bloqueio, colidem na
    // sequência e uma delas desiste, deixando eventos por selar nessa volta).
    let total = 0;
    for (let round = 0; round < 4; round++) {
      await addEvents(f, 40);
      const n = await Promise.all(Array.from({ length: 6 }, () => new EventLedgerService().sealPending({ vehicleId: f.vehicleId, graceMs: 0, throwOnError: true })));
      total += n.reduce((x, y) => x + y, 0);
      assert.equal(total, 40 * (round + 1));
    }
    const seqs = (await testPrisma.eventSeal.findMany({ where: { vehicleId: f.vehicleId }, orderBy: { seq: "asc" } })).map((s) => s.seq);
    assert.deepEqual(seqs, Array.from({ length: 160 }, (_, i) => i + 1));
  });
});

describe("Relatórios de ocorrência", () => {
  test("LG4: criar valida o período e a propriedade; sem eventos → 400", async () => {
    const f = await fixture("c");
    const now = Date.now();
    assert.equal((await createReport(f, now - 1000, now - 2000)).status, 400);
    await addEvents(f, 1, now - 35 * 86_400_000);                                            // há eventos: falha pelo limite
    const long = await createReport(f, now - 40 * 86_400_000, now);
    assert.equal(long.status, 400);
    assert.match(long.body.message, /31 dias/);
    assert.equal((await createReport(f, now, now + 3600_000)).status, 400);
    const none = await createReport(f, now - 3600_000, now);                                   // sem eventos na última hora
    assert.equal(none.status, 400);
    assert.match(none.body.message, /Não há eventos/);
    assert.equal((await createReport(f, now - 3600_000, now, other.token)).status, 404);
    assert.equal((await httpRequest({ method: "POST", path: `/api/vehicles/${f.vehicleId}/reports`, headers: authHeader(f.token), body: { from: "x", to: "y" } })).status, 400);
  });

  test("LG5: relatório íntegro — a cadeia recalculada bate com o QR e a assinatura confirma", async () => {
    const f = await fixture("d");
    const base = Date.now() - 2 * 3600_000;
    await addEvents(f, 6, base);
    const r = await createReport(f, base - 1000, base + 10 * 60_000);
    assert.equal(r.status, 201);
    const rep = r.body.report;
    assert.equal(rep.events, 6);
    assert.equal(rep.token.length, 22);
    const p = await getPublic(rep.token);
    assert.equal(p.status, 200);
    assert.equal(p.body.report.plate, f.plate);
    assert.equal(p.body.events.length, 6);
    const v = verifyReportChain(p.body as ReportPayload, rep.headHash);
    assert.deepEqual(v, { ok: true, headHash: rep.headHash });
    const msg = reportMessage(p.body.report);
    assert.equal(p.body.report.publicKey, reportPublicKey().publicKey);
    assert.equal(verifyReportSignature(msg, p.body.report.signature, p.body.report.publicKey), true);
    assert.equal(verifyReportSignature(msg.replace(f.plate, "ZZ-99-ZZ"), p.body.report.signature, p.body.report.publicKey), false);
    const list = await httpRequest({ method: "GET", path: `/api/vehicles/${f.vehicleId}/reports`, headers: authHeader(f.token) });
    assert.equal(list.body.reports.length, 1);
    assert.equal((await httpRequest({ method: "GET", path: `/api/vehicles/${f.vehicleId}/reports`, headers: authHeader(other.token) })).status, 404);
  });

  test("LG6: alterar um evento depois de selado → adulterado a partir desse evento", async () => {
    const f = await fixture("e");
    const base = Date.now() - 2 * 3600_000;
    await addEvents(f, 5, base);
    const rep = (await createReport(f, base - 1000, base + 10 * 60_000)).body.report;
    const ev = await testPrisma.eventSeal.findFirstOrThrow({ where: { vehicleId: f.vehicleId, seq: 3 } });
    await testPrisma.vehicleEvent.update({ where: { id: ev.eventId }, data: { latitude: 38.7 } });     // mexer na posição
    const v = verifyReportChain((await getPublic(rep.token)).body as ReportPayload, rep.headHash);
    assert.deepEqual(v, { ok: false, reason: "ALTERED_EVENT", seq: 3 });
    // Também o tipo de evento ou os metadados.
    await testPrisma.vehicleEvent.update({ where: { id: ev.eventId }, data: { latitude: 41.152 } });
    assert.equal(verifyReportChain((await getPublic(rep.token)).body as ReportPayload, rep.headHash).ok, true);  // reposto = íntegro
    await testPrisma.vehicleEvent.update({ where: { id: ev.eventId }, data: { metadata: { eventId: "x", extra: { alert: false } } } });
    assert.equal((verifyReportChain((await getPublic(rep.token)).body as ReportPayload, rep.headHash) as { reason: string }).reason, "ALTERED_EVENT");
  });

  test("LG7: apagar um evento → em falta; reescrever tudo no servidor → o QR (papel) denuncia", async () => {
    const f = await fixture("g");
    const base = Date.now() - 2 * 3600_000;
    await addEvents(f, 4, base);
    const rep = (await createReport(f, base - 1000, base + 10 * 60_000)).body.report;
    const s2 = await testPrisma.eventSeal.findFirstOrThrow({ where: { vehicleId: f.vehicleId, seq: 2 } });
    await testPrisma.vehicleEvent.delete({ where: { id: s2.eventId } });
    assert.deepEqual(verifyReportChain((await getPublic(rep.token)).body as ReportPayload, rep.headHash), { ok: false, reason: "MISSING_EVENT", seq: 2 });

    // Atacante com acesso total à base: altera um evento e recalcula todos os selos e o headHash do relatório.
    const g = await fixture("h");
    await addEvents(g, 4, base);
    const rg = (await createReport(g, base - 1000, base + 10 * 60_000)).body.report;
    const seals = await testPrisma.eventSeal.findMany({ where: { vehicleId: g.vehicleId }, orderBy: { seq: "asc" } });
    await testPrisma.vehicleEvent.update({ where: { id: seals[1].eventId }, data: { type: "IGNITION_OFF" } });
    let prev = seals[0].prevHash;
    for (const s of seals) {
      const e = await testPrisma.vehicleEvent.findUniqueOrThrow({ where: { id: s.eventId } });
      const h = chainHash(prev, g.vehicleId, s.seq, {
        eventId: e.id, type: e.type, source: e.source, occurredAt: e.occurredAt.toISOString(), latitude: e.latitude,
        longitude: e.longitude, speed: e.speed, previousTrustState: e.previousTrustState, newTrustState: e.newTrustState, metadata: e.metadata,
      });
      await testPrisma.eventSeal.update({ where: { id: s.id }, data: { prevHash: prev, hash: h } });
      prev = h;
    }
    await testPrisma.occurrenceReport.update({ where: { token: rg.token }, data: { headHash: prev } });
    const forged = (await getPublic(rg.token)).body as ReportPayload;
    assert.equal(verifyReportChain(forged).ok, true);                                        // sem o QR, parece íntegro
    assert.deepEqual(verifyReportChain(forged, rg.headHash), { ok: false, reason: "QR_MISMATCH" });   // com o QR, não
    // E a assinatura do servidor já não bate com o headHash reescrito.
    const pr = (await getPublic(rg.token)).body.report;
    assert.equal(verifyReportSignature(reportMessage(pr), pr.signature, pr.publicKey), false);
  });

  test("LG8: retirar → 410; token inválido ou desconhecido → 404; outro dono não retira", async () => {
    const f = await fixture("i");
    const base = Date.now() - 2 * 3600_000;
    await addEvents(f, 2, base);
    const rep = (await createReport(f, base - 1000, base + 10 * 60_000)).body.report;
    assert.equal((await httpRequest({ method: "POST", path: `/api/vehicles/${f.vehicleId}/reports/${rep.id}/revoke`, headers: authHeader(other.token) })).status, 404);
    assert.equal((await httpRequest({ method: "POST", path: `/api/vehicles/${f.vehicleId}/reports/${rep.id}/revoke`, headers: authHeader(f.token) })).status, 200);
    assert.equal((await getPublic(rep.token)).status, 410);
    assert.equal((await getPublic("curto")).status, 404);
    assert.equal((await getPublic("A".repeat(22))).status, 404);
    const key = await httpRequest({ method: "GET", path: "/api/public/reports-key" });
    assert.equal(key.status, 200);
    assert.equal(key.body.algorithm, "Ed25519");
    assert.equal(Buffer.from(key.body.publicKey, "base64").length, 32);
  });
});
