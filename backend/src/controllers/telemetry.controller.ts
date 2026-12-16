import type { Request, Response } from "express";
import { Prisma } from "../generated/prisma/client";
import type { VehicleEventType } from "../generated/prisma/enums";
import { telemetryRepository } from "../repositories/telemetry.repository";
import {
  validateHeartbeatTimestamp,
  validateLocationFields,
  validateDiscardedPositions,
  validateSyncEventItem,
  validateHeartbeatReport,
} from "../services/telemetry/telemetry-validation";
import { saveHealthReport } from "../services/telemetry/device-health.store";
import { notifyJammingIfLikely } from "../services/telemetry/jamming-alert.service";
import { notifySensorEvent } from "../services/telemetry/sensor-alert.service";
import { occupantAlertService } from "../services/occupant/occupant-alert.service";
import { immobilizerService } from "../services/immobilizer/immobilizer.service";
import { vehicleModeService } from "../services/mode/vehicle-mode.service";
import { isMeasurementRecent } from "../services/location/location-view";

// ── Heartbeat ─────────────────────────────────────────────────────────────────

export async function heartbeat(req: Request, res: Response): Promise<void> {
  const device = req.device!;

  const tsResult = validateHeartbeatTimestamp(req.body?.deviceTimestamp);
  if (!tsResult.ok) {
    res.status(422).json({ success: false, code: tsResult.code, message: tsResult.message });
    return;
  }

  const discardedResult = validateDiscardedPositions(req.body?.discardedPositions);
  if (!discardedResult.ok) {
    res.status(422).json({ success: false, code: discardedResult.code, message: discardedResult.message });
    return;
  }

  const reportResult = validateHeartbeatReport(req.body);
  if (!reportResult.ok) {
    res.status(422).json({ success: false, code: reportResult.code, message: reportResult.message });
    return;
  }

  const serverNow = new Date();

  try {
    await telemetryRepository.updateContactAndCheckRecovery({
      deviceId: device.deviceId,
      vehicleId: device.vehicleId,
      serverNow,
      checkGnssRecovery: false,
      checkCommRecovery: true,
    });
    // Relatório de saúde: guardado no Redis. Sem Redis o contacto fica registado na mesma
    // (o watchdog usa então o limiar por omissão) e o dispositivo não precisa de repetir.
    try {
      await saveHealthReport(device.deviceId, reportResult.data, serverNow);
    } catch (err) {
      console.error("[SentriX] Relatório de saúde não guardado:", err instanceof Error ? err.message : String(err));
    }
    res.status(204).send();
  } catch (err) {
    console.error("[SentriX] Heartbeat DB error:", err instanceof Error ? err.message : String(err));
    res.status(500).json({ success: false, message: "Erro interno ao processar o heartbeat." });
  }
}

// ── Location ──────────────────────────────────────────────────────────────────

