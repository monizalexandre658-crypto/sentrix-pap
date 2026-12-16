import type { Request, Response } from "express";
import { ValidationError } from "../errors/validation-error";
import { writeAuditSafely } from "../services/audit.service";
import { PinCheckUnavailableError, PinService } from "../services/pin.service";
import { AcceptanceError, installationAcceptance } from "../services/documents/installation-acceptance.service";
import { customerDocuments, DocumentAccessError } from "../services/documents/customer-documents.service";
import { publicDocument } from "../services/documents/signed-documents.service";
import { staffPhotos } from "../services/admin/staff-photo.service";

// Circuito sem papel, lado do cliente: confirmar a instalação (PIN), ver e descarregar documentos; e a página
// pública de verificação dos documentos (sem sessão).
const pinService = new PinService();

const positiveInt = (raw: unknown) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

function fail(res: Response, error: unknown, label: string) {
  if (error instanceof AcceptanceError) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
  if (error instanceof DocumentAccessError) return res.status(404).json({ success: false, message: error.message });
  console.error(`[SentriX Documentos] ${label}:`, error instanceof Error ? error.message : "desconhecido");
  return res.status(500).json({ success: false, message: "Ocorreu um erro inesperado. Tente novamente mais tarde." });
}

export const documentsController = {
  async pendingInstallation(req: Request, res: Response) {
    try {
      const vehicleId = positiveInt(req.params.id);
      if (!vehicleId) return res.status(400).json({ success: false, message: "Veículo inválido." });
      return res.json({ success: true, installation: await installationAcceptance.pending(req.user!.userId, vehicleId) });
    } catch (error) { return fail(res, error, "pendingInstallation"); }
  },

  async acceptInstallation(req: Request, res: Response) {
    const userId = req.user!.userId;
    const vehicleId = positiveInt(req.params.id);
    const installationId = positiveInt(req.params.installationId);
    if (!vehicleId || !installationId) return res.status(400).json({ success: false, message: "Pedido inválido." });
    // Confirmar a instalação vale como assinatura: pede o PIN, como as ações sensíveis do veículo.
    try {
      const pin = (req.body ?? {}).pin;
      await pinService.verifyPin(userId, typeof pin === "string" ? pin : "");
    } catch (error) {
      if (error instanceof PinCheckUnavailableError) {
        return res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      }
      if (error instanceof ValidationError) {
        await writeAuditSafely({ action: "PIN_CHECK", outcome: "REJECTED", userId, vehicleId, metadata: { operation: "INSTALLATION_ACCEPT" } });
        return res.status(403).json({ success: false, code: "PIN_REJECTED", message: error.message });
      }
      return fail(res, error, "acceptInstallation/pin");
    }
    try {
      const result = await installationAcceptance.accept(userId, vehicleId, installationId);
      // Os documentos seguem por email (fila de envio); se falhar, ficam na app na mesma.
      let email: "QUEUED" | "NO_EMAIL" | "FAILED" = "FAILED";
      try {
        const ids = await documentIdsOf(result.certificate.number, result.warranty.number);
        email = await customerDocuments.emailDocuments(userId, ids, "Instalação confirmada: certificado e garantia",
          "Obrigado por confirmar a instalação do seu dispositivo SentriX. Seguem o certificado de instalação e o certificado de garantia.");
      } catch (error) {
        console.error("[SentriX Documentos] email da aceitação:", error instanceof Error ? error.message : "desconhecido");
      }
      return res.json({ success: true, ...result, email });
    } catch (error) { return fail(res, error, "acceptInstallation"); }
  },

  // F6.2: foto do técnico, só para o dono do veículo dessa instalação.
  async installerPhoto(req: Request, res: Response) {
    try {
      const vehicleId = positiveInt(req.params.id);
      const installationId = positiveInt(req.params.installationId);
      if (!vehicleId || !installationId) return res.status(400).json({ success: false, message: "Pedido inválido." });
      const installerId = await installationAcceptance.installerOf(req.user!.userId, vehicleId, installationId);
      const photo = installerId ? await staffPhotos.get(installerId) : null;
      if (!photo) return res.status(404).json({ success: false, message: "Sem foto." });
      res.setHeader("Content-Type", photo.mime);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.send(photo.data);
    } catch (error) { return fail(res, error, "installerPhoto"); }
  },

  async list(req: Request, res: Response) {
    try {
      return res.json({ success: true, documents: await customerDocuments.list(req.user!.userId) });
    } catch (error) { return fail(res, error, "listDocuments"); }
  },

  async pdf(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.documentId);
      if (!id) return res.status(400).json({ success: false, message: "Documento inválido." });
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, ...(await customerDocuments.pdf(req.user!.userId, id)) });
    } catch (error) { return fail(res, error, "documentPdf"); }
  },

  async publicVerify(req: Request, res: Response) {
    try {
      const doc = await publicDocument(String(req.params.token ?? ""));
      if (!doc) return res.status(404).json({ success: false, message: "Documento não encontrado." });
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, document: doc });
    } catch (error) { return fail(res, error, "publicVerify"); }
  },
};

async function documentIdsOf(...numbers: string[]): Promise<number[]> {
  const { prisma } = await import("../lib/prisma");
  return (await prisma.signedDocument.findMany({ where: { number: { in: numbers } }, select: { id: true } })).map((d) => d.id);
}
