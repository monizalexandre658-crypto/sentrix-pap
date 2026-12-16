// Caixa negra verificável — forma canónica dos eventos, cadeia de hashes e verificação de um relatório.
//
// A MESMA lógica existe no frontend (frontend/src/lib/eventChain.ts), que verifica no browser de quem lê o QR.
// As duas têm de produzir exatamente os mesmos bytes: os testes de ambos os lados usam o mesmo vetor fixo.
//
//   canon(evento) = JSON canónico (chaves ordenadas, sem espaços) de
//     ["SXE1", vehicleId, seq, eventId, type, source, occurredAt ISO, latitude, longitude, speed,
//      previousTrustState, newTrustState, metadata]
//   hash(seq) = SHA-256 hex( prevHash + "\n" + canon )         prevHash de seq 1 = genesis(vehicleId)
//   genesis(vehicleId) = SHA-256 hex( "SXG1:" + vehicleId )
//
// Mensagem assinada do relatório (Ed25519):
//   "SXR1\n" + token + "\n" + vehicleId + "\n" + plate + "\n" + fromSeq + "\n" + toSeq + "\n" + prevHash + "\n" +
//   headHash + "\n" + createdAt ISO

import { createHash } from "node:crypto";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export function canonicalJson(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("Número não finito na forma canónica.");
    return JSON.stringify(v);
  }
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}";
  }
  throw new Error("Tipo não suportado na forma canónica.");
}

export interface ChainEvent {
  eventId: number;
  type: string;
  source: string;
  occurredAt: string;            // ISO
  latitude: number | null;
  longitude: number | null;
  speed: number | null;
  previousTrustState: string | null;
  newTrustState: string | null;
  metadata: unknown;
}

export function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

export function genesisHash(vehicleId: number): string {
  return sha256Hex(`SXG1:${vehicleId}`);
}

export function canonicalEvent(vehicleId: number, seq: number, e: ChainEvent): string {
  return canonicalJson([
    "SXE1", vehicleId, seq, e.eventId, e.type, e.source, e.occurredAt,
    e.latitude, e.longitude, e.speed, e.previousTrustState, e.newTrustState, e.metadata ?? null,
  ]);
}

export function chainHash(prevHash: string, vehicleId: number, seq: number, e: ChainEvent): string {
  return sha256Hex(prevHash + "\n" + canonicalEvent(vehicleId, seq, e));
}

export function reportMessage(r: {
  token: string; vehicleId: number; plate: string; fromSeq: number; toSeq: number;
  prevHash: string; headHash: string; createdAt: string;
}): string {
  return ["SXR1", r.token, r.vehicleId, r.plate, r.fromSeq, r.toSeq, r.prevHash, r.headHash, r.createdAt].join("\n");
}

// ── Verificação (igual à do browser) ───────────────────────────────────────────

export interface ReportPayloadEvent extends Partial<ChainEvent> { seq: number; sealHash: string; missing?: boolean }
export interface ReportPayload {
  report: { vehicleId: number; fromSeq: number; toSeq: number; prevHash: string; headHash: string };
  events: ReportPayloadEvent[];
}

export type Verdict =
  | { ok: true; headHash: string }
  | { ok: false; reason: "MISSING_EVENT" | "ALTERED_EVENT" | "GAP" | "HEAD_MISMATCH" | "QR_MISMATCH"; seq?: number };

/**
 * Recalcula a cadeia a partir dos dados dos eventos (não confia nos hashes guardados) e compara com o
 * headHash do relatório e, se dado, com o do QR (a cópia que ficou fora do servidor).
 */
export function verifyReportChain(p: ReportPayload, qrHeadHash?: string): Verdict {
  const { vehicleId, fromSeq, toSeq } = p.report;
  const evs = [...p.events].sort((a, b) => a.seq - b.seq);
  if (evs.length !== toSeq - fromSeq + 1) return { ok: false, reason: "GAP" };
  let prev = p.report.prevHash;
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    if (e.seq !== fromSeq + i) return { ok: false, reason: "GAP", seq: fromSeq + i };
    if (e.missing) return { ok: false, reason: "MISSING_EVENT", seq: e.seq };
    const h = chainHash(prev, vehicleId, e.seq, e as ChainEvent);
    if (h !== e.sealHash) return { ok: false, reason: "ALTERED_EVENT", seq: e.seq };
    prev = h;
  }
  if (prev !== p.report.headHash) return { ok: false, reason: "HEAD_MISMATCH" };
  if (qrHeadHash !== undefined && qrHeadHash !== prev) return { ok: false, reason: "QR_MISMATCH" };
  return { ok: true, headHash: prev };
}
