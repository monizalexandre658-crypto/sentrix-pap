import type { NextFunction, Request, Response } from "express";
import type { rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { getRedis } from "../lib/redis";

// Mesmo padrão dos limites de veículos e telemetria, partilhado: usa o cliente Redis existente (getRedis),
// sem criar outra ligação. O getRedis() só é chamado dentro do sendCommand, nunca ao importar o módulo.
export function redisStore(prefix: string): RedisStore {
  return new RedisStore({
    prefix,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sendCommand: (...args: string[]) => getRedis().call(...(args as [string, ...string[]])) as any,
  });
}

// Falha fechada: se o Redis falhar, o pedido é recusado com 503 em vez de passar sem limite.
export function failClosed(limiter: ReturnType<typeof rateLimit>, label: string) {
  return function (req: Request, res: Response, next: NextFunction): void {
    limiter(req, res, (err?: unknown) => {
      if (err) {
        console.error(`[SentriX] Redis indisponível (${label}):`, err instanceof Error ? err.message : String(err));
        res.status(503).json({
          success: false,
          message: "Serviço temporariamente indisponível. Tente novamente mais tarde.",
        });
        return;
      }
      next();
    });
  };
}
