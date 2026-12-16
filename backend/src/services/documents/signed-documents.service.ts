// Processo digital do dispositivo (circuito sem papel): documentos emitidos pelo SentriX, assinados e encadeados.
//
// - Assinatura: Ed25519, a mesma chave dos relatórios de ocorrência (lib/report-signing), publicada em
//   /api/public/reports-key.
// - Cadeia por dispositivo: hash = SHA-256(prevHash + "\n" + forma canónica do conteúdo). O primeiro documento de
//   cada dispositivo parte de um hash inicial fixo. Alterar ou apagar um documento parte a cadeia.
// - Página pública /documento/<token>: o servidor confirma a assinatura e a cadeia e mostra só o essencial (sem
//   dados pessoais: matrícula mascarada, sem moradas nem nomes de clientes).
// - Nenhum destes documentos é uma fatura: o SentriX não é um programa de faturação certificado pela AT.
import { createHash, randomBytes } from "crypto";
import { prisma } from "../../lib/prisma";
import type { Prisma, SignedDocumentKind } from "../../generated/prisma/client";
import { reportPublicKey, signReport, verifyReportSignature } from "../../lib/report-signing";

type Tx = Prisma.TransactionClient | typeof prisma;

const PREFIX: Record<SignedDocumentKind, string> = {
  INSTALLATION_CERTIFICATE: "CERT",
  WARRANTY: "GAR",
  ORDER_RECEIPT: "CMP",
};

export const KIND_LABEL: Record<SignedDocumentKind, string> = {
  INSTALLATION_CERTIFICATE: "Certificado de instalação",
  WARRANTY: "Certificado de garantia",
  ORDER_RECEIPT: "Comprovativo de encomenda (não serve de fatura)",
};

/** JSON canónico: chaves ordenadas, sem espaços. O mesmo conteúdo dá sempre o mesmo texto. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Ponto de partida da cadeia de cada dispositivo (ou "sem dispositivo", para encomendas sem série). */
export function genesisHash(deviceId: number | null): string {
  return sha256(`SENTRIX-PROCESSO-DIGITAL|${deviceId ?? "sem-dispositivo"}`);
}

export function documentHash(prevHash: string, payload: unknown): string {
  return sha256(`${prevHash}\n${canonicalJson(payload)}`);
}

/** Matrícula mascarada para a página pública: "UI-63-GM" → "UI-**-GM". */
export function maskPlate(plate: string | null | undefined): string | null {
  if (!plate) return null;
  const parts = plate.split("-");
  if (parts.length === 3) return `${parts[0]}-**-${parts[2]}`;
  return plate.length > 4 ? `${plate.slice(0, 2)}${"*".repeat(plate.length - 4)}${plate.slice(-2)}` : "****";
}

export interface IssueInput {
  kind: SignedDocumentKind;
  deviceId: number | null;
  vehicleId?: number | null;
  userId?: number | null;
  installationId?: number | null;
  orderId?: number | null;
  /** Conteúdo completo do documento (fica guardado e é o que se assina). */
  payload: Record<string, unknown>;
  now?: Date;
}

export async function issueDocument(tx: Tx, input: IssueInput) {
  const now = input.now ?? new Date();
  // Serializa por dispositivo: dois documentos ao mesmo tempo não podem apontar para o mesmo anterior.
  if (input.deviceId !== null) {
    await (tx as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(${7_300_000 + input.deviceId})`;
  }
  const previous = await tx.signedDocument.findFirst({
    where: { deviceId: input.deviceId },
    orderBy: { id: "desc" },
    select: { payloadHash: true },
  });
  const prevHash = previous?.payloadHash ?? genesisHash(input.deviceId);
  const payload = { ...input.payload, kind: input.kind, issuedAt: now.toISOString() };
  const payloadHash = documentHash(prevHash, payload);
  const { keyId } = reportPublicKey();
  const temp = `TMP-${randomBytes(6).toString("hex")}`;
  const created = await tx.signedDocument.create({
    data: {
      token: randomBytes(16).toString("base64url"),
      kind: input.kind, number: temp,
      deviceId: input.deviceId, vehicleId: input.vehicleId ?? null, userId: input.userId ?? null,
      installationId: input.installationId ?? null, orderId: input.orderId ?? null,
      payload: JSON.parse(JSON.stringify(payload)), payloadHash, prevHash,
      signature: signReport(payloadHash), signerKeyId: keyId,
      createdAt: now,
    },
  });
  const number = `${PREFIX[input.kind]}-${now.getUTCFullYear()}-${String(created.id).padStart(6, "0")}`;
  return tx.signedDocument.update({ where: { id: created.id }, data: { number } });
}

export type VerifyVerdict = "VALID" | "ALTERED" | "BAD_SIGNATURE" | "CHAIN_BROKEN" | "REVOKED";

/** Verificação completa de um documento (conteúdo, assinatura e ligação ao anterior). */
export async function verifyDocument(doc: {
  id: number; deviceId: number | null; payload: unknown; payloadHash: string; prevHash: string; signature: string; revokedAt: Date | null;
}): Promise<VerifyVerdict> {
  if (doc.revokedAt) return "REVOKED";
  if (documentHash(doc.prevHash, doc.payload) !== doc.payloadHash) return "ALTERED";
  if (!verifyReportSignature(doc.payloadHash, doc.signature, reportPublicKey().publicKey)) return "BAD_SIGNATURE";
  const previous = await prisma.signedDocument.findFirst({
    where: { deviceId: doc.deviceId, id: { lt: doc.id } },
    orderBy: { id: "desc" },
    select: { payloadHash: true },
  });
  const expectedPrev = previous?.payloadHash ?? genesisHash(doc.deviceId);
  return expectedPrev === doc.prevHash ? "VALID" : "CHAIN_BROKEN";
}

/** Resumo para a página pública: o que confirma o documento sem expor dados pessoais. */
export async function publicDocument(token: string) {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const doc = await prisma.signedDocument.findUnique({ where: { token } });
  if (!doc) return null;
  const verdict = await verifyDocument(doc);
  const p = doc.payload as Record<string, unknown>;
  const vehicle = (p.vehicle ?? {}) as Record<string, unknown>;
  return {
    verdict,
    kind: doc.kind,
    kindLabel: KIND_LABEL[doc.kind],
    number: doc.number,
    issuedAt: doc.createdAt,
    revokedAt: doc.revokedAt,
    summary: {
      deviceSerial: typeof p.deviceSerial === "string" ? p.deviceSerial : null,
      plate: maskPlate(typeof vehicle.plate === "string" ? vehicle.plate : null),
      vehicle: typeof vehicle.brand === "string" ? `${vehicle.brand} ${vehicle.model ?? ""}`.trim() : null,
      installationNumber: typeof p.installationNumber === "string" ? p.installationNumber : null,
      installedAt: typeof p.completedAt === "string" ? p.completedAt : null,
      acceptedAt: typeof p.customerAcceptedAt === "string" ? p.customerAcceptedAt : null,
      warrantyUntil: typeof p.warrantyUntil === "string" ? p.warrantyUntil : null,
      notAnInvoice: doc.kind === "ORDER_RECEIPT",
    },
    proof: { payloadHash: doc.payloadHash, prevHash: doc.prevHash, signature: doc.signature, signerKeyId: doc.signerKeyId, algorithm: "Ed25519" },
  };
}
