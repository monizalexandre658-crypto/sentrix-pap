import { prisma } from "../../lib/prisma";
import { getRedis } from "../../lib/redis";
import { redisNamespace } from "../../lib/redis-namespace";
import type { LocationRow } from "../../repositories/vehicle-location.repository";
import { getLocationRecentMs, toLocationView } from "../location/location-view";
import { writeAuditSafely } from "../audit.service";
import { ONLINE_WINDOW_MS } from "./admin.service";

// A mesma tolerância e a mesma ordem que a posição atual do dono (vehicle-location.repository).
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const MAX_VEHICLES = 1000;
const MAX_EVENTS = 50;
const DEFAULT_EVENTS = 15;
// Ver a frota mostra a localização de clientes: fica na auditoria, no máximo uma vez a cada 10 min por pessoa
// (o painel atualiza-se sozinho e não deve encher o registo).
const FLEET_AUDIT_EVERY_S = 10 * 60;

export type FleetPositionState = "REALTIME" | "LAST_KNOWN" | "UNAVAILABLE";

async function latestLocations(vehicleIds: number[]): Promise<Map<number, LocationRow>> {
  if (vehicleIds.length === 0) return new Map();
  const latestAllowed = new Date(Date.now() + FUTURE_TOLERANCE_MS);
  const rows = await prisma.$queryRaw<LocationRow[]>`
    SELECT DISTINCT ON ("vehicleId")
           id, "vehicleId", "deviceId", latitude, longitude, accuracy, speed, heading,
           hdop, satellites, "deviceTimestamp", "receivedAt", "createdAt"
    FROM "VehicleLocation"
    WHERE "vehicleId" = ANY(${vehicleIds})
      AND COALESCE("deviceTimestamp", "receivedAt") <= ${latestAllowed}
    ORDER BY "vehicleId", COALESCE("deviceTimestamp", "receivedAt") DESC, id DESC
  `;
  return new Map(rows.map((r) => [r.vehicleId, r]));
}

async function auditFleetView(adminId: number) {
  try {
    const key = `${redisNamespace()}:admin_fleet_audit:${adminId}`;
    const first = await getRedis().set(key, "1", "EX", FLEET_AUDIT_EVERY_S, "NX");
    if (first !== "OK") return;
  } catch {
    // Sem Redis regista sempre: mais vale repetir do que perder o registo.
  }
  await writeAuditSafely({ action: "ADMIN_FLEET_VIEWED", outcome: "OK", userId: adminId });
}

export const fleetService = {
  async fleet(adminId: number, now = new Date()) {
    const vehicles = await prisma.vehicle.findMany({
      orderBy: { id: "asc" },
      take: MAX_VEHICLES,
      select: {
        id: true, plate: true, brand: true, model: true, trustState: true, immobilizerState: true,
        user: { select: { id: true, name: true } },
        device: { select: { id: true, serial: true, lastContactAt: true, lastGnssAt: true } },
      },
    });
    const locations = await latestLocations(vehicles.map((v) => v.id));
    const onlineSince = now.getTime() - ONLINE_WINDOW_MS;
    await auditFleetView(adminId);

    const items = vehicles.map((v) => {
      const row = locations.get(v.id);
      const location = row ? toLocationView(row, now) : null;
      const online = v.device?.lastContactAt ? v.device.lastContactAt.getTime() >= onlineSince : false;
      // Tempo real: posição recente E dispositivo a comunicar. Uma posição recente de um aparelho calado não conta.
      const positionState: FleetPositionState = !location
        ? "UNAVAILABLE"
        : location.freshness === "RECENT" && online ? "REALTIME" : "LAST_KNOWN";
      return {
        id: v.id,
        plate: v.plate,
        brand: v.brand,
        model: v.model,
        trustState: v.trustState,
        immobilizerState: v.immobilizerState,
        owner: { id: v.user.id, name: v.user.name },
        device: v.device
          ? { id: v.device.id, serial: v.device.serial, online, lastContactAt: v.device.lastContactAt, lastGnssAt: v.device.lastGnssAt }
          : null,
        positionState,
        location: location && {
          latitude: location.latitude,
          longitude: location.longitude,
          speed: location.speed,
          heading: location.heading,
          accuracy: location.accuracy,
          measuredAt: location.measuredAt,
          ageMs: location.ageMs,
        },
      };
    });

    return {
      serverTime: now.toISOString(),
      recentThresholdMs: getLocationRecentMs(),
      onlineWindowMinutes: ONLINE_WINDOW_MS / 60_000,
      truncated: vehicles.length === MAX_VEHICLES,
      items,
    };
  },

  async recentEvents(rawLimit: unknown) {
    const n = Number(rawLimit);
    const limit = Number.isInteger(n) && n >= 1 && n <= MAX_EVENTS ? n : DEFAULT_EVENTS;
    const rows = await prisma.vehicleEvent.findMany({
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      take: limit,
      select: {
        id: true, type: true, source: true, occurredAt: true,
        previousTrustState: true, newTrustState: true,
        vehicle: { select: { id: true, plate: true, brand: true, model: true, trustState: true } },
      },
    });
    return { items: rows };
  },
};
