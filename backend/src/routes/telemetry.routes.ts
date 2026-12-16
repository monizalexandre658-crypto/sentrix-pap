import express, { Router } from "express";
import { deviceAuthMiddleware } from "../middlewares/device-auth.middleware";
import {
  telemetryIpRateLimit,
  telemetryLocationRateLimit,
  telemetryHeartbeatRateLimit,
  telemetrySyncRateLimit,
  telemetrySyncEventsRateLimit,
  telemetryModeRateLimit,
} from "../middlewares/telemetry-rate-limit.middleware";
import * as telemetryController from "../controllers/telemetry.controller";
import { deviceMode } from "../controllers/mode.controller";

const router = Router();

// ── IP rate limit applies to all telemetry routes, before auth ─────────────
router.use(telemetryIpRateLimit);

// ── Heartbeat ─────────────────────────────────────────────────────────────────
// express.json() with default limit (100 KB) — heartbeat payloads are tiny
router.post(
  "/heartbeat",
  express.json(),
  deviceAuthMiddleware,
  telemetryHeartbeatRateLimit,
  telemetryController.heartbeat,
);

// ── Location ──────────────────────────────────────────────────────────────────
router.post(
  "/location",
  express.json(),
  deviceAuthMiddleware,
  telemetryLocationRateLimit,
  telemetryController.location,
);

// ── Sync ──────────────────────────────────────────────────────────────────────
// express.json({ limit: "500kb" }) is applied BEFORE the global app.use(express.json())
// would see this request — this route is mounted on /api/telemetry, so the router-level
// parser handles the body first. The global app.use(express.json()) in app.ts runs
// BEFORE route handlers, so we need to mount the telemetry router BEFORE the global
// express.json() in app.ts. See app.ts for the mounting order.
router.post(
  "/sync",
  express.json({ limit: "500kb" }),
  deviceAuthMiddleware,
  telemetrySyncRateLimit,
  telemetryController.sync,
);

// ── Sync-Events ───────────────────────────────────────────────────────────────
router.post(
  "/sync-events",
  express.json({ limit: "200kb" }),
  deviceAuthMiddleware,
  telemetrySyncEventsRateLimit,
  telemetryController.syncEvents,
);

// ── Modo (motor de modos) ─────────────────────────────────────────────────────
// O dispositivo diz a versão que aplicou e recebe o modo a aplicar.
router.post(
  "/mode",
  express.json(),
  deviceAuthMiddleware,
  telemetryModeRateLimit,
  deviceMode,
);

export default router;
