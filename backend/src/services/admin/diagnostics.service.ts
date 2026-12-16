import { prisma } from "../../lib/prisma";
import { getHealthReport, getHealthReports } from "../telemetry/device-health.store";
import { AdminError, PAGE_SIZE } from "./admin.service";
import { evaluateDiagnostics, type CheckStatus } from "./diagnostics";

// Diagnóstico (F5): por dispositivo (todas as verificações) e a lista de todos com o estado geral.
const MAX_DEVICES = 2000;

async function sensorEvents(vehicleId: number | null) {
  if (!vehicleId) return { motion: null, tamper: null, obd: null };
  const last = (type: "MOVEMENT_DETECTED" | "TAMPER_DETECTED" | "OBD_SESSION_DETECTED") =>
    prisma.vehicleEvent.findFirst({ where: { vehicleId, type }, orderBy: { occurredAt: "desc" }, select: { occurredAt: true } })
      .then((e) => e?.occurredAt ?? null);
  const [motion, tamper, obd] = await Promise.all([last("MOVEMENT_DETECTED"), last("TAMPER_DETECTED"), last("OBD_SESSION_DETECTED")]);
  return { motion, tamper, obd };
}

export const diagnosticsService = {
  async forDevice(deviceId: number, now = new Date()) {
    const d = await prisma.device.findUnique({
      where: { id: deviceId },
      select: {
        id: true, serial: true, vehicleId: true, tokenHash: true, lastContactAt: true, lastGnssAt: true,
        session: { select: { cloneSuspected: true, lastAdvanceUncertain: true } },
      },
    });
    if (!d) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");
    const [health, sensors] = await Promise.all([getHealthReport(d.id).catch(() => null), sensorEvents(d.vehicleId)]);
    const result = evaluateDiagnostics({
      now, lastContactAt: d.lastContactAt, lastGnssAt: d.lastGnssAt, provisioned: d.tokenHash !== null,
      health, session: d.session, sensorEvents: sensors,
    });
    return { serverTime: now.toISOString(), device: { id: d.id, serial: d.serial }, healthReceivedAt: health?.receivedAt ?? null, ...result };
  },

  // Lista de todos os dispositivos com o estado geral e as verificações com problema.
  // (Os sensores ficam de fora aqui: só aparecem no diagnóstico de cada dispositivo.)
  async list(query: { status?: unknown; page?: unknown; q?: unknown }, now = new Date()) {
    const devices = await prisma.device.findMany({
      orderBy: { id: "asc" },
      take: MAX_DEVICES,
      select: {
        id: true, serial: true, tokenHash: true, lastContactAt: true, lastGnssAt: true,
        vehicle: { select: { id: true, plate: true, brand: true, model: true } },
        session: { select: { cloneSuspected: true, lastAdvanceUncertain: true } },
      },
    });
    const reports = await getHealthReports(devices.map((d) => d.id)).catch(() => new Map());
    const q = typeof query.q === "string" ? query.q.trim().toLowerCase().slice(0, 60) : "";

    const all = devices.map((d) => {
      const health = reports.get(d.id) ?? null;
      const { overall, checks } = evaluateDiagnostics({
        now, lastContactAt: d.lastContactAt, lastGnssAt: d.lastGnssAt, provisioned: d.tokenHash !== null,
        health, session: d.session, sensorEvents: { motion: null, tamper: null, obd: null },
      });
      const problems = checks.filter((c) => c.status === "FAIL" || c.status === "WARN")
        .sort((a, b) => (a.status === b.status ? 0 : a.status === "FAIL" ? -1 : 1))
        .map((c) => ({ id: c.id, label: c.label, status: c.status, value: c.value }));
      return {
        id: d.id, serial: d.serial, vehicle: d.vehicle, overall, problems,
        lastContactAt: d.lastContactAt, healthReceivedAt: health?.receivedAt ?? null,
        firmware: health?.health?.firmwareVersion ?? null,
      };
    });

    const counts: Record<CheckStatus, number> = { OK: 0, WARN: 0, FAIL: 0, NODATA: 0 };
    for (const x of all) counts[x.overall]++;

    const wanted = typeof query.status === "string" && ["OK", "WARN", "FAIL", "NODATA"].includes(query.status) ? (query.status as CheckStatus) : null;
    const rank: Record<CheckStatus, number> = { FAIL: 0, WARN: 1, NODATA: 2, OK: 3 };
    const filtered = all
      .filter((x) => !wanted || x.overall === wanted)
      .filter((x) => !q || x.serial.toLowerCase().includes(q) || (x.vehicle?.plate.toLowerCase().includes(q) ?? false))
      .sort((a, b) => rank[a.overall] - rank[b.overall] || b.problems.length - a.problems.length || a.serial.localeCompare(b.serial));

    const n = Number(query.page);
    const page = Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
    return {
      serverTime: now.toISOString(), counts, page, pageSize: PAGE_SIZE, total: filtered.length,
      items: filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    };
  },
};
