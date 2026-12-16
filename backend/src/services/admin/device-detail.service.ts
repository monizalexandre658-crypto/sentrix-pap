import { prisma } from "../../lib/prisma";
import { getRedis } from "../../lib/redis";
import { redisNamespace } from "../../lib/redis-namespace";
import type { Prisma } from "../../generated/prisma/client";
import { queryLocations } from "../../repositories/vehicle-location.repository";
import { getHealthReport } from "../telemetry/device-health.store";
import { toLocationView } from "../location/location-view";
import { writeAuditSafely } from "../audit.service";
import { AdminError, ONLINE_WINDOW_MS, PAGE_SIZE } from "./admin.service";

// Detalhe de um dispositivo para a administração: só dados que existem (sem valores inventados).
const MAX_POSITIONS = 200;
const DEFAULT_POSITIONS = 50;
// Abrir o detalhe mostra a localização de um cliente: auditado, no máximo uma vez a cada 10 min por dispositivo.
const VIEW_AUDIT_EVERY_S = 10 * 60;

function pageOf(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
}

async function auditView(adminId: number, deviceId: number) {
  try {
    const first = await getRedis().set(`${redisNamespace()}:admin_device_view:${adminId}:${deviceId}`, "1", "EX", VIEW_AUDIT_EVERY_S, "NX");
    if (first !== "OK") return;
  } catch {
    // Sem Redis regista sempre.
  }
  await writeAuditSafely({ action: "ADMIN_DEVICE_VIEWED", outcome: "OK", userId: adminId, deviceId });
}

async function deviceOr404(deviceId: number) {
  const device = await prisma.device.findUnique({ where: { id: deviceId }, select: { id: true, vehicleId: true } });
  if (!device) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");
  return device;
}

