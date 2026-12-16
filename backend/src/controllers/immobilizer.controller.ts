
import { publicMessage } from "../lib/public-error";
import { Request, Response } from "express";
import { VehicleService } from "../services/vehicle.service";
import { PinService, PinCheckUnavailableError } from "../services/pin.service";
import { writeAuditSafely } from "../services/audit.service";
import { ValidationError } from "../errors/validation-error";
import {
  immobilizerService,
  ImmobilizerRuleError,
  type ImmobilizerView,
} from "../services/immobilizer/immobilizer.service";

// Imobilizador real (só o arranque). O simulador antigo (immobilizer-simulator.service.ts) fica no código,
// mas já não é usado: o estado vem do dispositivo e as regras de segurança estão no firmware.
type ImmobilizerAction = (vehicleId: number) => Promise<ImmobilizerView>;

export class ImmobilizerController {
  private readonly vehicleService = new VehicleService();

  private readonly pinService = new PinService();


  private async execute(
    req: Request,
    res: Response,
    action: ImmobilizerAction,
  ) {
    const userId = req.user?.userId;
    const vehicleId = Number(req.params.id);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Utilizador não autenticado.",
      });
    }

    if (
      !Number.isInteger(vehicleId) ||
      vehicleId <= 0
    ) {
      return res.status(400).json({
        success: false,
        message: "ID do veículo inválido.",
      });
    }


    try {
      await this.vehicleService.getVehicleById(
        vehicleId,
        userId,
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "";

      if (message.toLowerCase().includes("encontrado")) {
        return res.status(404).json({
          success: false,
          message: "Veículo não encontrado.",
        });
      }

      console.error(
        "Erro ao verificar a propriedade do veículo:",
        error,
      );

      return res.status(500).json({
        success: false,
        message: "Não foi possível verificar o veículo.",
      });
    }


    try {
      const status = await action(vehicleId);

      return res.status(200).json({
        success: true,
        message: status.message,
        immobilizer: status,
      });
    } catch (error) {
      if (error instanceof ImmobilizerRuleError) {
        return res.status(409).json({ success: false, code: error.code, message: error.message });
      }
      console.error("[SentriX] Erro no imobilizador:", error instanceof Error ? error.message : String(error));
      const message = publicMessage(error, "Não foi possível executar o comando.");
      return res.status(500).json({ success: false, message });
    }
  }

  getStatus = (req: Request, res: Response) => {
    return this.execute(
      req,
      res,
      (vehicleId) => immobilizerService.status(vehicleId),
    );
  };

  // Comandos que atuam sobre o veículo exigem o PIN, além da sessão.
  private async verifyPin(req: Request, res: Response, operation: string): Promise<boolean> {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ success: false, message: "Utilizador não autenticado." });
      return false;
    }

    const pin = (req.body ?? {}).pin;

    try {
      await this.pinService.verifyPin(userId, typeof pin === "string" ? pin : "");
      return true;
    } catch (error) {
      if (error instanceof PinCheckUnavailableError) {
        res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
        return false;
      }
      if (error instanceof ValidationError) {
        await writeAuditSafely({
          action: "PIN_CHECK",
          outcome: "REJECTED",
          userId,
          vehicleId: Number(req.params.id) || undefined,
          metadata: { operation },
        });
        res.status(403).json({ success: false, code: "PIN_REJECTED", message: error.message });
        return false;
      }
      throw error;
    }
  }

  requestLock = async (req: Request, res: Response) => {
    if (!(await this.verifyPin(req, res, "IMMOBILIZER_LOCK"))) return;
    return this.execute(
      req,
      res,
      (vehicleId) => immobilizerService.request(vehicleId, true, "OWNER", { source: "USER", userId: req.user?.userId }),
    );
  };

  requestUnlock = async (req: Request, res: Response) => {
    if (!(await this.verifyPin(req, res, "IMMOBILIZER_UNLOCK"))) return;
    return this.execute(
      req,
      res,
      (vehicleId) => immobilizerService.request(vehicleId, false, "OWNER", { source: "USER", userId: req.user?.userId }),
    );
  };

  // A confirmação já não é manual: vem do próprio dispositivo (pedido de modo e eventos do relé).
  confirmCommand = (_req: Request, res: Response) => {
    return res.status(410).json({ success: false, message: "A confirmação do imobilizador vem do dispositivo." });
  };
}

export const immobilizerController =
  new ImmobilizerController();