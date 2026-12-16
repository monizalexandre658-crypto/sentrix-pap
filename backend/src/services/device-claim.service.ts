import { prisma } from "../lib/prisma";
import { Prisma } from "../generated/prisma/client";
import { claimCodeMatches, normalizeClaimCode } from "../lib/claim-code";
import { DeviceClaimError, type DeviceClaimErrorCode } from "../errors/device-claim-error";
import { writeAudit, writeAuditSafely, type AuditAction } from "./audit.service";
import type { VehicleProfileInput } from "./vehicle/vehicle-input";

export interface RegistrationVerification {
  verificationStatus: "VERIFIED" | "PENDING";
  verificationDate: Date | null;
  verificationNotes: string;
}

interface ClaimableDevice {
  id: number;
  vehicleId: number | null;
  claimCodeHash: string | null;
  claimCodeExpiresAt: Date | null;
  claimCodeUsedAt: Date | null;
}

function findClaimProblem(
  device: ClaimableDevice | null | undefined,
  normalizedCode: string | null,
  now: Date,
): DeviceClaimErrorCode | null {
  if (!device?.claimCodeHash || !normalizedCode) return "CLAIM_INVALID";
  if (!claimCodeMatches(normalizedCode, device.claimCodeHash)) return "CLAIM_INVALID";
  if (device.vehicleId !== null) return "DEVICE_ALREADY_ASSOCIATED";
  if (device.claimCodeUsedAt) return "CLAIM_USED";
  if (device.claimCodeExpiresAt && device.claimCodeExpiresAt <= now) return "CLAIM_EXPIRED";
  return null;
}

async function auditFailure(
  action: AuditAction,
  userId: number,
  serial: string,
  code: string,
  deviceId?: number,
): Promise<void> {
  await writeAuditSafely({
    action,
    outcome: code,
    userId,
    deviceId,
    metadata: { serial },
  });
}

export class DeviceClaimService {
  // Só verifica; não altera o dispositivo. A prova definitiva acontece em claimAndCreateVehicle.
  async validate(userId: number, serial: string, claimCode: string): Promise<void> {
    const device = await prisma.device.findUnique({
      where: { serial },
      select: {
        id: true,
        vehicleId: true,
        claimCodeHash: true,
        claimCodeExpiresAt: true,
        claimCodeUsedAt: true,
      },
    });

    const problem = findClaimProblem(device, normalizeClaimCode(claimCode), new Date());
    if (problem) {
      await auditFailure("DEVICE_CLAIM_VALIDATE", userId, serial, problem, device?.id);
      throw new DeviceClaimError(problem);
    }

    await writeAuditSafely({
      action: "DEVICE_CLAIM_VALIDATE",
      outcome: "OK",
      userId,
      deviceId: device!.id,
      metadata: { serial },
    });
  }

  // Antes de ler o documento, para o OCR não ficar disponível a quem não tem um código válido.
  async assertClaimable(userId: number, serial: string, claimCode: string): Promise<void> {
    const device = await prisma.device.findUnique({
      where: { serial },
      select: {
        id: true,
        vehicleId: true,
        claimCodeHash: true,
        claimCodeExpiresAt: true,
        claimCodeUsedAt: true,
      },
    });

    const problem = findClaimProblem(device, normalizeClaimCode(claimCode), new Date());
    if (problem) {
      await auditFailure("DEVICE_CLAIM", userId, serial, problem, device?.id);
      throw new DeviceClaimError(problem);
    }
  }

  async claimAndCreateVehicle(
    userId: number,
    profile: VehicleProfileInput,
    serial: string,
    claimCode: string,
    verification: RegistrationVerification,
  ) {
    const normalizedCode = normalizeClaimCode(claimCode);

    try {
      return await prisma.$transaction(async (tx) => {
        // O bloqueio da linha faz com que dois pedidos simultâneos sejam avaliados um de cada vez.
        const rows = await tx.$queryRaw<ClaimableDevice[]>`
          SELECT id, "vehicleId", "claimCodeHash", "claimCodeExpiresAt", "claimCodeUsedAt"
          FROM "Device"
          WHERE serial = ${serial}
          FOR UPDATE
        `;
        const device = rows[0];
        const now = new Date();

        const problem = findClaimProblem(device, normalizedCode, now);
        if (problem) throw new DeviceClaimError(problem);

        const vehicle = await tx.vehicle.create({
          data: {
            brand: profile.brand,
            model: profile.model,
            plate: profile.plate,
            color: profile.color,
            nickname: profile.nickname,
            year: profile.year,
            country: profile.country,
            ...verification,
            userId,
          },
        });

        await tx.device.update({
          where: { id: device.id },
          data: { vehicleId: vehicle.id, claimCodeUsedAt: now },
        });

        await writeAudit(
          {
            action: "DEVICE_CLAIM",
            outcome: "OK",
            userId,
            vehicleId: vehicle.id,
            deviceId: device.id,
            metadata: { serial },
          },
          tx,
        );

        return { ...vehicle, device: { serial } };
      });
    } catch (err) {
      const claimError =
        err instanceof DeviceClaimError
          ? err
          : err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
            ? new DeviceClaimError("PLATE_TAKEN")
            : null;

      if (!claimError) throw err;

      await auditFailure("DEVICE_CLAIM", userId, serial, claimError.code);
      throw claimError;
    }
  }
}

export const deviceClaimService = new DeviceClaimService();
