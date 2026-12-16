// "Ninguém fica para trás" (rotas do dono) e registo do telemóvel para notificações push.
//
// Desligar a proteção pede o PIN. Com o PIN de coação a resposta parece normal, mas a proteção continua ligada
// e o alerta silencioso sai para os guardiões (como nas outras operações protegidas).

import type { Request, Response } from "express";
import { ValidationError } from "../errors/validation-error";
import { PinService, PinCheckUnavailableError } from "../services/pin.service";
import { writeAuditSafely } from "../services/audit.service";
import { alertEscalationService } from "../services/phonekey/alert-escalation.service";
import {
  occupantAlertService, parseOwnerOutcome, OccupantAlertNotFoundError,
} from "../services/occupant/occupant-alert.service";
import { pushService, PushTokenValidationError } from "../services/push/push.service";
import { loadVapid } from "../services/push/web-push";

const pinService = new PinService();

function intParam(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

function fail(res: Response, err: unknown, message: string) {
  console.error("[SentriX] Erro:", err instanceof Error ? err.message : String(err));
  return res.status(500).json({ success: false, message });
}

export const occupantController = {
  async getProtection(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try {
      const p = await occupantAlertService.getProtection(userId, vehicleId);
      if (!p) return res.status(404).json({ success: false, message: "Veículo não encontrado." });
      return res.status(200).json({ success: true, protection: p });
    } catch (e) { return fail(res, e, "Não foi possível obter a proteção."); }
  },

  async setProtection(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    const enabled = (req.body ?? {}).enabled;
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "Indique se a proteção fica ligada (enabled)." });
    }
    try {
      const current = await occupantAlertService.getProtection(userId, vehicleId);
      if (!current) return res.status(404).json({ success: false, message: "Veículo não encontrado." });

      if (!enabled) {
        // Desligar uma proteção de vida pede o PIN.
        const pin = (req.body ?? {}).pin;
        if (await pinService.isDuressPin(userId, pin)) {
          try { await alertEscalationService.triggerDuress(vehicleId, userId, "OCCUPANT_PROTECTION_OFF"); }
          catch (err) { console.error("[SentriX] Alerta de coação falhou:", err instanceof Error ? err.message : String(err)); }
          return res.status(200).json({ success: true, protection: { enabled: false, changedAt: new Date().toISOString() } });
        }
        try {
          await pinService.verifyPin(userId, typeof pin === "string" ? pin : "");
        } catch (pinError) {
          if (pinError instanceof PinCheckUnavailableError) {
            return res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
          }
          if (pinError instanceof ValidationError) {
            await writeAuditSafely({ action: "PIN_CHECK", outcome: "REJECTED", userId, vehicleId, metadata: { operation: "OCCUPANT_PROTECTION_OFF" } });
            return res.status(403).json({ success: false, code: "PIN_REJECTED", message: pinError.message });
          }
          throw pinError;
        }
      }
      await occupantAlertService.setProtection(userId, vehicleId, enabled);
      return res.status(200).json({ success: true, protection: await occupantAlertService.getProtection(userId, vehicleId) });
    } catch (e) { return fail(res, e, "Não foi possível alterar a proteção."); }
  },

  async active(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try { return res.status(200).json({ success: true, alert: await occupantAlertService.active(userId, vehicleId) }); }
    catch (e) { return fail(res, e, "Não foi possível obter o alerta."); }
  },

  async history(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try { return res.status(200).json({ success: true, alerts: await occupantAlertService.history(userId, vehicleId) }); }
    catch (e) { return fail(res, e, "Não foi possível obter o histórico."); }
  },

  async respond(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    const alertId = intParam(req.params.alertId);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId || !alertId) return res.status(400).json({ success: false, message: "Identificador inválido." });
    const outcome = parseOwnerOutcome((req.body ?? {}).outcome);
    if (!outcome) {
      return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "Resposta inválida: use RESCUED ou FALSE_ALARM." });
    }
    try {
      await occupantAlertService.respond(userId, vehicleId, alertId, outcome);
      return res.status(200).json({ success: true });
    } catch (e) {
      if (e instanceof OccupantAlertNotFoundError) return res.status(404).json({ success: false, message: e.message });
      return fail(res, e, "Não foi possível registar a resposta.");
    }
  },
};

export const pushController = {
  /** Chave pública VAPID para o browser subscrever (pública por natureza). null = Web Push desligado neste servidor. */
  webKey(_req: Request, res: Response) {
    return res.status(200).json({ success: true, publicKey: loadVapid()?.keys.publicKey ?? null });
  },

  async register(req: Request, res: Response) {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    try {
      const body = req.body ?? {};
      await pushService.register(userId, body.token, body.platform);
      return res.status(200).json({ success: true, enabled: pushService.isEnabled(body.platform === "web" ? "web" : "android") });
    } catch (e) {
      if (e instanceof PushTokenValidationError) return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: e.message });
      return fail(res, e, "Não foi possível registar as notificações.");
    }
  },

  async remove(req: Request, res: Response) {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    try {
      await pushService.remove(userId, (req.body ?? {}).token, (req.body ?? {}).platform);
      return res.status(200).json({ success: true });
    } catch (e) {
      if (e instanceof PushTokenValidationError) return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: e.message });
      return fail(res, e, "Não foi possível remover as notificações.");
    }
  },
};
