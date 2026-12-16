import type { Request, Response } from "express";
import { AdminError } from "../services/admin/admin.service";
import { deviceAnomalies } from "../services/device-health/device-anomaly.service";
import { serviceVisits } from "../services/device-health/service-visits.service";

// Fase B — lado do cliente: anomalias físicas do dispositivo e pedido de visita do técnico.
const positiveInt = (raw: unknown) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

function fail(res: Response, error: unknown, where: string) {
  if (error instanceof AdminError) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
  console.error(`[SentriX Anomalias] Erro em ${where}:`, error instanceof Error ? error.message : String(error));
  return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
}

export const deviceHealthController = {
  async status(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.vehicleId);
      if (!id) return res.status(400).json({ success: false, message: "Veículo inválido." });
      res.setHeader("Cache-Control", "private, no-store");
      return res.json({ success: true, ...(await deviceAnomalies.forOwner(req.user!.userId, id)) });
    } catch (error) { return fail(res, error, "status"); }
  },

  // Dias com vaga e os dados para preencher o pedido (morada da instalação e telefone).
  async visitOptions(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.vehicleId);
      if (!id) return res.status(400).json({ success: false, message: "Veículo inválido." });
      res.setHeader("Cache-Control", "private, no-store");
      return res.json({ success: true, ...(await serviceVisits.options(req.user!.userId, id)) });
    } catch (error) { return fail(res, error, "visitOptions"); }
  },

  async requestVisit(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.vehicleId);
      if (!id) return res.status(400).json({ success: false, message: "Veículo inválido." });
      const codes = await deviceAnomalies.openCodes(id);
      return res.status(201).json({ success: true, visit: await serviceVisits.request(req.user!.userId, id, req.body ?? {}, codes) });
    } catch (error) { return fail(res, error, "requestVisit"); }
  },

  async cancelVisit(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      await serviceVisits.cancel(req.user!.userId, id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "cancelVisit"); }
  },
};