export async function location(req: Request, res: Response): Promise<void> {
  const device = req.device!;

  const validationResult = validateLocationFields(req.body ?? {}, device.serial);
  if (!validationResult.ok) {
    res.status(422).json({ success: false, code: validationResult.code, message: validationResult.message });
    return;
  }

  const data = validationResult.data;
  const serverNow = new Date();

  try {
    const created = await telemetryRepository.insertLocation({
      vehicleId: device.vehicleId,
      deviceId: device.deviceId,
      positionId: data.positionId,
      deviceTimestamp: data.deviceTimestamp,
      receivedAt: serverNow,
      latitude: data.latitude,
      longitude: data.longitude,
      accuracy: data.accuracy,
      speed: data.speed,
      heading: data.heading,
      hdop: data.hdop,
      satellites: data.satellites,
    });

    // Update contact + recovery events in separate transaction
    // Even if this fails, the location was saved — next request will catch up
    try {
      await telemetryRepository.updateContactAndCheckRecovery({
        deviceId: device.deviceId,
        vehicleId: device.vehicleId,
        serverNow,
        deviceTimestamp: data.deviceTimestamp,
        // Uma medição antiga prova que houve GNSS nessa altura, não que voltou a haver agora.
        checkGnssRecovery: isMeasurementRecent(data.deviceTimestamp, serverNow),
        checkCommRecovery: true,
        locationData: {
          latitude: data.latitude,
          longitude: data.longitude,
          speed: data.speed,
        },
      });
    } catch (recoveryErr) {
      // Log but do not fail the request — location was already saved
      console.error("[SentriX] Recovery/contact update failed:", recoveryErr instanceof Error ? recoveryErr.message : String(recoveryErr));
    }

    // Zona do modo Oficina (nunca lança: a posição já está guardada).
    await vehicleModeService.checkZone(device.vehicleId, {
      latitude: data.latitude, longitude: data.longitude, measuredAt: data.deviceTimestamp,
    });

    res.status(201).json({
      success: true,
      locationId: created.id,
      serverTimestamp: serverNow.toISOString(),
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      // Unique constraint violation on (deviceId, positionId) — duplicate positionId
      // Update contact anyway (device is alive, even if this was a duplicate)
      try {
        await telemetryRepository.updateContactAndCheckRecovery({
          deviceId: device.deviceId,
          vehicleId: device.vehicleId,
          serverNow,
          checkGnssRecovery: false,
          checkCommRecovery: true,
        });
      } catch { /* ignore */ }

      res.status(409).json({
        success: false,
        code: "DUPLICATE_POSITION",
        message: "positionId já existe para este dispositivo.",
      });
      return;
    }

    console.error("[SentriX] Location insert error:", err instanceof Error ? err.message : String(err));
    res.status(500).json({ success: false, message: "Erro interno ao registar a localização." });
  }
}

// ── Sync ──────────────────────────────────────────────────────────────────────

export type SyncPositionResult =
  | { positionId: string; status: "inserted"; locationId: number }
  | { positionId: string; status: "duplicate" }
  | { positionId: string; status: "error"; reason: string }
  | { positionId: string; status: "too_old" };

export async function sync(req: Request, res: Response): Promise<void> {
  const device = req.device!;
  const body = req.body ?? {};

  if (!Array.isArray(body.positions)) {
    res.status(400).json({ success: false, message: "positions deve ser um array." });
    return;
  }

  if (body.positions.length > 500) {
    res.status(400).json({ success: false, message: "Máximo de 500 posições por pedido." });
    return;
  }

  if (body.positions.length === 0) {
    res.status(400).json({ success: false, message: "O array positions não pode estar vazio." });
    return;
  }

  const results: SyncPositionResult[] = [];
  let inserted = 0;
  let duplicate = 0;
  let invalid = 0;
  let too_old = 0;
  const serverNow = new Date();
  // Track the most recent deviceTimestamp among successfully inserted positions
  // so that lastGnssAt reflects the latest GNSS fix in the batch (GREATEST logic).
  let latestInsertedDeviceTimestamp: Date | undefined;
  let latestInserted: { latitude: number; longitude: number; measuredAt: Date } | undefined;

  for (const pos of body.positions) {
    if (!pos || typeof pos !== "object") {
      invalid++;
      results.push({ positionId: String(pos?.positionId ?? "?"), status: "error", reason: "INVALID_ENTRY" });
      continue;
    }

    const validationResult = validateLocationFields(pos, device.serial);
    if (!validationResult.ok) {
      const posId = typeof pos.positionId === "string" ? pos.positionId : "?";
      if (validationResult.code === "TIMESTAMP_TOO_OLD") {
        too_old++;
        results.push({ positionId: posId, status: "too_old" });
      } else {
        invalid++;
        results.push({ positionId: posId, status: "error", reason: validationResult.code });
      }
      continue;
    }

    const data = validationResult.data;

    try {
      const created = await telemetryRepository.insertLocation({
        vehicleId: device.vehicleId,
        deviceId: device.deviceId,
        positionId: data.positionId,
        deviceTimestamp: data.deviceTimestamp,
        receivedAt: serverNow,
        latitude: data.latitude,
        longitude: data.longitude,
        accuracy: data.accuracy,
        speed: data.speed,
        heading: data.heading,
        hdop: data.hdop,
        satellites: data.satellites,
      });
      inserted++;
      results.push({ positionId: data.positionId, status: "inserted", locationId: created.id });
      // Keep track of the newest GNSS timestamp in this batch
      if (!latestInsertedDeviceTimestamp || data.deviceTimestamp > latestInsertedDeviceTimestamp) {
        latestInsertedDeviceTimestamp = data.deviceTimestamp;
        latestInserted = { latitude: data.latitude, longitude: data.longitude, measuredAt: data.deviceTimestamp };
      }
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        duplicate++;
        results.push({ positionId: data.positionId, status: "duplicate" });
      } else {
        // Unexpected DB error mid-batch — positions already inserted are preserved
        // Unprocessed positions are NOT in results → firmware will retry them
        console.error("[SentriX] Sync DB error mid-batch:", err instanceof Error ? err.message : String(err));
        // Return 207 with partial results so firmware can reconcile
        res.status(207).json({
          processed: results.length,
          inserted,
          duplicate,
          invalid,
          too_old,
          error: "DB_ERROR_PARTIAL",
          results,
        });
        return;
      }
    }
  }

  // After processing all positions: update contact + recovery events.
  // Pass the most recent inserted deviceTimestamp so lastGnssAt advances
  // to the newest GNSS fix in this batch (repository applies GREATEST logic).
  try {
    await telemetryRepository.updateContactAndCheckRecovery({
      deviceId: device.deviceId,
      vehicleId: device.vehicleId,
      serverNow,
      deviceTimestamp: latestInsertedDeviceTimestamp,
      checkGnssRecovery:
        latestInsertedDeviceTimestamp !== undefined &&
        isMeasurementRecent(latestInsertedDeviceTimestamp, serverNow),
      checkCommRecovery: true,
      isSync: true,
    });
  } catch (err) {
    console.error("[SentriX] Sync recovery update failed:", err instanceof Error ? err.message : String(err));
  }

  // Zona do modo Oficina, com a posição mais recente deste lote (nunca lança).
  if (latestInserted) await vehicleModeService.checkZone(device.vehicleId, latestInserted);

  res.status(207).json({
    success: true,
    processed: results.length,
    inserted,
    duplicate,
    invalid,
    too_old,
    results,
  });
}

