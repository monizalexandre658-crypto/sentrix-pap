import { PrismaClient } from "../../generated/prisma/client";
import type { VehicleEventType, EventSource } from "../../generated/prisma/enums";
import { silenceThresholdMs, SUSPICIOUS_SILENCE_DEFAULT_MS, type WatchdogConfig } from "../../config/watchdog.config";
import { assessSuspiciousSilence, type SuspiciousSilence } from "./suspicious-silence";
import { getReportIntervals } from "../telemetry/device-health.store";
import { notifyDeviceSilence, type SilenceAlertInput, type SilenceAlertOutcome } from "./device-silence-alert.service";
import { prisma } from "../../lib/prisma";
import { resolveActiveSignals } from "../trust/trust-signal-resolver";
import { VehicleTrustService } from "../trust/vehicle-trust.service";
import {
  assessGnssInterference,
  INTERFERENCE_WINDOW_MS,
  type AssessableEventType,
  type EventSnapshot,
} from "../gnss/gnss-interference-assessor";

type TxClient = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

export async function createLostEventIfNeeded(
  tx: TxClient,
  opts: {
    vehicleId: number;
    serverNow: Date;
    lostType: VehicleEventType;
    recoveredType: VehicleEventType;
    metadata?: Record<string, unknown>;
  },
): Promise<{ created: boolean; eventId: number | null }> {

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
    if (!subsequent) return { created: false, eventId: null };
  }

  const newEvent = await tx.vehicleEvent.create({
    data: {
      vehicleId: opts.vehicleId,
      type: opts.lostType,
      source: "SERVER" as EventSource,
      occurredAt: opts.serverNow,
      ...(opts.metadata ? { metadata: JSON.parse(JSON.stringify(opts.metadata)) } : {}),
    },
    select: { id: true },
  });
  return { created: true, eventId: newEvent.id };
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
    metadata?: Record<string, unknown>;
  },
): Promise<{ created: boolean; eventId: number | null }> {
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

    if (rows.length === 0) return { created: false, eventId: null };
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

    if (!meetsCommLost && !meetsGnssLost) return { created: false, eventId: null };

    // 3. Check idempotency and create LOST if needed.
    return createLostEventIfNeeded(tx, {
      vehicleId: opts.vehicleId,
      serverNow: opts.serverNow,
      lostType: opts.lostType,
      recoveredType: opts.recoveredType,
      metadata: opts.metadata,
    });
  });
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface WatchdogRunResult {
  devicesChecked: number;
  commLostCreated: number;
  gnssLostCreated: number;
  errors: number;
  /** Avisos ao dono colocados em envio (COMMUNICATION_LOST). */
  alertsQueued: number;
}