export const deviceDetailService = {
  async detail(adminId: number, deviceId: number, now = new Date()) {
    const d = await prisma.device.findUnique({
      where: { id: deviceId },
      select: {
        id: true, serial: true, createdAt: true, updatedAt: true, lastContactAt: true, lastGnssAt: true, lastSyncAt: true,
        tokenHash: true, vehicleId: true, shippedAt: true, shippedReference: true,
        claimCodeHash: true, claimCodeIssuedAt: true, claimCodeExpiresAt: true, claimCodeUsedAt: true,
        vehicle: {
          select: {
            id: true, plate: true, brand: true, model: true, year: true, color: true, trustState: true, immobilizerState: true,
            verificationStatus: true, user: { select: { id: true, name: true, email: true } },
            modeState: { select: { mode: true } },
          },
        },
        session: { select: { sessionVersion: true, cloneSuspected: true, lastAdvanceUncertain: true, updatedAt: true } },
        keys: { select: { revoked: true } },
      },
    });
    if (!d) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");

    const daySince = new Date(now.getTime() - 24 * 3600_000);
    const [health, latest, events24h, positions24h, envelopes] = await Promise.all([
      getHealthReport(d.id).catch(() => null),
      d.vehicleId ? queryLocations(prisma, d.vehicleId, 1).then((r) => r[0] ?? null) : Promise.resolve(null),
      d.vehicleId ? prisma.vehicleEvent.count({ where: { vehicleId: d.vehicleId, occurredAt: { gte: daySince } } }) : Promise.resolve(0),
      d.vehicleId ? prisma.vehicleLocation.count({ where: { vehicleId: d.vehicleId, receivedAt: { gte: daySince } } }) : Promise.resolve(0),
      prisma.deviceEnvelope.count({ where: { deviceId: d.id } }).catch(() => null),
    ]);
    await auditView(adminId, d.id);

    const claimState = d.claimCodeUsedAt || d.vehicle ? "USED"
      : !d.claimCodeHash ? "NONE"
      : d.claimCodeExpiresAt && d.claimCodeExpiresAt <= now ? "EXPIRED" : "ACTIVE";

    return {
      serverTime: now.toISOString(),
      onlineWindowMinutes: ONLINE_WINDOW_MS / 60_000,
      device: {
        id: d.id,
        serial: d.serial,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        lastContactAt: d.lastContactAt,
        lastGnssAt: d.lastGnssAt,
        lastSyncAt: d.lastSyncAt,
        online: Boolean(d.lastContactAt && d.lastContactAt.getTime() >= now.getTime() - ONLINE_WINDOW_MS),
        provisioned: d.tokenHash !== null,
        stage: d.vehicle ? "ASSOCIATED" : d.shippedAt ? "SHIPPED" : "STOCK",
        shipping: { shippedAt: d.shippedAt, reference: d.shippedReference },
        claim: { state: claimState, issuedAt: d.claimCodeIssuedAt, expiresAt: d.claimCodeExpiresAt, usedAt: d.claimCodeUsedAt },
      },
      vehicle: d.vehicle
        ? {
            id: d.vehicle.id, plate: d.vehicle.plate, brand: d.vehicle.brand, model: d.vehicle.model, year: d.vehicle.year,
            color: d.vehicle.color, trustState: d.vehicle.trustState, immobilizerState: d.vehicle.immobilizerState,
            verificationStatus: d.vehicle.verificationStatus, mode: d.vehicle.modeState?.mode ?? null,
            owner: d.vehicle.user,
          }
        : null,
      // Sessão criptográfica do dispositivo (V6.5): versão, suspeita de clonagem e chaves.
      security: {
        session: d.session,
        keys: { total: d.keys.length, revoked: d.keys.filter((k) => k.revoked).length },
        // Envelopes cifrados recebidos deste dispositivo (todos, não só os pendentes).
        envelopes,
      },
      // Último relatório de saúde (Redis, 30 dias). Sem relatório: null — o painel mostra "Sem dados".
      health,
      location: latest ? toLocationView(latest, now) : null,
      activity: { events24h, positions24h },
    };
  },

  async positions(deviceId: number, rawLimit: unknown, now = new Date()) {
    const device = await deviceOr404(deviceId);
    const n = Number(rawLimit);
    const limit = Number.isInteger(n) && n >= 1 && n <= MAX_POSITIONS ? n : DEFAULT_POSITIONS;
    if (!device.vehicleId) return { serverTime: now.toISOString(), items: [] };
    const rows = await queryLocations(prisma, device.vehicleId, limit);
    return { serverTime: now.toISOString(), items: rows.map((r) => toLocationView(r, now)) };
  },

  async events(deviceId: number, rawPage: unknown) {
    const device = await deviceOr404(deviceId);
    const page = pageOf(rawPage);
    if (!device.vehicleId) return { page, pageSize: PAGE_SIZE, total: 0, items: [] };
    const where = { vehicleId: device.vehicleId };
    const [total, items] = await Promise.all([
      prisma.vehicleEvent.count({ where }),
      prisma.vehicleEvent.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true, type: true, source: true, occurredAt: true, createdAt: true,
          latitude: true, longitude: true, speed: true, previousTrustState: true, newTrustState: true,
        },
      }),
    ]);
    return { page, pageSize: PAGE_SIZE, total, items };
  },

  // Registos de auditoria deste dispositivo e do veículo associado.
  async audit(deviceId: number, rawPage: unknown) {
    const device = await deviceOr404(deviceId);
    const page = pageOf(rawPage);
    const or: Prisma.AuditLogWhereInput[] = [{ deviceId }];
    if (device.vehicleId) or.push({ vehicleId: device.vehicleId });
    const where: Prisma.AuditLogWhereInput = { OR: or };
    const [total, rows] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({ where, orderBy: { id: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    ]);
    const ids = [...new Set(rows.map((r) => r.userId).filter((v): v is number => v !== null))];
    const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
    const emailOf = new Map(users.map((u) => [u.id, u.email]));
    return {
      page, pageSize: PAGE_SIZE, total,
      items: rows.map((r) => ({ ...r, userEmail: r.userId !== null ? emailOf.get(r.userId) ?? null : null })),
    };
  },
};
