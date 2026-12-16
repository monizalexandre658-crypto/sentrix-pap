import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { getRedis } from "../lib/redis";

export const ocrRateLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Demasiados pedidos de verificação. Tente novamente mais tarde.",
  },
});

// Limite por conta, partilhado entre instâncias, para a leitura de documentos antes do registo.
const extractionLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: () => Number(process.env.OCR_EXTRACT_RATE_LIMIT ?? 20),
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => `user:${req.user?.userId ?? req.ip ?? "unknown"}`,
  store: new RedisStore({
    prefix: "ocr_extract:",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sendCommand: (...args: string[]) =>
      getRedis().call(...(args as [string, ...string[]])) as any,
  }),
  message: {
    success: false,
    code: "OCR_RATE_LIMITED",
    message: "Demasiadas leituras de documentos. Tente novamente dentro de alguns minutos ou preencha os dados manualmente.",
  },
});

export function documentExtractionRateLimit(req: Request, res: Response, next: NextFunction): void {
  extractionLimiter(req, res, (err?: unknown) => {
    if (err) {
      console.error(
        "[SentriX] Redis indisponível (leitura de documentos):",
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
