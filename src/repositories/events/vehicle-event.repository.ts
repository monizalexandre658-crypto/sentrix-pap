import { prisma } from "../../lib/prisma";
import type {
  VehicleEventType,
  EventSource,
  TrustState,
} from "../../generated/prisma/enums";

export interface CreateVehicleEventData {
  vehicleId: number;
  type: VehicleEventType;
  source: EventSource;
  occurredAt?: Date;
  latitude?: number;
  longitude?: number;
  speed?: number;
  previousTrustState?: TrustState;
  newTrustState?: TrustState;
  metadata?: object;
}

export class VehicleEventRepository {
  async create(data: CreateVehicleEventData) {
    return prisma.vehicleEvent.create({
      data: {
        vehicleId: data.vehicleId,
        type: data.type,
        source: data.source,
        occurredAt: data.occurredAt,
        latitude: data.latitude,
        longitude: data.longitude,
        speed: data.speed,
        previousTrustState: data.previousTrustState,
        newTrustState: data.newTrustState,
        metadata: data.metadata,
      },
    });
  }

  async findById(id: number) {
    return prisma.vehicleEvent.findUnique({
      where: {
        id,
      },
    });
  }

  async findByVehicleId(vehicleId: number) {
    return prisma.vehicleEvent.findMany({
      where: {
        vehicleId,
      },
      orderBy: {
        occurredAt: "desc",
      },
    });
  }

  async findRecentByVehicleId(
    vehicleId: number,
    limit: number = 20,
  ) {
    return prisma.vehicleEvent.findMany({
      where: {
        vehicleId,
      },
      orderBy: {
        occurredAt: "desc",
      },
      take: limit,
    });
  }
}