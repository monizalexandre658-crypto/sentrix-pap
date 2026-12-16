
import express, { NextFunction, Request, Response } from "express";
import cors from "cors";

import authRoutes from "./routes/auth.routes";
import vehicleRoutes from "./routes/vehicle.routes";
import pushRoutes from "./routes/push.routes";
import securityRoutes from "./routes/security.routes";
import publicRoutes from "./routes/public.routes";
import vehicleDocumentRoutes from "./routes/vehicle-document.routes";
import vehicleLocationRoutes from "./routes/vehicle-location.routes";
import telemetryRoutes from "./routes/telemetry.routes";
import webhookRoutes from "./routes/webhook.routes";
import deviceRoutes from "./routes/device.routes";
import assistantRoutes from "./routes/assistant.routes";
import deviceHealthRoutes from "./routes/device-health.routes";
import adminRoutes from "./routes/admin.routes";
import installerRoutes from "./routes/installer.routes";
import routeGuardRoutes from "./routes/routeguard.routes";
import documentsRoutes from "./routes/documents.routes";
import bookingsRoutes from "./routes/bookings.routes";
import { ValidationError } from "./errors/validation-error";

const app = express();

// Atrás de um proxy HTTPS (Caddy na publicação) o IP real do cliente chega em X-Forwarded-For. Sem isto,
// todos os pedidos parecem vir do proxy e os limites por IP (login, recuperação, telemetria) ficam partilhados.
// TRUST_PROXY = número de proxies à frente do backend (normalmente 1). Vazio = não confiar (desenvolvimento).
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy !== undefined && trustProxy !== "") {
  const hops = Number(trustProxy);
  if (!Number.isInteger(hops) || hops < 0 || hops > 5) {
    throw new Error("TRUST_PROXY inválido: use o número de proxies à frente do backend (0 a 5).");
  }
  app.set("trust proxy", hops);
}

app.disable("x-powered-by");

// Headers de segurança ao nível da app (defesa em profundidade; sem dependências novas).
// Em produção o Caddy é o limite TLS e trata de HSTS/CSP do site; aqui garantimos o mínimo
// também nas respostas da API, incluindo quando o backend é contactado sem o proxy à frente.
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

// Origens do browser autorizadas: o site da app (CORS_ORIGIN) e, se existir, o da administração (ADMIN_ORIGIN).
const allowedOrigins = [process.env.CORS_ORIGIN || "http://localhost:5173", process.env.ADMIN_ORIGIN]
  .filter((o): o is string => Boolean(o && o.trim()))
  .map((o) => o.trim());
app.use(
  cors({
    origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
  }),
);

app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "SentriX API está online",
  });
});

// Telemetry routes are mounted BEFORE the global express.json() so that
// /api/telemetry/sync can apply its own express.json({ limit: "500kb" })
// without the global 100 KB limit rejecting large sync payloads first.
app.use("/api/telemetry", telemetryRoutes);

// Webhook route MUST be mounted before express.json().
// express.raw() consumes the body stream and sets req.body to a Buffer.
// If express.json() ran first it would parse the body and req.body would be
// a JS object — Buffer.isBuffer(req.body) would return false and the handler
// would reject every request with 400.
//
// Definitive public URL: POST /api/webhooks/delivery?token=<WEBHOOK_SECRET>
// Authentication:        Brevo token in URL query string (no HMAC signing).
app.use("/api/webhooks", express.raw({ type: "application/json", limit: "100kb" }), webhookRoutes);

// Global JSON parser for all other routes (default 100 KB limit).
// Placed after /api/webhooks so the raw body is not consumed for that prefix.
app.use(express.json());

app.use("/api/auth", authRoutes);
app.use("/api/vehicles", vehicleRoutes);
app.use("/api/push", pushRoutes);
app.use("/api", vehicleDocumentRoutes);
app.use("/api/vehicles", vehicleLocationRoutes);
app.use("/api/devices", deviceRoutes);
app.use("/api/assistant", assistantRoutes);
app.use("/api/routeguard", routeGuardRoutes);
app.use("/api", documentsRoutes);
app.use("/api", bookingsRoutes);
app.use("/api/device-health", deviceHealthRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/installer", installerRoutes);
app.use("/api/security", securityRoutes);
app.use("/api/public", publicRoutes);

// Rota não encontrada: resposta JSON coerente com o resto da API (em vez do HTML por omissão do Express).
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    code: "NOT_FOUND",
    message: "Recurso não encontrado.",
  });
});

// Global error handler — must be registered after all routes.
// Catches errors forwarded via next(err) and async errors in Express 5 route handlers.
// Does not replace try/catch in existing controllers; acts as a safety net for future handlers.
app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ValidationError) {
    return res.status(400).json({
      success: false,
      message: err.message,
    });
  }

  // Body-parser: payload too large (e.g. /sync exceeds 500kb limit)
  if (err.status === 413 || err.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      code: "PAYLOAD_TOO_LARGE",
      message: "Payload demasiado grande.",
    });
  }

  // Body-parser: corpo com JSON inválido. É erro do cliente (400), não uma falha do servidor.
  if (err.type === "entity.parse.failed" || (err instanceof SyntaxError && "body" in err)) {
    return res.status(400).json({
      success: false,
      code: "INVALID_JSON",
      message: "Corpo do pedido com JSON inválido.",
    });
  }

  console.error("[SentriX] Erro inesperado:", err.message);

  return res.status(500).json({
    success: false,
    message: "Ocorreu um erro inesperado. Tente novamente mais tarde.",
  });
});

export default app;