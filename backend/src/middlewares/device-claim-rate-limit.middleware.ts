import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { getRedis } from "../lib/redis";

// Conta só as respostas 403, por utilizador: um erro de preenchimento não é uma tentativa de adivinhar o código.
// Não há bloqueio por dispositivo de propósito: permitiria a quem conhece um número de série
// impedir o verdadeiro dono de associar o seu aparelho.
const limiter = rateLimit({
  windowMs: 15 * 60 * 1_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 403,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => `user:${req.user?.userId ?? req.ip ?? "unknown"}`,
  store: new RedisStore({
    prefix: "device_claim:",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sendCommand: (...args: string[]) =>
      getRedis().call(...(args as [string, ...string[]])) as any,
  }),
  message: {
    success: false,
    code: "CLAIM_RATE_LIMITED",
    message: "Demasiadas tentativas de associação. Tente novamente dentro de alguns minutos.",
  },
});

export function deviceClaimRateLimit(req: Request, res: Response, next: NextFunction): void {
  limiter(req, res, (err?: unknown) => {
    if (err) {
      console.error(
        "[SentriX] Redis indisponível (associação de dispositivos):",
        err instanceof Error ? err.message : String(err),
      );
      res.status(503).json({
        success: false,
        message: "Serviço temporariamente indisponível. Tente novamente mais tarde.",
      });
      return;
    }
    next();
  });
}
