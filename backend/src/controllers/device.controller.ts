import { Request, Response } from "express";
import { DeviceClaimError } from "../errors/device-claim-error";
import { ValidationError } from "../errors/validation-error";
import { deviceClaimService } from "../services/device-claim.service";
import { parseClaimCredentials } from "../services/vehicle/vehicle-input";

export async function validateDeviceClaim(req: Request, res: Response) {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ success: false, message: "Não autenticado." });
    }

    const { serial, claimCode } = parseClaimCredentials(req.body ?? {});
    await deviceClaimService.validate(userId, serial, claimCode);

    return res.status(200).json({ success: true, device: { serial } });
  } catch (error: unknown) {
    if (error instanceof ValidationError) {
      return res.status(400).json({ success: false, message: error.message });
    }
    if (error instanceof DeviceClaimError) {
      return res.status(error.status).json({ success: false, code: error.code, message: error.message });
    }
    console.error("Erro ao validar dispositivo:", error instanceof Error ? error.message : String(error));
    return res.status(500).json({ success: false, message: "Erro interno ao validar dispositivo." });
  }
}