// ── Sync-Events ───────────────────────────────────────────────────────────────

export type SyncEventResult =
  | { eventId: string; status: "inserted"; eventDbId: number; warning?: true }
  | { eventId: string; status: "duplicate" }
  | { eventId: string; status: "error"; reason: string }
  | { eventId: string; status: "too_old" };

export async function syncEvents(req: Request, res: Response): Promise<void> {
  const device = req.device!;
  const body = req.body ?? {};

  if (!Array.isArray(body.events)) {
    res.status(400).json({ success: false, message: "events deve ser um array." });
    return;
  }

  if (body.events.length === 0) {
    res.status(400).json({ success: false, message: "O array events não pode estar vazio." });
    return;
  }

  if (body.events.length > 100) {
    res.status(400).json({ success: false, message: "Máximo de 100 eventos por pedido." });
    return;
  }

  const protocolVersion =
    typeof body.protocolVersion === "string" ? body.protocolVersion : undefined;

  const serverNow = new Date();
  const results: SyncEventResult[] = [];
  let inserted = 0;
  let duplicate = 0;
  let invalid = 0;
  let too_old = 0;
  // Track highest sequenceNumber across inserted + duplicate events for firmware feedback.
  let lastConfirmedSequence: number | undefined;

  for (const item of body.events) {
    const rawEventId =
      item && typeof item === "object"
        ? String((item as Record<string, unknown>).eventId ?? "?")
        : "?";

    const validationResult = validateSyncEventItem(item);

    if (!validationResult.ok) {
      if (validationResult.code === "TIMESTAMP_TOO_OLD") {
        too_old++;
        results.push({ eventId: rawEventId, status: "too_old" });
      } else {
        invalid++;
        results.push({ eventId: rawEventId, status: "error", reason: validationResult.code });
      }
      continue;
    }

    const data = validationResult.data;

    try {
      const result = await telemetryRepository.syncEventIdempotentInsert({
        vehicleId: device.vehicleId,
        deviceId: device.deviceId,
        type: data.type as VehicleEventType,
        occurredAt: data.deviceTimestamp,
        eventId: data.eventId,
        sequenceNumber: data.sequenceNumber,
        protocolVersion,
        extra: data.extra,
      });

      if (!result.inserted) {
        duplicate++;
        results.push({ eventId: data.eventId, status: "duplicate" });
      } else {
        inserted++;
        results.push({ eventId: data.eventId, status: "inserted", eventDbId: result.eventDbId, ...(data.warning ? { warning: true as const } : {}) });
        // Bloqueio de sinal provável registado pelo dispositivo: aviso ao dono (nunca falha o pedido).
        await notifyJammingIfLikely({
          eventDbId: result.eventDbId,
          type: data.type,
          vehicleId: device.vehicleId,
          deviceId: device.deviceId,
          occurredAt: data.deviceTimestamp,
          extra: data.extra,
        });
        // Sensores do veículo com alert:true (decidido pelo modo no dispositivo): aviso ao dono.
        await notifySensorEvent({
          eventDbId: result.eventDbId,
          type: data.type,
          vehicleId: device.vehicleId,
          deviceId: device.deviceId,
          occurredAt: data.deviceTimestamp,
          extra: data.extra,
        });
        // "Ninguém fica para trás": alguém ficou no carro (abre/atualiza/fecha o alerta; nunca falha o pedido).
        await occupantAlertService.handleDeviceEvent({
          eventDbId: result.eventDbId,
          type: data.type,
          vehicleId: device.vehicleId,
          deviceId: device.deviceId,
          occurredAt: data.deviceTimestamp,
          extra: data.extra,
        });
        // Imobilizador: estado do relé e desbloqueio pela chave do telemóvel (nunca falha o pedido).
        await immobilizerService.handleDeviceEvent({
          vehicleId: device.vehicleId,
          type: data.type,
          extra: (data.extra ?? null) as Record<string, unknown> | null,
        });
      }

      // Track highest confirmed sequenceNumber (inserted or duplicate = server has it)
      if (data.sequenceNumber !== undefined) {
        if (lastConfirmedSequence === undefined || data.sequenceNumber > lastConfirmedSequence) {
          lastConfirmedSequence = data.sequenceNumber;
        }
      }
    } catch (err) {
      console.error("[SentriX] SyncEvents DB error:", err instanceof Error ? err.message : String(err));
      res.status(207).json({
        serverTimestamp: serverNow.toISOString(),
        processed: results.length,
        unprocessed: body.events.length - results.length,
        inserted, duplicate, invalid, too_old,
        error: "DB_ERROR_PARTIAL",
        results,
      });
      return;
    }
  }

  res.status(207).json({
    success: true,
    serverTimestamp: serverNow.toISOString(),
    processed: results.length,
    inserted,
    duplicate,
    invalid,
    too_old,
    ...(lastConfirmedSequence !== undefined ? { lastConfirmedSequence } : {}),
    results,
  });
}
