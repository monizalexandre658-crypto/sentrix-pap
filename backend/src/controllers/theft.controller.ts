import { Request, Response } from "express";
import { ValidationError } from "../errors/validation-error";
import { PinService, PinCheckUnavailableError } from "../services/pin.service";
import { writeAuditSafely } from "../services/audit.service";
import {
  emergencyReportService,
  ReportVehicleNotFoundError,
} from "../services/report/emergency-report.service";
import {
  TheftNotActiveError,
  TheftVehicleNotFoundError,
  theftDeclarationService,
} from "../services/theft/theft-declaration.service";
import { ShareError, theftShareService } from "../services/report/theft-share.service";

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

// As mensagens são deliberadamente limitadas ao que o sistema fez de facto.
const DECLARED_NOTICE =
  "Declaração registada no SentriX. As autoridades não foram contactadas por este sistema: contacte-as diretamente.";

const pinService = new PinService();

// O relatório é um complemento: uma falha ao criá-lo nunca pode anular a declaração já registada.
async function reportForDeclaration(vehicleId: number, userId: number, created: boolean) {
  try {
    return await emergencyReportService.generate("THEFT", vehicleId, userId, { send: created });
  } catch (error) {
    console.error("[SentriX] Não foi possível gerar o relatório de roubo:", error instanceof Error ? error.name : "desconhecido");
    return null;
  }
}

function parseVehicleId(req: Request): number | null {
  const vehicleId = Number(req.params.id);
  return Number.isInteger(vehicleId) && vehicleId > 0 ? vehicleId : null;
}

function handleError(res: Response, error: unknown, fallback: string) {
  if (error instanceof TheftVehicleNotFoundError) {
    return res.status(404).json({ success: false, message: error.message });
  }
  if (error instanceof TheftNotActiveError) {
    return res.status(409).json({ success: false, code: "THEFT_NOT_ACTIVE", message: error.message });
  }
  console.error("[SentriX] Erro na declaração de roubo:", error instanceof Error ? error.message : String(error));
  return res.status(500).json({ success: false, message: fallback });
}

export const theftController = {
  async getStatus(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = parseVehicleId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });

    try {
      const status = await theftDeclarationService.getStatus(vehicleId, userId);
      return res.status(200).json({ success: true, ...status });
    } catch (error) {
      return handleError(res, error, "Não foi possível obter o estado da declaração.");
    }
  },

  async createReport(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = parseVehicleId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });

    const { kind } = (req.body ?? {}) as { kind?: unknown };
    if (kind !== "SOS" && kind !== "THEFT") {
      return res.status(400).json({ success: false, message: "Tipo de relatório inválido." });
    }

    try {
      if (kind === "SOS") {
        const report = await emergencyReportService.generate("SOS", vehicleId, userId, { send: true });
        return res.status(201).json({ success: true, report });
      }

      // O email do roubo sai ao declarar; aqui só se consulta o relatório de uma declaração ativa.
      const status = await theftDeclarationService.getStatus(vehicleId, userId);
      if (!status.active) throw new TheftNotActiveError();
      const report = await emergencyReportService.generate("THEFT", vehicleId, userId, { send: false });
      return res.status(200).json({ success: true, report });
    } catch (error) {
      if (error instanceof ReportVehicleNotFoundError) {
        return res.status(404).json({ success: false, message: error.message });
      }
      return handleError(res, error, "Não foi possível criar o relatório.");
    }
  },

  // POST /api/vehicles/:id/theft-report/share: os dois relatórios em PDF, por email, ao contacto de emergência.
  async shareReport(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = parseVehicleId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try {
      const result = await theftShareService.share(vehicleId, userId);
      return res.status(result.status === "QUEUED" ? 202 : 200).json({ success: true, ...result });
    } catch (error) {
      if (error instanceof ShareError) {
        const status = error.code === "NOT_FOUND" ? 404 : 409;
        return res.status(status).json({ success: false, code: error.code, message: error.message });
      }
      return handleError(res, error, "Não foi possível enviar os relatórios.");
    }
  },

  async declare(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = parseVehicleId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });

    const { confirmed, idempotencyKey } = (req.body ?? {}) as { confirmed?: unknown; idempotencyKey?: unknown };

    if (confirmed !== true) {
      return res.status(400).json({ success: false, message: "A declaração de roubo tem de ser confirmada." });
    }
    if (typeof idempotencyKey !== "string" || !IDEMPOTENCY_KEY_REGEX.test(idempotencyKey)) {
      return res.status(400).json({ success: false, message: "Chave de idempotência inválida." });
    }

    try {
      const result = await theftDeclarationService.declare(vehicleId, userId, idempotencyKey);
      const report = await reportForDeclaration(vehicleId, userId, result.created);
      return res.status(result.created ? 201 : 200).json({
        success: true,
        ...result,
        report,
        notice: DECLARED_NOTICE,
      });
    } catch (error) {
      return handleError(res, error, "Não foi possível registar a declaração. Verifique o estado antes de repetir.");
    }
  },

  async clear(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = parseVehicleId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });

    const pin = (req.body ?? {}).pin;

    try {
      // Confirma a propriedade antes do PIN: uma tentativa em veículo alheio não pode gastar tentativas.
      await theftDeclarationService.getStatus(vehicleId, userId);

      try {
        await pinService.verifyPin(userId, typeof pin === "string" ? pin : "");
      } catch (pinError) {
        if (pinError instanceof PinCheckUnavailableError) {
          return res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
        }
        if (pinError instanceof ValidationError) {
          await writeAuditSafely({
            action: "PIN_CHECK",
            outcome: "REJECTED",
            userId,
            vehicleId,
            metadata: { operation: "THEFT_CLEAR" },
          });
          return res.status(403).json({ success: false, code: "PIN_REJECTED", message: pinError.message });
        }
        throw pinError;
      }

      const result = await theftDeclarationService.clear(vehicleId, userId);
      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      return handleError(res, error, "Não foi possível terminar a declaração.");
    }
  },
};
