import { PrismaClient } from "../../generated/prisma/client";
import type { VehicleEventType, EventSource } from "../../generated/prisma/enums";
import type { WatchdogConfig } from "../../config/watchdog.config";
import { prisma } from "../../lib/prisma";
import { resolveActiveSignals } from "../trust/trust-signal-resolver";
import { VehicleTrustService } from "../trust/vehicle-trust.service";

type TxClient = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

export async function createLostEventIfNeeded(
  tx: TxClient,
  opts: {
    vehicleId: number;
    serverNow: Date;
    lostType: VehicleEventType;
    recoveredType: VehicleEventType;
  },
): Promise<boolean> {
  
  const lastLost = await tx.vehicleEvent.findFirst({
    where: { vehicleId: opts.vehicleId, type: opts.lostType },
    orderBy: { id: "desc" },
    select: { id: true },
  });

  if (lastLost) {
    
    const subsequent = await tx.vehicleEvent.findFirst({
      where: {
        vehicleId: opts.vehicleId,
        type: opts.recoveredType,
        id: { gt: lastLost.id },
      },
      select: { id: true },
    });
    if (!subsequent) return false; 
  }

  await tx.vehicleEvent.create({
    data: {
      vehicleId: opts.vehicleId,
      type: opts.lostType,
      source: "SERVER" as EventSource,
      occurredAt: opts.serverNow,
    },
  });
  return true;
}


async function checkAndCreateLostEvent(
  prismaClient: PrismaClient,
  opts: {
    deviceId: number;
    vehicleId: number;
    serverNow: Date;
    lostType: VehicleEventType;
    recoveredType: VehicleEventType;
    commLostThresholdMs: number;
    gnssLostThresholdMs: number;
  },
): Promise<boolean> {
  return prismaClient.$transaction(async (tx) => {
    // 1. Acquire exclusive row lock on Device AND read fresh values.
    //    $queryRaw with tagged template — parametrised, no SQL injection risk.
    const rows = await tx.$queryRaw<
      Array<{ id: number; lastContactAt: Date | null; lastGnssAt: Date | null }>
    >`
      SELECT id, "lastContactAt", "lastGnssAt"
      FROM "Device"
      WHERE id = ${opts.deviceId}
      FOR UPDATE
    `;

    if (rows.length === 0) return false;
    const device = rows[0];

    // 2. Re-evaluate threshold with fresh data (post-lock).
    const nowMs = opts.serverNow.getTime();

    const meetsCommLost =
      opts.lostType === "COMMUNICATION_LOST" &&
      device.lastContactAt !== null &&
      nowMs - device.lastContactAt.getTime() > opts.commLostThresholdMs;

    const meetsGnssLost =
      opts.lostType === "GNSS_LOST" &&
      device.lastContactAt !== null &&
      nowMs - device.lastContactAt.getTime() <= opts.commLostThresholdMs &&
      device.lastGnssAt !== null &&
      nowMs - device.lastGnssAt.getTime() > opts.gnssLostThresholdMs;

    if (!meetsCommLost && !meetsGnssLost) return false;

    // 3. Check idempotency and create LOST if needed.
    return createLostEventIfNeeded(tx, {
      vehicleId: opts.vehicleId,
      serverNow: opts.serverNow,
      lostType: opts.lostType,
      recoveredType: opts.recoveredType,
    });
  });
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface WatchdogRunResult {
  devicesChecked: number;
  commLostCreated: number;
  gnssLostCreated: number;
  errors: number;
}

/**
 * Runs one watchdog cycle:
 *   1. Selects all eligible devices (provisioned + ever contacted).
 *   2. For each device, checks COMMUNICATION_LOST then GNSS_LOST thresholds.
 *
 * Classification is strictly factual:
 *   - COMMUNICATION_LOST: server has not received any telemetry for > commLostThresholdMs.
 *   - GNSS_LOST: device communicates but has sent no GNSS position for > gnssLostThresholdMs.
 *   No inference is made about the cause (jammer, hardware failure, network outage, etc.).
 *
 * After creating a LOST event, calls resolveActiveSignals() + VehicleTrustService.evaluate()
 * outside the LOST transaction to update the vehicle trust state without nesting locks.
 */
export async function runWatchdog(
  config: WatchdogConfig,
  prismaClient: PrismaClient = prisma,
): Promise<WatchdogRunResult> {
  const serverNow = new Date();
  const result: WatchdogRunResult = {
    devicesChecked: 0,
    commLostCreated: 0,
    gnssLostCreated: 0,
    errors: 0,
  };

  // Pre-scan: fetch eligible devices outside any transaction.
  // This is an optimisation only — the threshold is re-evaluated inside the
  // transaction after acquiring the lock, so stale pre-scan data is safe.
  const nowMs = serverNow.getTime();
  const eligibleDevices = await prismaClient.device.findMany({
    where: {
      tokenHash: { not: null },       // provisioned
      lastContactAt: { not: null },   // contacted at least once
    },
    select: {
      id: true,
      vehicleId: true,
      lastContactAt: true,
      lastGnssAt: true,
    },
  });

  for (const device of eligibleDevices) {
    result.devicesChecked++;

    // Pre-scan filter (optimisation — avoids opening a transaction for devices
    // that are clearly within threshold). The lock re-evaluates this anyway.
    const lastContact = device.lastContactAt!.getTime();
    const commOverdue = nowMs - lastContact > config.commLostThresholdMs;
    const gnssOverdue =
      !commOverdue &&
      device.lastGnssAt !== null &&
      nowMs - device.lastGnssAt.getTime() > config.gnssLostThresholdMs;

    if (!commOverdue && !gnssOverdue) continue;

    try {
      let lostCreated = false;

      if (commOverdue) {
        const created = await checkAndCreateLostEvent(prismaClient, {
          deviceId: device.id,
          vehicleId: device.vehicleId,
          serverNow,
          lostType: "COMMUNICATION_LOST",
          recoveredType: "COMMUNICATION_RECOVERED",
          commLostThresholdMs: config.commLostThresholdMs,
          gnssLostThresholdMs: config.gnssLostThresholdMs,
        });
        if (created) {
          result.commLostCreated++;
          lostCreated = true;
        }
      } else if (gnssOverdue) {
        const created = await checkAndCreateLostEvent(prismaClient, {
          deviceId: device.id,
          vehicleId: device.vehicleId,
          serverNow,
          lostType: "GNSS_LOST",
          recoveredType: "GNSS_RECOVERED",
          commLostThresholdMs: config.commLostThresholdMs,
          gnssLostThresholdMs: config.gnssLostThresholdMs,
        });
        if (created) {
          result.gnssLostCreated++;
          lostCreated = true;
        }
      }

      // Update trust state after a new LOST event was created.
      // resolveActiveSignals reconstructs all currently open signals from
      // persisted events, preventing score accumulation across watchdog cycles.
      // Called outside the LOST transaction so the two locks never nest.
      if (lostCreated) {
        const activeSignals = await resolveActiveSignals(device.vehicleId);
        const trustService = new VehicleTrustService();
        await trustService.evaluate(device.vehicleId, activeSignals);
      }
    } catch (err) {
      result.errors++;
      console.error(
        `[SentriX Watchdog] Erro ao processar dispositivo ${device.id}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return result;
}
