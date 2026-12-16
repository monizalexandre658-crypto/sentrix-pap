import { prisma } from "../lib/prisma";
import { Prisma } from "../generated/prisma/client";
import type { VehicleEventType, EventSource } from "../generated/prisma/client";
import { resolveActiveSignals } from "../services/trust/trust-signal-resolver";
import { VehicleTrustService } from "../services/trust/vehicle-trust.service";
import { notifyDeviceSilence } from "../services/watchdog/device-silence-alert.service";

export interface CreateLocationData {
  vehicleId: number;
  deviceId: number;
  positionId: string;
  deviceTimestamp: Date;
  receivedAt: Date;
  latitude: number;
  longitude: number;
  accuracy?: number;
  speed?: number;
  heading?: number;
  hdop?: number;
  satellites?: number;
}

export interface SyncEventData {
  vehicleId: number;
  deviceId: number;
  type: VehicleEventType;
  occurredAt: Date;
  eventId: string;
  sequenceNumber?: number;
  protocolVersion?: string;
  extra?: Record<string, unknown>;
}

export interface DeviceContactUpdate {
  deviceId: number;
  serverNow: Date;
  deviceTimestamp?: Date; // if provided, update lastGnssAt via GREATEST logic
}

export const telemetryRepository = {
  /**
   * Insert a location.
   * Returns the created record, or null if positionId already exists (conflict).
   */
  async insertLocation(data: CreateLocationData) {
    return prisma.vehicleLocation.create({
      data: {
        vehicleId: data.vehicleId,
        deviceId: data.deviceId,
        positionId: data.positionId,
        deviceTimestamp: data.deviceTimestamp,
        receivedAt: data.receivedAt,
        latitude: data.latitude,
        longitude: data.longitude,
        accuracy: data.accuracy,
        speed: data.speed,
        heading: data.heading,
        hdop: data.hdop,
        satellites: data.satellites,
      },
    });
  },

  /**
   * Check if a (deviceId, positionId) combination already exists.
   */
  async locationExists(deviceId: number, positionId: string): Promise<boolean> {
    const existing = await prisma.vehicleLocation.findFirst({
      where: { deviceId, positionId },
      select: { id: true },
    });
    return existing !== null;
  },

  /**
   * Update device contact timestamps within a transaction.
   * - lastContactAt: always set to serverNow
   * - lastGnssAt: set to deviceTimestamp only if deviceTimestamp > current lastGnssAt
   * Uses SELECT FOR UPDATE to serialise concurrent updates.
   */
  async updateDeviceContact(update: DeviceContactUpdate): Promise<void> {
    await prisma.$transaction(async (tx) => {
      // Lock the Device row to serialise concurrent event/contact updates
      await tx.$queryRaw`SELECT id FROM "Device" WHERE id = ${update.deviceId} FOR UPDATE`;
      const device = await tx.device.findUnique({
        where: { id: update.deviceId },
        select: { id: true, lastGnssAt: true },
      });

      if (!device) return;

      const newLastGnssAt =
        update.deviceTimestamp &&
        (!device.lastGnssAt || update.deviceTimestamp > device.lastGnssAt)
          ? update.deviceTimestamp
          : device.lastGnssAt ?? undefined;

      await tx.device.update({
        where: { id: update.deviceId },
        data: {
          lastContactAt: update.serverNow,
          ...(newLastGnssAt !== undefined ? { lastGnssAt: newLastGnssAt } : {}),
        },
      });
    });
  },

  /**
   * Update device contact timestamps AND check/create recovery events.
   * Uses a single transaction with device lock to prevent duplicate recovery events.
   */
  async updateContactAndCheckRecovery(opts: {
    deviceId: number;
    vehicleId: number;
    serverNow: Date;
    deviceTimestamp?: Date;
    checkGnssRecovery: boolean;
    checkCommRecovery: boolean;
    isSync?: boolean;
    locationData?: {
      latitude: number;
      longitude: number;
      speed?: number;
    };
  }): Promise<{ gnssRecovered: boolean; commRecovered: boolean }> {
    const recoveryResult = await prisma.$transaction(async (tx) => {
      // Lock device row for this update
      await tx.$queryRaw`SELECT id FROM "Device" WHERE id = ${opts.deviceId} FOR UPDATE`;
      const device = await tx.device.findUnique({
        where: { id: opts.deviceId },
        select: { id: true, lastGnssAt: true },
      });

      if (!device) return { gnssRecovered: false, commRecovered: false };

      const newLastGnssAt =
        opts.deviceTimestamp &&
        (!device.lastGnssAt || opts.deviceTimestamp > device.lastGnssAt)
          ? opts.deviceTimestamp
          : device.lastGnssAt ?? undefined;

      await tx.device.update({
        where: { id: opts.deviceId },
        data: {
          lastContactAt: opts.serverNow,
          ...(opts.isSync ? { lastSyncAt: opts.serverNow } : {}),
          ...(newLastGnssAt !== undefined ? { lastGnssAt: newLastGnssAt } : {}),
        },
      });

      let gnssRecovered = false;
      let commRecovered = false;

      if (opts.checkGnssRecovery) {
        gnssRecovered = await createRecoveryEventIfNeeded(tx, {
          vehicleId: opts.vehicleId,
          lostType: "GNSS_LOST",
          recoveredType: "GNSS_RECOVERED",
          occurredAt: opts.serverNow,
          latitude: opts.locationData?.latitude,
          longitude: opts.locationData?.longitude,
          speed: opts.locationData?.speed,
        });
      }

      if (opts.checkCommRecovery) {
        commRecovered = await createRecoveryEventIfNeeded(tx, {
          vehicleId: opts.vehicleId,
          lostType: "COMMUNICATION_LOST",
          recoveredType: "COMMUNICATION_RECOVERED",
          occurredAt: opts.serverNow,
        });
      }

      return { gnssRecovered, commRecovered };
    });

    // Update trust state after any recovery event was created.
    // resolveActiveSignals reconstructs open signals from persisted events, so
    // calling evaluate() here never erases signals that are still active.
    // Called OUTSIDE the transaction so the trust lock never nests inside the
    // telemetry lock.
    if (recoveryResult.gnssRecovered || recoveryResult.commRecovered) {
      const activeSignals = await resolveActiveSignals(opts.vehicleId);
      const trustService = new VehicleTrustService();
      await trustService.evaluate(opts.vehicleId, activeSignals);
    }

    // Aviso ao dono: o dispositivo voltou a comunicar (só quando o RECOVERED acabou de ser criado).
    // notifyDeviceSilence nunca lança: uma falha fica na auditoria e não falha o pedido do dispositivo.
    if (recoveryResult.commRecovered) {
      const lost = await prisma.vehicleEvent.findFirst({
        where: { vehicleId: opts.vehicleId, type: "COMMUNICATION_LOST" },
        orderBy: { id: "desc" },
        select: { occurredAt: true },
      }).catch(() => null);
      await notifyDeviceSilence({
        kind: "RECOVERED", vehicleId: opts.vehicleId, deviceId: opts.deviceId,
        at: opts.serverNow, silentSince: lost?.occurredAt ?? null,
      });
    }

    return recoveryResult;
  },

  async findDeviceById(deviceId: number) {
    return prisma.device.findUnique({
      where: { id: deviceId },
      select: { id: true, vehicleId: true, serial: true, lastGnssAt: true, lastContactAt: true },
    });
  },

  /**
   * Idempotent sync-event insert with PostgreSQL advisory lock.
   *
   * Uses pg_advisory_xact_lock(vehicleId, hashtext(eventId)) inside a
   * transaction to serialise concurrent inserts for the same (vehicleId,
   * eventId) pair — preventing duplicate rows without a schema migration.
   *
   * The advisory lock is transaction-scoped and released automatically on
   * commit or rollback. hashtext() returns int4 (~4B values); false contention
   * between two different eventIds on the same vehicle is transient and harmless.
   *
   * occurredAt = deviceTimestamp (device occurrence time)
   * createdAt  = server @default(now()) (server reception time)
   */
  async syncEventIdempotentInsert(
    data: SyncEventData,
  ): Promise<{ inserted: boolean; eventDbId: number }> {
    return prisma.$transaction(async (tx) => {
      // Acquire advisory lock: serialises concurrent requests for the same key.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${data.vehicleId}::int4, hashtext(${data.eventId}))`;

      const existing = await tx.vehicleEvent.findFirst({
        where: {
          vehicleId: data.vehicleId,
          metadata: { path: ["eventId"], equals: data.eventId },
        },
        select: { id: true },
      });

      if (existing) return { inserted: false, eventDbId: existing.id };

      const metadata: Prisma.InputJsonValue = {
        eventId: data.eventId,
        ...(data.sequenceNumber !== undefined ? { sequenceNumber: data.sequenceNumber } : {}),
        ...(data.protocolVersion !== undefined ? { protocolVersion: data.protocolVersion } : {}),
        ...(data.extra !== undefined ? { extra: data.extra as Prisma.InputJsonValue } : {}),
      };

      // Belt-and-suspenders: catch P2002 if a unique index is added later.
      // NOTE: this try/catch does NOT create a uniqueness guarantee on its own —
      // that requires a DB-level unique index (proposed, not yet applied).
      // The advisory lock above remains the primary concurrency barrier.
      let created: { id: number };
      try {
        created = await tx.vehicleEvent.create({
          data: {
            vehicleId: data.vehicleId,
            type: data.type,
            source: "DEVICE" as EventSource,
            occurredAt: data.occurredAt,
            metadata,
          },
        });
      } catch (insertErr) {
        if (
          insertErr instanceof Prisma.PrismaClientKnownRequestError &&
          insertErr.code === "P2002"
        ) {
          // Unique constraint violation — a concurrent insert won the race.
          // Re-fetch the existing row and report as duplicate.
          const dup = await tx.vehicleEvent.findFirst({
            where: {
              vehicleId: data.vehicleId,
              metadata: { path: ["eventId"], equals: data.eventId },
            },
            select: { id: true },
          });
          return { inserted: false, eventDbId: dup?.id ?? 0 };
        }
        throw insertErr;
      }

      return { inserted: true, eventDbId: created.id };
    });
  },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

type TxClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Within a transaction: check if there is a LOST event without a subsequent
 * RECOVERED event. If so, create the RECOVERED event and return true.
 * Only one RECOVERED event is created per LOST event, even under concurrency,
 * because this runs inside a transaction that holds the device lock.
 */
async function createRecoveryEventIfNeeded(
  tx: TxClient,
  opts: {
    vehicleId: number;
    lostType: VehicleEventType;
    recoveredType: VehicleEventType;
    occurredAt: Date;
    latitude?: number;
    longitude?: number;
    speed?: number;
  },
): Promise<boolean> {
  // Find the most recent LOST event for this vehicle.
  // Order by id (autoincrement) — immune to equal-millisecond occurredAt values.
  const lastLost = await tx.vehicleEvent.findFirst({
    where: { vehicleId: opts.vehicleId, type: opts.lostType },
    orderBy: { id: "desc" },
    select: { id: true },
  });

  if (!lastLost) return false;

  // Check if there is already a RECOVERED event after this LOST event.
  // id comparison is unambiguous even when occurredAt timestamps collide.
  const subsequentRecovered = await tx.vehicleEvent.findFirst({
    where: {
      vehicleId: opts.vehicleId,
      type: opts.recoveredType,
      id: { gt: lastLost.id },
    },
    select: { id: true },
  });

  if (subsequentRecovered) return false;

  // No recovery event yet — create one
  await tx.vehicleEvent.create({
    data: {
      vehicleId: opts.vehicleId,
      type: opts.recoveredType,
      source: "SERVER" as EventSource,
      occurredAt: opts.occurredAt,
      latitude: opts.latitude,
      longitude: opts.longitude,
      speed: opts.speed,
    },
  });

  return true;
}