export interface WatchdogDeps {
  /** Intervalo declarado por dispositivo (segundos). Por omissão, o último relatório guardado no Redis. */
  getIntervals?: (deviceIds: number[]) => Promise<Map<number, number>>;
  /** Aviso ao dono. Por omissão, email pelo outbox. */
  notify?: (input: SilenceAlertInput) => Promise<SilenceAlertOutcome>;
  /** O dispositivo devia estar acordado? Por omissão, pelos eventos guardados (suspicious-silence.ts). */
  assessSuspicious?: (vehicleId: number, lastContactAt: Date) => Promise<SuspiciousSilence>;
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
  deps: WatchdogDeps = {},
): Promise<WatchdogRunResult> {
  const serverNow = new Date();
  const result: WatchdogRunResult = {
    devicesChecked: 0,
    commLostCreated: 0,
    gnssLostCreated: 0,
    errors: 0,
    alertsQueued: 0,
  };
  const notify = deps.notify ?? ((input: SilenceAlertInput) => notifyDeviceSilence(input, { prisma: prismaClient }));
  const assessSuspicious = deps.assessSuspicious ??
    ((vehicleId: number, lastContactAt: Date) => assessSuspiciousSilence(prismaClient, vehicleId, lastContactAt));
  const suspiciousMs = config.suspiciousSilenceMs ?? SUSPICIOUS_SILENCE_DEFAULT_MS;

  // Pre-scan: fetch eligible devices outside any transaction.
  // This is an optimisation only — the threshold is re-evaluated inside the
  // transaction after acquiring the lock, so stale pre-scan data is safe.
  const nowMs = serverNow.getTime();
  const eligibleDevices = (await prismaClient.device.findMany({
    where: {
      tokenHash: { not: null },       // provisioned
      lastContactAt: { not: null },   // contacted at least once
      vehicleId: { not: null },       // associated with a vehicle
    },
    select: {
      id: true,
      vehicleId: true,
      lastContactAt: true,
      lastGnssAt: true,
    },
  })).filter((d): d is typeof d & { vehicleId: number } => d.vehicleId !== null);

  // Limiar de silêncio de cada dispositivo pelo intervalo que declarou no último relatório de saúde.
  // Sem Redis, todos usam o limiar da configuração (o watchdog não para).
  let intervals = new Map<number, number>();
  try {
    intervals = await (deps.getIntervals ?? getReportIntervals)(eligibleDevices.map((d) => d.id));
  } catch (err) {
    console.error("[SentriX Watchdog] Intervalos declarados indisponíveis; a usar o limiar da configuração:",
      err instanceof Error ? err.message : String(err));
  }

  for (const device of eligibleDevices) {
    result.devicesChecked++;

    // Pre-scan filter (optimisation — avoids opening a transaction for devices
    // that are clearly within threshold). The lock re-evaluates this anyway.
    let commLostThresholdMs = silenceThresholdMs(intervals.get(device.id), config.commLostThresholdMs);
    const lastContact = device.lastContactAt!.getTime();
    // Silêncio suspeito: calado há mais do que o limiar curto, mas ainda dentro do normal. Só então se
    // consulta a base de dados (a maior parte dos dispositivos fica fora daqui). Uma falha nesta consulta
    // deixa o limiar normal: o aviso de silêncio nunca deixa de existir por causa dela.
    let suspicious: SuspiciousSilence = { suspicious: false, reason: null };
    const silentMs = nowMs - lastContact;
    if (silentMs > suspiciousMs && silentMs <= commLostThresholdMs) {
      try {
        suspicious = await assessSuspicious(device.vehicleId, device.lastContactAt!);
      } catch (err) {
        console.error(`[SentriX Watchdog] Silêncio suspeito não avaliado (dispositivo ${device.id}):`,
          err instanceof Error ? err.message : String(err));
      }
      if (suspicious.suspicious) commLostThresholdMs = Math.min(commLostThresholdMs, suspiciousMs);
    }
    const commOverdue = nowMs - lastContact > commLostThresholdMs;
    const gnssOverdue =
      !commOverdue &&
      device.lastGnssAt !== null &&
      nowMs - device.lastGnssAt.getTime() > config.gnssLostThresholdMs;

    if (!commOverdue && !gnssOverdue) continue;

    try {
      let lostCreated = false;
      let gnssLostEventId: number | null = null;

      if (commOverdue) {
        const { created } = await checkAndCreateLostEvent(prismaClient, {
          deviceId: device.id,
          vehicleId: device.vehicleId,
          serverNow,
          lostType: "COMMUNICATION_LOST",
          recoveredType: "COMMUNICATION_RECOVERED",
          commLostThresholdMs,
          gnssLostThresholdMs: config.gnssLostThresholdMs,
          metadata: suspicious.suspicious ? { suspiciousSilence: true, reason: suspicious.reason } : undefined,
        });
        if (created) {
          result.commLostCreated++;
          lostCreated = true;
          const outcome = await notify({
            kind: "LOST", vehicleId: device.vehicleId, deviceId: device.id, at: device.lastContactAt!,
            suspiciousReason: suspicious.suspicious ? suspicious.reason : null,
          });
          if (outcome === "QUEUED") result.alertsQueued++;
        }
      } else if (gnssOverdue) {
        const { created, eventId } = await checkAndCreateLostEvent(prismaClient, {
          deviceId: device.id,
          vehicleId: device.vehicleId,
          serverNow,
          lostType: "GNSS_LOST",
          recoveredType: "GNSS_RECOVERED",
          commLostThresholdMs,
          gnssLostThresholdMs: config.gnssLostThresholdMs,
        });
        if (created) {
          result.gnssLostCreated++;
          lostCreated = true;
          gnssLostEventId = eventId;
        }
      }

      // Update trust state after a new LOST event was created.
      // resolveActiveSignals reconstructs all currently open signals from
      // persisted events, preventing score accumulation across watchdog cycles.
      // Called outside the LOST transaction so the two locks never nest.
      if (lostCreated) {
        const activeSignals = await resolveActiveSignals(device.vehicleId);
        const trustService = new VehicleTrustService();

        if (gnssLostEventId !== null) {
          // Fetch co-occurring events within the interference assessment window.
          // Excludes the just-created GNSS_LOST event itself to avoid circular reasoning.
          const windowStart = new Date(serverNow.getTime() - INTERFERENCE_WINDOW_MS);
          const windowEvents = await prismaClient.vehicleEvent.findMany({
            where: {
              vehicleId: device.vehicleId,
              occurredAt: { gte: windowStart, lte: serverNow },
              NOT: { id: gnssLostEventId },
            },
            select: { type: true, occurredAt: true, source: true },
          });

          const snapshots: EventSnapshot[] = windowEvents.map((e) => ({
            type: e.type as AssessableEventType,
            occurredAt: e.occurredAt,
            source: e.source as "DEVICE" | "SERVER",
          }));

          const assessment = assessGnssInterference(serverNow, snapshots);

          // Persist assessment in the GNSS_LOST event metadata for auditability.
          // Provides traceable explanation of why the assessor classified the event.
          await prismaClient.vehicleEvent.update({
            where: { id: gnssLostEventId },
            data: { metadata: JSON.parse(JSON.stringify({ gnssAssessment: assessment })) },
          });

          await trustService.evaluate(device.vehicleId, activeSignals, {
            extraPoints: assessment.additionalTrustPoints,
            extraExplanations:
              assessment.additionalTrustPoints > 0 ? [assessment.explanation] : [],
          });
        } else {
          await trustService.evaluate(device.vehicleId, activeSignals);
        }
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
