import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { getRedis } from "../lib/redis";

// Limite de pedidos: 60 por minuto por IP, com armazenamento Redis partilhado.
// Trust proxy está desactivado neste projecto — req.ip é o IP da ligação directa.
const configuredLimit = Number(process.env.VEHICLE_RATE_LIMIT_PER_MIN);

const limiter = rateLimit({
  windowMs: 60 * 1_000,
  limit: Number.isInteger(configuredLimit) && configuredLimit > 0 ? configuredLimit : 60,
  standardHeaders: true,
  legacyHeaders: false,
  // passOnStoreError: false — se o store (Redis) falhar, next(err) é chamado.
  // O wrapper vehicleRateLimit abaixo converte esse erro em HTTP 503.
  passOnStoreError: false,
  store: new RedisStore({
    // getRedis() é chamado dentro do sendCommand (não no carregamento do módulo),
    // portanto a ausência de REDIS_URL não bloqueia a importação de app.
    // O RedisStore envolve sendCommand numa função async, por isso uma excepção
    // síncrona de getRedis() é convertida em Promise rejeitada e tratada
    // correctamente por passOnStoreError: false → next(err) → 503.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sendCommand: (...args: string[]) =>
      getRedis().call(...(args as [string, ...string[]])) as any,
  }),
  message: {
    success: false,
    message: "Demasiados pedidos. Tente novamente mais tarde.",
  },
});

// Wrapper fail-closed: se o store Redis falhar, devolve HTTP 503.
// Comportamento:
//   - Pedido dentro do limite → next() (rota continua normalmente).
//   - Pedido acima do limite → 429 (enviado directamente pelo limiter).
//   - Falha do store Redis → 503 (tratado aqui, não chega ao handler global).
export function vehicleRateLimit(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  limiter(req, res, (err?: unknown) => {
    if (err) {
      console.error(
        "[SentriX] Store Redis indisponível para rate limiting:",
        err instanceof Error ? err.message : String(err),
      );
      res.status(503).json({
        success: false,
        message:
          "Serviço temporariamente indisponível. Tente novamente mais tarde.",
      });
      return;
    }
    next();
  });
}
