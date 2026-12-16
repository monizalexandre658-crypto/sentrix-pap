
import vehicleLocationRepository from "../repositories/vehicle-location.repository";
import { VehicleRepository } from "../repositories/vehicle.repository";
import { toLocationView } from "./location/location-view";

const MAX_HISTORY_POINTS = 2000;
const MAX_HISTORY_RANGE_MS = 31 * 24 * 60 * 60 * 1000;

export class HistoryVehicleNotFoundError extends Error {
  constructor() {
    super("Veículo não encontrado.");
    this.name = "HistoryVehicleNotFoundError";
  }
}

interface CreateVehicleLocationData {
  vehicleId: number;
  userId: number;
  latitude: number;
  longitude: number;
  accuracy?: number;
  speed?: number;
  heading?: number;
}

export class VehicleLocationService {
  private readonly vehicleRepository = new VehicleRepository();

  async createLocation(data: CreateVehicleLocationData) {
    this.validateCoordinates(data.latitude, data.longitude);

    this.validateOptionalValues(data);

    const vehicle = await this.vehicleRepository.findByIdAndUserId(
      data.vehicleId,
      data.userId,
    );

    if (!vehicle) {
      throw new Error("Veículo não encontrado.");
    }

    return vehicleLocationRepository.create({
      vehicleId: data.vehicleId,
      latitude: data.latitude,
      longitude: data.longitude,
      accuracy: data.accuracy,
      speed: data.speed,
      heading: data.heading,
    });
  }

  async getLatestLocation(vehicleId: number, userId: number) {
    const vehicle = await this.vehicleRepository.findByIdAndUserId(
      vehicleId,
      userId,
    );

    if (!vehicle) {
      throw new Error("Veículo não encontrado.");
    }

    const row = await vehicleLocationRepository.findLatestByVehicleId(vehicleId);
    return row ? toLocationView(row) : null;
  }

  async getLocationHistory(vehicleId: number, userId: number) {
    const vehicle = await this.vehicleRepository.findByIdAndUserId(
      vehicleId,
      userId,
    );

    if (!vehicle) {
      throw new Error("Veículo não encontrado.");
    }

    const rows = await vehicleLocationRepository.findHistoryByVehicleId(vehicleId);
    return rows.map((row) => toLocationView(row));
  }

  async getLocationHistoryInRange(vehicleId: number, userId: number, from: Date, to: Date) {
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
      throw new Error("As datas do período são inválidas.");
    }
    if (from.getTime() >= to.getTime()) {
      throw new Error("O início do período tem de ser anterior ao fim.");
    }
    if (to.getTime() - from.getTime() > MAX_HISTORY_RANGE_MS) {
      throw new Error("O período não pode ser superior a 31 dias.");
    }

    const vehicle = await this.vehicleRepository.findByIdAndUserId(vehicleId, userId);
    if (!vehicle) throw new HistoryVehicleNotFoundError();

    const rows = await vehicleLocationRepository.findHistoryInRange(vehicleId, from, to, MAX_HISTORY_POINTS + 1);

    return {
      locations: rows.slice(0, MAX_HISTORY_POINTS).map((row) => toLocationView(row)),
      truncated: rows.length > MAX_HISTORY_POINTS,
    };
  }

  private validateCoordinates(latitude: number, longitude: number) {
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      throw new Error("A latitude deve ser um número entre -90 e 90.");
    }

    if (
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180
    ) {
      throw new Error("A longitude deve ser um número entre -180 e 180.");
    }
  }

  private validateOptionalValues(data: CreateVehicleLocationData) {
    if (
      data.accuracy !== undefined &&
      (!Number.isFinite(data.accuracy) || data.accuracy < 0)
    ) {
      throw new Error("A precisão é inválida.");
    }

    if (
      data.speed !== undefined &&
      (!Number.isFinite(data.speed) || data.speed < 0)
    ) {
      throw new Error("A velocidade é inválida.");
    }

    if (
      data.heading !== undefined &&
      (!Number.isFinite(data.heading) ||
        data.heading < 0 ||
        data.heading > 360)
    ) {
      throw new Error("A direção deve estar entre 0 e 360 graus.");
    }
  }
}

export default new VehicleLocationService();