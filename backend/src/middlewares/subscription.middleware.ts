import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { subscriptions } from "../services/subscription/subscription.service";

// Anuidade em atraso para lá da tolerância: histórico e relatórios novos limitados. Só responde ao dono (os outros
// seguem para o controlador, que os recusa). Se a verificação falhar, deixa passar: nunca bloqueia por erro nosso.
export function requireSubscription(param: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const vehicleId = Number(req.params[param]);
    if (!Number.isInteger(vehicleId) || vehicleId <= 0 || vehicleId > 2_147_483_647 || !req.user) return next();
    try {
      const owner = await prisma.vehicle.count({ where: { id: vehicleId, userId: req.user.userId } });
      if (owner && (await subscriptions.isLimited(vehicleId))) {
        return res.status(402).json({
          success: false, code: "SUBSCRIPTION_LIMITED",
          message: "A anuidade deste veículo terminou. Renove-a em Documentos para voltar a ver o histórico e criar relatórios. A localização atual, o alerta de roubo e o SOS continuam ativos.",
        });
      }
    } catch (error) {
      console.error("[SentriX Anuidades] verificação:", error instanceof Error ? error.message : "desconhecido");
    }
    return next();
  };
}
