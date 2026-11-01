
import express, { NextFunction, Request, Response } from "express";
import cors from "cors";

import authRoutes from "./routes/auth.routes";
import vehicleRoutes from "./routes/vehicle.routes";
import vehicleDocumentRoutes from "./routes/vehicle-document.routes";
import vehicleLocationRoutes from "./routes/vehicle-location.routes";
import telemetryRoutes from "./routes/telemetry.routes";
import { ValidationError } from "./errors/validation-error";

const app = express();

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || "http://localhost:5173",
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

// Global JSON parser for all other routes (default 100 KB limit)
app.use(express.json());

app.use("/api/auth", authRoutes);
app.use("/api/vehicles", vehicleRoutes);
app.use("/api", vehicleDocumentRoutes);
app.use("/api/vehicles", vehicleLocationRoutes);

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

  console.error("[SentriX] Erro inesperado:", err.message);

  return res.status(500).json({
    success: false,
    message: "Ocorreu um erro inesperado. Tente novamente mais tarde.",
  });
});

export default app;