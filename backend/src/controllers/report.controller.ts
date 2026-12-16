import type { Request, Response } from "express";
import {
  eventLedgerService, ReportNotFoundError, ReportValidationError,
} from "../services/ledger/event-ledger.service";
import { reportPublicKey } from "../lib/report-signing";

function intParam(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

function parseDate(v: unknown): Date | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function handle(res: Response, error: unknown, fallback: string) {
  if (error instanceof ReportNotFoundError) return res.status(404).json({ success: false, message: error.message });
  if (error instanceof ReportValidationError) return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: error.message });
  console.error("[SentriX] Erro no relatório:", error instanceof Error ? error.message : String(error));
  return res.status(500).json({ success: false, message: fallback });
}

export const reportController = {
  async create(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    const from = parseDate((req.body ?? {}).from), to = parseDate((req.body ?? {}).to);
    if (!from || !to) return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "Indique o início e o fim do período." });
    try {
      return res.status(201).json({ success: true, report: await eventLedgerService.createReport(vehicleId, userId, { from, to }) });
    } catch (e) { return handle(res, e, "Não foi possível criar o relatório."); }
  },

  async list(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try { return res.status(200).json({ success: true, reports: await eventLedgerService.listReports(vehicleId, userId) }); }
    catch (e) { return handle(res, e, "Não foi possível obter os relatórios."); }
  },

  async revoke(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    const reportId = intParam(req.params.reportId);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId || !reportId) return res.status(400).json({ success: false, message: "Identificador inválido." });
    try { await eventLedgerService.revokeReport(vehicleId, userId, reportId); return res.status(200).json({ success: true }); }
    catch (e) { return handle(res, e, "Não foi possível retirar o relatório."); }
  },

  // Público: quem tem o link ou o QR.
  async publicGet(req: Request, res: Response) {
    try {
      const r = await eventLedgerService.publicReport(String(req.params.token ?? ""));
      if (r === null) return res.status(404).json({ success: false, message: "Relatório não encontrado." });
      if (r === "REVOKED") return res.status(410).json({ success: false, code: "REVOKED", message: "Este relatório foi retirado pelo dono do veículo." });
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ success: true, ...r });
    } catch (e) { return handle(res, e, "Não foi possível obter o relatório."); }
  },

  publicKey(_req: Request, res: Response) {
    return res.status(200).json({ success: true, algorithm: "Ed25519", ...reportPublicKey() });
  },
};
