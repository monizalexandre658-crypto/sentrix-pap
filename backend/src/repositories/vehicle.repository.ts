import { prisma } from "../lib/prisma";
import { TrustState, ImmobilizerState, VehicleEventType, EventSource } from "../generated/prisma/enums";
import type { VehicleProfileInput } from "../services/vehicle/vehicle-input";

export class VehicleLockTimeoutError extends Error {
  constructor(vehicleId: number) {
    super(
      `Timeout ao adquirir lock para avaliação do veículo ${vehicleId}. A operação não foi concluída.`,
    );
    this.name = "VehicleLockTimeoutError";
  }
}

function isPostgresCode(err: unknown, code: string): boolean {
  if (typeof err !== "object" || err === null) return false;
  const obj = err as Record<string, unknown>;
  if (obj.code === code) return true;
  // PrismaClientKnownRequestError wraps PG errors inside meta.driverAdapterError.cause
  if (obj.cause && isPostgresCode(obj.cause, code)) return true;
  if (obj.meta && isPostgresCode(obj.meta, code)) return true;
  if (obj.driverAdapterError && isPostgresCode(obj.driverAdapterError, code)) return true;
  return false;
}

export class VehicleRepository {
  async findByUserId(userId: number) {
    return prisma.vehicle.findMany({
      where: {
        userId,
      },
      orderBy: {
        createdAt: "desc",
      },
      include: {
        device: {
          select: {
            serial: true,
            lastContactAt: true,
            lastGnssAt: true,
            lastSyncAt: true,
          },
        },
      },
    });
  }

  async findByIdAndUserId(
    vehicleId: number,
    userId: number,
  ) {
    return prisma.vehicle.findFirst({
      where: {
        id: vehicleId,
        userId,
      },
      include: {
        device: {
          select: {
            serial: true,
            lastContactAt: true,
            lastGnssAt: true,
            lastSyncAt: true,
          },
        },
      },
    });
  }

  async updateByIdAndUserId(
    vehicleId: number,
    userId: number,
    data: Partial<VehicleProfileInput>,
    options: { resetVerification?: boolean } = {},
  ) {
    return prisma.vehicle.updateMany({
      where: {
        id: vehicleId,
        userId,
      },
      data: options.resetVerification
        ? {
            ...data,
            verificationStatus: "PENDING",
            verificationDate: null,
            verificationNotes: null,
          }
        : data,
    });
  }

  async updateVerificationIfProfileUnchanged(
    vehicleId: number,
    userId: number,
    profile: {
      plate: string;
      brand: string;
      model: string;
      color: string | null;
      year: number | null;
      country: string | null;
    },
    data: {
      verificationStatus: "VERIFIED" | "REJECTED";
      verificationDate: Date;
      verificationNotes: string;
    },
  ) {
    return prisma.vehicle.updateMany({
      where: {
        id: vehicleId,
        userId,
        ...profile,
      },
      data,
    });
  }


  async updateVerification(
    vehicleId: number,
    userId: number,
    data: {
      verificationStatus:
        | "PENDING"
        | "DOCUMENT_SUBMITTED"
        | "UNDER_REVIEW"
        | "VERIFIED"
        | "REJECTED";
      verificationDate?: Date;
      verificationNotes?: string;
    },
  ) {
    return prisma.vehicle.updateMany({
      where: {
        id: vehicleId,
        userId,
      },
      data,
    });
  }


  async captureAndSetUnderReview(
    vehicleId: number,
    userId: number,
  ) {
    return prisma.$transaction(async (tx) => {
      const vehicle = await tx.vehicle.findFirst({
        where: { id: vehicleId, userId },
        select: { verificationStatus: true },
      });

      if (!vehicle) {
        throw new Error(
          "Veículo não encontrado ou não pertence ao utilizador.",
        );
      }

      await tx.vehicle.updateMany({
        where: { id: vehicleId, userId },
        data: { verificationStatus: "UNDER_REVIEW" },
      });

      return vehicle.verificationStatus;
    });
  }

  async updateVerificationIfStatus(
    vehicleId: number,
    userId: number,
    expectedStatus:
      | "PENDING"
      | "DOCUMENT_SUBMITTED"
      | "UNDER_REVIEW"
      | "VERIFIED"
      | "REJECTED",
    data: {
      verificationStatus:
        | "PENDING"
        | "DOCUMENT_SUBMITTED"
        | "UNDER_REVIEW"
        | "VERIFIED"
        | "REJECTED";
      verificationDate?: Date;
      verificationNotes?: string;
    },
  ) {
    return prisma.vehicle.updateMany({
      where: {
        id: vehicleId,
        userId,
        verificationStatus: expectedStatus,
      },
      data,
    });
  }

  async findVerificationByIdAndUserId(
    vehicleId: number,
    userId: number,
  ) {
    return prisma.vehicle.findFirst({
      where: {
        id: vehicleId,
        userId,
      },
      select: {
        id: true,
        brand: true,
        model: true,
        plate: true,
        verificationStatus: true,
        verificationDate: true,
        verificationNotes: true,
      },
    });
  }

  async deleteByIdAndUserId(
    vehicleId: number,
    userId: number,
  ) {
    return prisma.vehicle.deleteMany({
      where: {
        id: vehicleId,
        userId,
      },
    });
  }

  async updateTrustState(
    vehicleId: number,
    trustState: TrustState,
  ) {
    return prisma.vehicle.updateMany({
      where: { id: vehicleId },
      data: { trustState },
    });
  }

  async updateImmobilizerState(
    vehicleId: number,
    immobilizerState: ImmobilizerState,
  ) {
    return prisma.vehicle.updateMany({
      where: { id: vehicleId },
      data: { immobilizerState },
    });
  }

  async findAndUpdateTrustState(
    vehicleId: number,
    newTrustState: TrustState,
  ): Promise<{
    previousTrustState: TrustState | null;
    stateChanged: boolean;
  }> {
    try {
      return await prisma.$transaction(async (tx) => {
        // Limit lock wait time for this transaction only (does not affect other connections).
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '5s'`);

        // SELECT FOR UPDATE locks the row for this vehicleId only, serialising concurrent
        // evaluations of the same vehicle while leaving other vehicles unblocked.
        const rows = await tx.$queryRaw<
          Array<{ trustState: TrustState }>
        >`SELECT "trustState" FROM "Vehicle" WHERE id = ${vehicleId} FOR UPDATE`;

        if (rows.length === 0) {
          return { previousTrustState: null, stateChanged: false };
        }

        const currentTrustState = rows[0].trustState;

        if (currentTrustState === newTrustState) {
          return { previousTrustState: currentTrustState, stateChanged: false };
        }

        await tx.vehicle.updateMany({
          where: { id: vehicleId },
          data: { trustState: newTrustState },
        });

        // Record the transition atomically — rolls back with the UPDATE if this fails.
        await tx.vehicleEvent.create({
          data: {
            vehicleId,
            type: VehicleEventType.TRUST_STATE_CHANGED,
            source: EventSource.SERVER,
            previousTrustState: currentTrustState,
            newTrustState,
          },
        });

        return { previousTrustState: currentTrustState, stateChanged: true };
      });
    } catch (err: unknown) {
      // PostgreSQL error code 55P03 = lock_not_available (lock_timeout expired).
      // Re-throw as a typed error so callers can handle it distinctly.
      if (isPostgresCode(err, "55P03")) {
        throw new VehicleLockTimeoutError(vehicleId);
      }
      throw err;
    }
  }
}