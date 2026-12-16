import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { getRedis } from "../lib/redis";

function makeStore(prefix: string) {
  return new RedisStore({
    prefix,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sendCommand: (...args: string[]) =>
      getRedis().call(...(args as [string, ...string[]])) as any,
  });
}

function wrapFailClosed(
  limiter: ReturnType<typeof rateLimit>,
  label: string,
) {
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

// Level 1: per-IP, pre-authentication — 200 req/min (provisional)
const ipLimiter = rateLimit({
  windowMs: 60 * 1_000,
  limit: 200,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  // IPv6 normalization handled by Express (trust proxy); disable the
  // express-rate-limit IPv6 helper warning — req.ip is already normalised.
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => req.ip ?? "unknown",
  store: makeStore("telemetry_ip:"),
  message: { success: false, message: "Demasiados pedidos. Tente novamente mais tarde." },
});

export const telemetryIpRateLimit = wrapFailClosed(ipLimiter, "ip");

// Level 2: per-device-serial, post-authentication (provisional limits)
// Key is req.device.serial — injected by deviceAuthMiddleware, not from request body

const locationLimiter = rateLimit({
  windowMs: 60 * 1_000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => req.device?.serial ?? "unknown",
  store: makeStore("telemetry_loc:"),
  message: { success: false, message: "Demasiados pedidos. Tente novamente mais tarde." },
});

const heartbeatLimiter = rateLimit({
  windowMs: 60 * 1_000,
  limit: 6,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => req.device?.serial ?? "unknown",
  store: makeStore("telemetry_hb:"),
  message: { success: false, message: "Demasiados pedidos. Tente novamente mais tarde." },
});

const syncLimiter = rateLimit({
  windowMs: 60 * 1_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => req.device?.serial ?? "unknown",
  store: makeStore("telemetry_sync:"),
  message: { success: false, message: "Demasiados pedidos. Tente novamente mais tarde." },
});

const syncEventsLimiter = rateLimit({
  windowMs: 60 * 1_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => req.device?.serial ?? "unknown",
  store: makeStore("telemetry_sync_events:"),
  message: { success: false, message: "Demasiados pedidos. Tente novamente mais tarde." },
});

// Pedido do modo (motor de modos): o dispositivo pergunta a cada ~5 min; 6 por minuto chega para novas tentativas.
const modeLimiter = rateLimit({
  windowMs: 60 * 1_000,
  limit: 6,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: false,
  keyGenerator: (req) => req.device?.serial ?? "unknown",
  store: makeStore("telemetry_mode:"),
  message: { success: false, message: "Demasiados pedidos. Tente novamente mais tarde." },
});

export const telemetryLocationRateLimit = wrapFailClosed(locationLimiter, "location");
export const telemetryHeartbeatRateLimit = wrapFailClosed(heartbeatLimiter, "heartbeat");
export const telemetrySyncRateLimit = wrapFailClosed(syncLimiter, "sync");
export const telemetrySyncEventsRateLimit = wrapFailClosed(syncEventsLimiter, "sync-events");
export const telemetryModeRateLimit = wrapFailClosed(modeLimiter, "mode");
