import { prisma } from "../lib/prisma";
import type { Prisma } from "../generated/prisma/client";

interface CreateVehicleLocationData {
  vehicleId: number;
  latitude: number;
  longitude: number;
  accuracy?: number;
  speed?: number;
  heading?: number;
}

export interface LocationRow {
  id: number;
  vehicleId: number;
  deviceId: number | null;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  hdop: number | null;
  satellites: number | null;
  deviceTimestamp: Date | null;
  receivedAt: Date;
  createdAt: Date;
}

type QueryClient = Pick<Prisma.TransactionClient, "$queryRaw">;

// A validação aceita 5 minutos de relógio adiantado; acima disso uma linha antiga não pode ficar sempre "mais recente".
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

export async function queryLocations(
  client: QueryClient,
  vehicleId: number,
  limit: number,
): Promise<LocationRow[]> {
  const latestAllowed = new Date(Date.now() + FUTURE_TOLERANCE_MS);

  // Ordena pela hora da medição; o id desempata posições com a mesma hora de forma estável.
  return client.$queryRaw<LocationRow[]>`
    SELECT id, "vehicleId", "deviceId", latitude, longitude, accuracy, speed, heading,
           hdop, satellites, "deviceTimestamp", "receivedAt", "createdAt"
    FROM "VehicleLocation"
    WHERE "vehicleId" = ${vehicleId}
      AND COALESCE("deviceTimestamp", "receivedAt") <= ${latestAllowed}
    ORDER BY COALESCE("deviceTimestamp", "receivedAt") DESC, id DESC
    LIMIT ${limit}
  `;
}

export class VehicleLocationRepository {
  async create(data: CreateVehicleLocationData) {
    return prisma.vehicleLocation.create({
      data: {
        vehicleId: data.vehicleId,
        latitude: data.latitude,
        longitude: data.longitude,
        accuracy: data.accuracy,
        speed: data.speed,
        heading: data.heading,
      },
    });
  }

  async findLatestByVehicleId(vehicleId: number): Promise<LocationRow | null> {
    const rows = await queryLocations(prisma, vehicleId, 1);
    return rows[0] ?? null;
  }

  // Por ordem de medição, para o percurso poder ser desenhado do início para o fim.
  async findHistoryInRange(vehicleId: number, from: Date, to: Date, limit: number): Promise<LocationRow[]> {
    return prisma.$queryRaw<LocationRow[]>`
      SELECT id, "vehicleId", "deviceId", latitude, longitude, accuracy, speed, heading,
             hdop, satellites, "deviceTimestamp", "receivedAt", "createdAt"
      FROM "VehicleLocation"
      WHERE "vehicleId" = ${vehicleId}
        AND COALESCE("deviceTimestamp", "receivedAt") >= ${from}
        AND COALESCE("deviceTimestamp", "receivedAt") < ${to}
      ORDER BY COALESCE("deviceTimestamp", "receivedAt") ASC, id ASC
      LIMIT ${limit}
    `;
  }

  async findHistoryByVehicleId(vehicleId: number, limit = 100): Promise<LocationRow[]> {
    return queryLocations(prisma, vehicleId, limit);
  }
}

export default new VehicleLocationRepository();
