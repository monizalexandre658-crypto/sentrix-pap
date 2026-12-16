import type { Request, Response } from "express";
import { ValidationError } from "../errors/validation-error";
import { PinService, PinCheckUnavailableError } from "../services/pin.service";
import { alertEscalationService } from "../services/phonekey/alert-escalation.service";
import { phoneKeyService } from "../services/phonekey/phone-key.service";
import { writeAuditSafely } from "../services/audit.service";
import {
  ModeTheftActiveError,
  ModeVehicleNotFoundError,
  requiresPin,
  validateModeRequest,
  vehicleModeService,
} from "../services/mode/vehicle-mode.service";
import { immobilizerService } from "../services/immobilizer/immobilizer.service";

const pinService = new PinService();

function parseVehicleId(req: Request): number | null {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function handleError(res: Response, error: unknown, fallback: string) {
  if (error instanceof ModeVehicleNotFoundError) return res.status(404).json({ success: false, message: error.message });
  if (error instanceof ModeTheftActiveError) return res.status(409).json({ success: false, code: "THEFT_ACTIVE", message: error.message });
  console.error("[SentriX] Erro no modo do veículo:", error instanceof Error ? error.message : String(error));
  return res.status(500).json({ success: false, message: fallback });
}

export const modeController = {
  async get(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = parseVehicleId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try {
      return res.status(200).json({ success: true, ...(await vehicleModeService.get(vehicleId, userId)) });
    } catch (error) {
      return handleError(res, error, "Não foi possível obter o modo do veículo.");
    }
  },

  async set(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = parseVehicleId(req);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });

    const parsed = validateModeRequest(req.body);
    if (!parsed.ok) return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: parsed.message });

    try {
      // Propriedade antes do PIN: uma tentativa num veículo alheio não pode gastar tentativas.
      await vehicleModeService.get(vehicleId, userId);

      let duress = false;
      if (requiresPin(parsed.data.mode)) {
        const pin = (req.body ?? {}).pin;
        // PIN de coação: responde como se fosse o PIN normal; o alerta silencioso sai depois da mudança.
        duress = await pinService.isDuressPin(userId, pin);
        if (!duress) try {
          await pinService.verifyPin(userId, typeof pin === "string" ? pin : "");
        } catch (pinError) {
          if (pinError instanceof PinCheckUnavailableError) {
            return res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
          }
          if (pinError instanceof ValidationError) {
            await writeAuditSafely({
              action: "PIN_CHECK", outcome: "REJECTED", userId, vehicleId,
              metadata: { operation: "MODE_CHANGE", to: parsed.data.mode },
            });
            return res.status(403).json({ success: false, code: "PIN_REJECTED", message: pinError.message });
          }
          throw pinError;
        }
      }

      const result = await vehicleModeService.set(vehicleId, userId, parsed.data);
      if (duress) {
        // Nunca pode falhar o pedido: uma resposta de erro denunciaria o alerta a quem está a ver o ecrã.
        try { await alertEscalationService.triggerDuress(vehicleId, userId, `MODE_${parsed.data.mode}`); }
        catch (err) { console.error("[SentriX] Alerta de coação falhou:", err instanceof Error ? err.message : String(err)); }
      }
      return res.status(200).json({ success: true, changed: result.changed, ...result.view });
    } catch (error) {
      return handleError(res, error, "Não foi possível mudar o modo do veículo.");
    }
  },
};

// ── Dispositivo: POST /api/telemetry/mode { appliedVersion? } ────────────────

export async function deviceMode(req: Request, res: Response): Promise<void> {
  const device = req.device!;
  const raw = (req.body ?? {}).appliedVersion;
  let appliedVersion: number | undefined;
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 2_147_483_647) {
      res.status(422).json({ success: false, code: "VALIDATION_ERROR", message: "appliedVersion deve ser um inteiro >= 0." });
      return;
    }
    appliedVersion = raw;
  }
  try {
    const view = await vehicleModeService.forDevice(device.vehicleId, appliedVersion);
    // Telemóveis autorizados como chave (lista completa: o dispositivo substitui a que tem).
    const phoneKeys = await phoneKeyService.forDevice(device.vehicleId);
    // Imobilizador: o dispositivo diz que versão aplicou e se o relé está bloqueado; recebe o pedido em vigor.
    const body = req.body ?? {};
    const immobApplied = Number.isInteger(body.immobAppliedVersion) && body.immobAppliedVersion >= 0 ? body.immobAppliedVersion as number : undefined;
    const immobLocked = typeof body.immobLocked === "boolean" ? body.immobLocked : undefined;
    await immobilizerService.deviceReport(device.vehicleId, { appliedVersion: immobApplied, locked: immobLocked });
    const immobilizer = await immobilizerService.forDevice(device.vehicleId);
    res.status(200).json({ serverTimestamp: new Date().toISOString(), ...view, phoneKeys, immobilizer });
  } catch (error) {
    console.error("[SentriX] Erro no pedido de modo do dispositivo:", error instanceof Error ? error.message : String(error));
    res.status(500).json({ success: false, message: "Erro interno." });
  }
}
