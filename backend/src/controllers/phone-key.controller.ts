// Telemóveis-chave, PIN de coação, guardiões e cadeia de avisos (rotas do dono).
//
// Registar ou revogar um telemóvel pede o PIN. O PIN de coação também é aceite nestas operações: a operação
// acontece (quem obrigou o dono vê-a funcionar) e o alerta silencioso sai para os guardiões.

import type { Request, Response } from "express";
import { ValidationError } from "../errors/validation-error";
import {
  PinService, PinCheckUnavailableError, PinRejectedError, PinChangedConcurrentlyError,
} from "../services/pin.service";
import { writeAuditSafely } from "../services/audit.service";
import {
  phoneKeyService, validateLabel,
  PhoneKeyLimitError, PhoneKeyNotFoundError, PhoneKeyValidationError, PhoneKeyVehicleNotFoundError,
} from "../services/phonekey/phone-key.service";
import {
  guardianService, validateGuardian, GuardianNotFoundError, GuardianValidationError,
} from "../services/phonekey/guardian.service";
import { alertEscalationService, DuressNotActiveError } from "../services/phonekey/alert-escalation.service";

const pinService = new PinService();

function intParam(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

function handle(res: Response, error: unknown, fallback: string) {
  if (error instanceof PhoneKeyVehicleNotFoundError || error instanceof PhoneKeyNotFoundError || error instanceof GuardianNotFoundError) {
    return res.status(404).json({ success: false, message: error.message });
  }
  if (error instanceof PhoneKeyValidationError || error instanceof GuardianValidationError) {
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: error.message });
  }
  if (error instanceof PhoneKeyLimitError) return res.status(409).json({ success: false, code: "LIMIT", message: error.message });
  if (error instanceof DuressNotActiveError) return res.status(409).json({ success: false, code: "DURESS_NOT_ACTIVE", message: error.message });
  console.error("[SentriX] Erro:", error instanceof Error ? error.message : String(error));
  return res.status(500).json({ success: false, message: fallback });
}

/**
 * Verifica o PIN (ou deteta o de coação). Devolve "OK", "DURESS", ou null depois de responder com o erro.
 */
async function checkPin(req: Request, res: Response, userId: number, vehicleId: number, operation: string, allowDuress: boolean): Promise<"OK" | "DURESS" | null> {
  const pin = (req.body ?? {}).pin;
  if (allowDuress && await pinService.isDuressPin(userId, pin)) return "DURESS";
  try {
    await pinService.verifyPin(userId, typeof pin === "string" ? pin : "");
    return "OK";
  } catch (pinError) {
    if (pinError instanceof PinCheckUnavailableError) {
      res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      return null;
    }
    if (pinError instanceof ValidationError) {
      await writeAuditSafely({ action: "PIN_CHECK", outcome: "REJECTED", userId, vehicleId, metadata: { operation } });
      res.status(403).json({ success: false, code: "PIN_REJECTED", message: pinError.message });
      return null;
    }
    throw pinError;
  }
}

async function silentDuress(vehicleId: number, userId: number, operation: string): Promise<void> {
  try { await alertEscalationService.triggerDuress(vehicleId, userId, operation); }
  catch (err) { console.error("[SentriX] Alerta de coação falhou:", err instanceof Error ? err.message : String(err)); }
}

