// Documentos do cliente (Fase B do circuito sem papel): lista na app, PDF a pedido e email automático.
import { prisma } from "../../lib/prisma";
import type { SignedDocument } from "../../generated/prisma/client";
import { renderOrderReceiptPdf, renderWarrantyPdf } from "../../lib/documents-pdf";
import { writeAudit } from "../audit.service";
import { renderCertificateFor } from "../admin/installations.service";
import { OutboxService, type OutboxAttachment } from "../outbox.service";
import { publicAppOrigin } from "../report/theft-share.service";
import { KIND_LABEL, maskPlate } from "./signed-documents.service";

export const verifyUrlOf = (token: string) => `${publicAppOrigin()}/documento/${token}`;

function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const FILE_PREFIX = { INSTALLATION_CERTIFICATE: "certificado", WARRANTY: "garantia", ORDER_RECEIPT: "comprovativo-encomenda" } as const;

/** PDF de um documento assinado, sempre a partir do que ficou guardado e assinado. */
export async function renderDocumentPdf(doc: SignedDocument): Promise<{ filename: string; pdf: Buffer }> {
  const p = doc.payload as Record<string, any>;
  const common = { number: doc.number, verifyUrl: verifyUrlOf(doc.token), payloadHash: doc.payloadHash, issuedAt: doc.createdAt };
  let pdf: Buffer;
  if (doc.kind === "INSTALLATION_CERTIFICATE") {
    if (!doc.installationId) throw new Error("certificado sem instalação");
    pdf = await renderCertificateFor(doc.installationId);
  } else if (doc.kind === "WARRANTY") {
    pdf = await renderWarrantyPdf({
      ...common, deviceSerial: p.deviceSerial, vehicle: p.vehicle, installationNumber: p.installationNumber,
      certificateNumber: p.certificateNumber, warrantyFrom: new Date(p.warrantyFrom), warrantyUntil: new Date(p.warrantyUntil),
      warrantyYears: p.warrantyYears, terms: p.terms,
    });
  } else {
    pdf = await renderOrderReceiptPdf({
      ...common, customerName: p.customerName, items: p.items, totalCents: p.totalCents, paymentMethod: p.paymentMethod ?? null,
      paidAt: p.paidAt ? new Date(p.paidAt) : null, deviceSerials: p.deviceSerials ?? [], invoiceReference: p.invoiceReference ?? null,
    });
  }
  return { filename: `SentriX-${FILE_PREFIX[doc.kind]}-${doc.number}.pdf`, pdf };
}

export class DocumentAccessError extends Error {}

export const customerDocuments = {
  async list(userId: number) {
    const docs = await prisma.signedDocument.findMany({ where: { userId }, orderBy: { id: "desc" }, take: 100 });
    return docs.map((d) => {
      const p = d.payload as Record<string, any>;
      return {
        id: d.id, kind: d.kind, kindLabel: KIND_LABEL[d.kind], number: d.number, createdAt: d.createdAt, revokedAt: d.revokedAt,
        verifyUrl: verifyUrlOf(d.token),
        plate: typeof p.vehicle?.plate === "string" ? p.vehicle.plate : null,
        deviceSerial: typeof p.deviceSerial === "string" ? p.deviceSerial : null,
        warrantyUntil: typeof p.warrantyUntil === "string" ? p.warrantyUntil : null,
        totalCents: typeof p.totalCents === "number" ? p.totalCents : null,
      };
    });
  },

  async pdf(userId: number, id: number) {
    const doc = await prisma.signedDocument.findUnique({ where: { id } });
    if (!doc || doc.userId !== userId) throw new DocumentAccessError("Documento não encontrado.");
    const out = await renderDocumentPdf(doc);
    await writeAudit({ action: "DOCUMENT_DOWNLOADED", outcome: "OK", userId, deviceId: doc.deviceId ?? undefined, metadata: { documentId: doc.id, number: doc.number } });
    return { filename: out.filename, pdf: out.pdf.toString("base64") };
  },

  /** Email ao cliente com os documentos em anexo (PDF) e os links de verificação. Falhar aqui não desfaz nada. */
  async emailDocuments(
    userId: number,
    documentIds: number[],
    subject: string,
    intro: string,
    outbox: Pick<OutboxService, "enqueue"> = new OutboxService(),
  ): Promise<"QUEUED" | "NO_EMAIL"> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
    if (!user?.email) return "NO_EMAIL";
    const docs = await prisma.signedDocument.findMany({ where: { id: { in: documentIds }, userId }, orderBy: { id: "asc" } });
    const attachments: OutboxAttachment[] = [];
    for (const d of docs) {
      const { filename, pdf } = await renderDocumentPdf(d);
      attachments.push({ filename, contentType: "application/pdf", contentBase64: pdf.toString("base64") });
    }
    const list = docs.map((d) => {
      const plate = maskPlate((d.payload as any)?.vehicle?.plate) ?? "";
      return `<li><strong>${escapeHtml(KIND_LABEL[d.kind])}</strong> ${escapeHtml(d.number)}${plate ? ` · ${escapeHtml(plate)}` : ""} — <a href="${escapeHtml(verifyUrlOf(d.token))}">verificar</a></li>`;
    }).join("");
    const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">${escapeHtml(subject)}</h2>
  <p>Olá ${escapeHtml(user.name.split(" ")[0] || user.name)}. ${escapeHtml(intro)}</p>
  <ul>${list}</ul>
  <p style="font-size:13px;color:#6b7280">Os documentos estão em anexo e também na app SentriX, em Documentos. Cada um tem um QR que confirma que é autêntico e não foi alterado. Nenhum destes documentos é uma fatura.</p>
</div>`;
    await outbox.enqueue(userId, null, user.email, subject, html, attachments);
    return "QUEUED";
  },
};
