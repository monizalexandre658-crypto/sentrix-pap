// Verificação de um relatório de ocorrência no browser de quem lê o QR (polícia, perito, seguradora).
// É a MESMA lógica do servidor (backend/src/lib/event-chain.ts): os testes dos dois lados usam o mesmo vetor fixo.
// Não confia nos hashes que o servidor envia: recalcula a cadeia a partir dos dados dos eventos e compara o
// resultado com o headHash do QR, que ficou fora do servidor (no papel ou no ecrã de quem o recebeu).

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
  occurredAt: string;
  latitude: number | null;
  longitude: number | null;
  speed: number | null;
  previousTrustState: string | null;
  newTrustState: string | null;
  metadata: unknown;
}

export interface ReportEvent extends Partial<ChainEvent> { seq: number; sealHash: string; missing?: boolean }

export interface PublicReport {
  token: string;
  vehicleId: number;
  plate: string;
  brand: string;
  model: string;
  periodStart: string;
  periodEnd: string;
  fromSeq: number;
  toSeq: number;
  prevHash: string;
  headHash: string;
  createdAt: string;
  signature: string;
  signerKeyId: string;
  publicKey: string | null;
}

export interface PublicReportPayload { report: PublicReport; events: ReportEvent[] }

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function genesisHash(vehicleId: number): Promise<string> {
  return sha256Hex(`SXG1:${vehicleId}`);
}

export function canonicalEvent(vehicleId: number, seq: number, e: ChainEvent): string {
  return canonicalJson([
    "SXE1", vehicleId, seq, e.eventId, e.type, e.source, e.occurredAt,
    e.latitude, e.longitude, e.speed, e.previousTrustState, e.newTrustState, e.metadata ?? null,
  ]);
}

export function chainHash(prevHash: string, vehicleId: number, seq: number, e: ChainEvent): Promise<string> {
  return sha256Hex(prevHash + "\n" + canonicalEvent(vehicleId, seq, e));
}

export function reportMessage(r: Pick<PublicReport, "token" | "vehicleId" | "plate" | "fromSeq" | "toSeq" | "prevHash" | "headHash" | "createdAt">): string {
  return ["SXR1", r.token, r.vehicleId, r.plate, r.fromSeq, r.toSeq, r.prevHash, r.headHash, r.createdAt].join("\n");
}

export type ChainVerdict =
  | { ok: true; headHash: string }
  | { ok: false; reason: "MISSING_EVENT" | "ALTERED_EVENT" | "GAP" | "HEAD_MISMATCH" | "QR_MISMATCH"; seq?: number };

export async function verifyReportChain(p: PublicReportPayload, qrHeadHash?: string): Promise<ChainVerdict> {
  const { vehicleId, fromSeq, toSeq } = p.report;
  const evs = [...p.events].sort((a, b) => a.seq - b.seq);
  if (evs.length !== toSeq - fromSeq + 1) return { ok: false, reason: "GAP" };
  let prev = p.report.prevHash;
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    if (e.seq !== fromSeq + i) return { ok: false, reason: "GAP", seq: fromSeq + i };
    if (e.missing) return { ok: false, reason: "MISSING_EVENT", seq: e.seq };
    const h = await chainHash(prev, vehicleId, e.seq, e as ChainEvent);
    if (h !== e.sealHash) return { ok: false, reason: "ALTERED_EVENT", seq: e.seq };
    prev = h;
  }
  if (prev !== p.report.headHash) return { ok: false, reason: "HEAD_MISMATCH" };
  if (qrHeadHash !== undefined && qrHeadHash !== prev) return { ok: false, reason: "QR_MISMATCH" };
  return { ok: true, headHash: prev };
}

export type SignatureVerdict = "VALID" | "INVALID" | "UNSUPPORTED" | "NO_KEY";

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Assinatura Ed25519 do servidor. Browsers antigos sem Ed25519 → "UNSUPPORTED" (a cadeia continua válida). */
export async function verifyReportSignature(r: PublicReport): Promise<SignatureVerdict> {
  if (!r.publicKey) return "NO_KEY";
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("raw", b64ToBytes(r.publicKey), { name: "Ed25519" }, false, ["verify"]);
  } catch {
    return "UNSUPPORTED";
  }
  try {
    const ok = await crypto.subtle.verify({ name: "Ed25519" }, key, b64ToBytes(r.signature), new TextEncoder().encode(reportMessage(r)));
    return ok ? "VALID" : "INVALID";
  } catch {
    return "INVALID";
  }
}

/** Lê o headHash do fragmento do link (#h=…): não é enviado ao servidor. */
export function headHashFromFragment(hash: string): string | undefined {
  const m = /(?:^#|&)h=([0-9a-f]{64})(?:&|$)/.exec(hash);
  return m ? m[1] : undefined;
}

export function describeVerdict(v: ChainVerdict): { title: string; detail: string } {
  if (v.ok) return { title: "Íntegro", detail: "Os eventos deste relatório não foram alterados nem apagados desde que foram selados." };
  switch (v.reason) {
    case "ALTERED_EVENT": return { title: "Adulterado", detail: `O evento n.º ${v.seq} foi alterado depois de selado. Os eventos a partir deste não são de confiança.` };
    case "MISSING_EVENT": return { title: "Adulterado", detail: `O evento n.º ${v.seq} foi apagado depois de selado.` };
    case "GAP": return { title: "Incompleto", detail: "Faltam eventos na sequência do relatório." };
    case "HEAD_MISMATCH": return { title: "Adulterado", detail: "O resultado da cadeia não bate com o que o servidor diz ter assinado." };
    case "QR_MISMATCH": return { title: "Adulterado", detail: "Os dados do servidor foram reescritos: o resultado não bate com o código que está no QR." };
  }
}