export const phoneKeyController = {
  async list(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try { return res.status(200).json({ success: true, phoneKeys: await phoneKeyService.list(vehicleId, userId) }); }
    catch (e) { return handle(res, e, "Não foi possível obter os telemóveis."); }
  },

  async register(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try {
      const label = validateLabel((req.body ?? {}).label);
      await phoneKeyService.assertOwned(vehicleId, userId);           // propriedade antes do PIN
      const pin = await checkPin(req, res, userId, vehicleId, "PHONE_KEY_REGISTER", true);
      if (!pin) return;
      const reg = await phoneKeyService.register(vehicleId, userId, label);
      if (pin === "DURESS") await silentDuress(vehicleId, userId, "PHONE_KEY_REGISTER");
      return res.status(201).json({ success: true, phoneKey: reg });
    } catch (e) { return handle(res, e, "Não foi possível registar o telemóvel."); }
  },

  async revoke(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    const keyId = intParam(req.params.keyId);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId || !keyId) return res.status(400).json({ success: false, message: "Identificador inválido." });
    const reason = (req.body ?? {}).stolen === true ? "STOLEN" : "REVOKED";
    try {
      await phoneKeyService.assertOwned(vehicleId, userId);
      const pin = await checkPin(req, res, userId, vehicleId, "PHONE_KEY_REVOKE", true);
      if (!pin) return;
      const key = await phoneKeyService.revoke(vehicleId, userId, keyId, reason);
      if (pin === "DURESS") await silentDuress(vehicleId, userId, "PHONE_KEY_REVOKE");
      return res.status(200).json({ success: true, phoneKey: key });
    } catch (e) { return handle(res, e, "Não foi possível revogar o telemóvel."); }
  },

  /** Termina o alerta de coação. Só com o PIN normal (o de coação aqui não faz nada de especial). */
  async clearDuress(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try {
      await phoneKeyService.assertOwned(vehicleId, userId);
      const pin = await checkPin(req, res, userId, vehicleId, "DURESS_CLEAR", false);
      if (!pin) return;
      await alertEscalationService.clearDuress(vehicleId, userId);
      return res.status(200).json({ success: true });
    } catch (e) { return handle(res, e, "Não foi possível terminar o alerta."); }
  },

  async pendingAlerts(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId) return res.status(400).json({ success: false, message: "ID do veículo inválido." });
    try {
      await phoneKeyService.assertOwned(vehicleId, userId);
      return res.status(200).json({ success: true, alerts: await alertEscalationService.pending(userId, vehicleId) });
    } catch (e) { return handle(res, e, "Não foi possível obter os alertas."); }
  },

  async ackAlert(req: Request, res: Response) {
    const userId = req.user?.userId;
    const vehicleId = intParam(req.params.id);
    const alertId = intParam(req.params.alertId);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!vehicleId || !alertId) return res.status(400).json({ success: false, message: "Identificador inválido." });
    try {
      const ok = await alertEscalationService.acknowledge(userId, vehicleId, alertId);
      if (!ok) return res.status(404).json({ success: false, message: "Alerta não encontrado." });
      return res.status(200).json({ success: true });
    } catch (e) { return handle(res, e, "Não foi possível confirmar o alerta."); }
  },
};

export const securityController = {
  async listGuardians(req: Request, res: Response) {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    try { return res.status(200).json({ success: true, guardians: await guardianService.list(userId) }); }
    catch (e) { return handle(res, e, "Não foi possível obter os guardiões."); }
  },

  async addGuardian(req: Request, res: Response) {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    try {
      const g = await guardianService.add(userId, validateGuardian(req.body));
      return res.status(201).json({ success: true, guardian: g });
    } catch (e) { return handle(res, e, "Não foi possível acrescentar o guardião."); }
  },

  async removeGuardian(req: Request, res: Response) {
    const userId = req.user?.userId;
    const id = intParam(req.params.guardianId);
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    if (!id) return res.status(400).json({ success: false, message: "Identificador inválido." });
    try { await guardianService.remove(userId, id); return res.status(200).json({ success: true }); }
    catch (e) { return handle(res, e, "Não foi possível remover o guardião."); }
  },

  async duressStatus(req: Request, res: Response) {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    return res.status(200).json({ success: true, configured: await pinService.hasDuressPin(userId) });
  },

  async setDuressPin(req: Request, res: Response) {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ success: false, message: "Não autenticado." });
    const { currentPin, duressPin } = req.body ?? {};
    try {
      await pinService.setDuressPin(userId, currentPin, duressPin);
      await writeAuditSafely({ action: "DURESS_PIN_SET", outcome: "OK", userId });
      return res.status(200).json({ success: true, message: "PIN de coação definido." });
    } catch (error) {
      if (error instanceof PinRejectedError) {
        await writeAuditSafely({ action: "DURESS_PIN_SET", outcome: "REJECTED", userId });
        return res.status(403).json({ success: false, code: "PIN_REJECTED", message: error.message });
      }
      if (error instanceof PinCheckUnavailableError) {
        return res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      }
      if (error instanceof PinChangedConcurrentlyError) {
        return res.status(409).json({ success: false, code: "PIN_CHANGED_CONCURRENTLY", message: error.message });
      }
      if (error instanceof ValidationError) return res.status(400).json({ success: false, message: error.message });
      console.error("[SentriX] Erro no PIN de coação:", error instanceof Error ? error.message : String(error));
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  },
};
