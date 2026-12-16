import { createHash } from "crypto";
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma";

export interface AuthenticatedDevice {
  deviceId: number;
  vehicleId: number;
  serial: string;
}

export async function deviceAuthMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authorization = req.headers.authorization;

  if (!authorization) {
    res.status(401).json({ success: false, message: "Token de autenticação não fornecido." });
    return;
  }

  const [type, token] = authorization.split(" ");

  if (type !== "Bearer" || !token || token.length === 0) {
    res.status(401).json({ success: false, message: "Formato do token inválido." });
    return;
  }

  // Hash the token to look up in DB — token is never stored in plain text
  const tokenHash = createHash("sha256").update(token).digest("hex");

  let device: { id: number; serial: string; vehicleId: number | null } | null;

  try {
    device = await prisma.device.findUnique({
      where: { tokenHash },
      select: { id: true, serial: true, vehicleId: true },
    });
  } catch {
    // DB error: generic 401 so we don't leak infrastructure details
    res.status(401).json({ success: false, message: "Token inválido." });
    return;
  }

  if (!device) {
    res.status(401).json({ success: false, message: "Token inválido." });
    return;
  }

  // A device without a vehicle association cannot perform telemetry operations.
  if (device.vehicleId === null) {
    res.status(401).json({ success: false, message: "Token inválido." });
    return;
  }

  // Optional body consistency check: if deviceSerial is supplied, verify it matches
  if (
    req.body &&
    typeof req.body.deviceSerial === "string" &&
    req.body.deviceSerial !== device.serial
  ) {
    res.status(401).json({ success: false, message: "Token inválido." });
    return;
  }

  req.device = {
    deviceId: device.id,
    vehicleId: device.vehicleId,
    serial: device.serial,
  };

  next();
}
