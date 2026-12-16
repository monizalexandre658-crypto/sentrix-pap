import type { LocationRow } from "../../repositories/vehicle-location.repository";

const DEFAULT_RECENT_MS = 2 * 60 * 1000;

// Até haver calibração com hardware real, este limiar é provisório e pode ser ajustado por ambiente.
export function getLocationRecentMs(): number {
  const parsed = Number(process.env.LOCATION_RECENT_MS);
  return Number.isInteger(parsed) && parsed >= 10_000 ? parsed : DEFAULT_RECENT_MS;
}

export function isMeasurementRecent(measuredAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - measuredAt.getTime() <= getLocationRecentMs();
}

export interface LocationView {
  id: number;
  vehicleId: number;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  hdop: number | null;
  satellites: number | null;
  /** Momento da medição: a hora do dispositivo ou, numa posição manual, a da receção. */
  measuredAt: string;
  measuredAtSource: "DEVICE" | "SERVER_RECEPTION";
  receivedAt: string;
  /** Hora de armazenamento. */
  createdAt: string;
  source: "DEVICE" | "MANUAL";
  ageMs: number;
  deliveryDelayMs: number;
  freshness: "RECENT" | "STALE";
  /** A posição chegou bem depois de ser medida, por exemplo depois de uma falha de rede. */
  delayedSync: boolean;
}

export function toLocationView(row: LocationRow, now: Date = new Date()): LocationView {
  const measuredAt = row.deviceTimestamp ?? row.receivedAt;
  const ageMs = Math.max(0, now.getTime() - measuredAt.getTime());
  const deliveryDelayMs = Math.max(0, row.receivedAt.getTime() - measuredAt.getTime());
  const recentMs = getLocationRecentMs();

  return {
    id: row.id,
    vehicleId: row.vehicleId,
    latitude: row.latitude,
    longitude: row.longitude,
    accuracy: row.accuracy,
    speed: row.speed,
    heading: row.heading,
    hdop: row.hdop,
    satellites: row.satellites,
    measuredAt: measuredAt.toISOString(),
    measuredAtSource: row.deviceTimestamp ? "DEVICE" : "SERVER_RECEPTION",
    receivedAt: row.receivedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    source: row.deviceId === null ? "MANUAL" : "DEVICE",
    ageMs,
    deliveryDelayMs,
    freshness: ageMs <= recentMs ? "RECENT" : "STALE",
    delayedSync: deliveryDelayMs > recentMs,
  };
}

interface DeviceTimes {
  lastContactAt: Date | null;
  lastGnssAt: Date | null;
  lastSyncAt: Date | null;
}

export function buildLocationResponse(row: LocationRow | null, device: DeviceTimes | null) {
  const now = new Date();
  return {
    location: row ? toLocationView(row, now) : null,
    serverTime: now.toISOString(),
    recentThresholdMs: getLocationRecentMs(),
    device: device
      ? {
          lastContactAt: device.lastContactAt?.toISOString() ?? null,
          lastGnssAt: device.lastGnssAt?.toISOString() ?? null,
          lastSyncAt: device.lastSyncAt?.toISOString() ?? null,
        }
      : null,
  };
}
