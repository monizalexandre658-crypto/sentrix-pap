import { VehicleRepository } from "../repositories/vehicle.repository";
import vehicleLocationRepository from "../repositories/vehicle-location.repository";
import { buildLocationResponse } from "./location/location-view";
import { theftDeclarationService } from "./theft/theft-declaration.service";
import { writeAuditSafely } from "./audit.service";
import type { VehicleProfileInput } from "./vehicle/vehicle-input";

const COMPARED_FIELDS = ["plate", "brand", "model", "color", "year", "country"] as const;

export class VehicleActiveTheftError extends Error {
  constructor() {
    super("Não é possível eliminar um veículo com uma declaração de roubo ativa.");
    this.name = "VehicleActiveTheftError";
  }
}

export class VehicleService {
  private vehicleRepository: VehicleRepository;

  constructor() {
    this.vehicleRepository = new VehicleRepository();
  }

  async getVehiclesByUserId(userId: number) {
    return this.vehicleRepository.findByUserId(userId);
  }

  async getVehicleById(
    vehicleId: number,
    userId: number,
  ) {
    const vehicle =
      await this.vehicleRepository.findByIdAndUserId(
        vehicleId,
        userId,
      );

    if (!vehicle) {
      throw new Error("Veículo não encontrado.");
    }

    return vehicle;
  }


  async getVerificationById(
    vehicleId: number,
    userId: number,
  ) {
    const vehicle =
      await this.vehicleRepository.findVerificationByIdAndUserId(
        vehicleId,
        userId,
      );

    if (!vehicle) {
      throw new Error("Veículo não encontrado.");
    }

    return vehicle;
  }

  async updateVehicle(
    vehicleId: number,
    userId: number,
    data: Partial<VehicleProfileInput>,
  ) {
    const vehicle =
      await this.vehicleRepository.findByIdAndUserId(
        vehicleId,
        userId,
      );

    if (!vehicle) {
      throw new Error("Veículo não encontrado.");
    }

    // O resultado da comparação diz respeito aos dados antigos; deixa de valer se eles mudarem.
    const comparedDataChanged = COMPARED_FIELDS.some(
      (field) => data[field] !== undefined && data[field] !== vehicle[field],
    );
    const wasCompared =
      vehicle.verificationStatus === "VERIFIED" ||
      vehicle.verificationStatus === "REJECTED";

    await this.vehicleRepository.updateByIdAndUserId(
      vehicleId,
      userId,
      data,
      { resetVerification: comparedDataChanged && wasCompared },
    );

    return this.vehicleRepository.findByIdAndUserId(
      vehicleId,
      userId,
    );
  }

  async deleteVehicle(
    vehicleId: number,
    userId: number,
  ) {
    const vehicle =
      await this.vehicleRepository.findByIdAndUserId(
        vehicleId,
        userId,
      );

    if (!vehicle) {
      throw new Error("Veículo não encontrado.");
    }

    // Eliminar o veículo apaga os eventos em cascata, incluindo a prova do roubo.
    const theft = await theftDeclarationService.getStatus(vehicleId, userId);
    if (theft.active) {
      throw new VehicleActiveTheftError();
    }

    await this.vehicleRepository.deleteByIdAndUserId(
      vehicleId,
      userId,
    );

    await writeAuditSafely({
      action: "VEHICLE_DELETED",
      outcome: "OK",
      userId,
      vehicleId,
      metadata: { plate: vehicle.plate, serial: vehicle.device?.serial ?? null },
    });
  }

  async getLatestLocation(vehicleId: number, userId: number) {
    const vehicle = await this.vehicleRepository.findByIdAndUserId(vehicleId, userId);
    if (!vehicle) {
      throw new Error("Veículo não encontrado.");
    }
    const row = await vehicleLocationRepository.findLatestByVehicleId(vehicleId);
    return buildLocationResponse(row, vehicle.device ?? null);
  }
}
