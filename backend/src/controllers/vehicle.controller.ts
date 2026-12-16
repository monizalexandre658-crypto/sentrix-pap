import { Request, Response } from "express";
import { Prisma } from "../generated/prisma/client";
import { DeviceClaimError } from "../errors/device-claim-error";
import { ValidationError } from "../errors/validation-error";
import { DocumentReadError } from "../errors/document-read-error";
import { isPdfBuffer } from "../config/multer";
import { writeAuditSafely } from "../services/audit.service";
import {
  RegistrationDocumentError,
  vehicleDocumentComparisonService,
} from "../services/verification/vehicle-document-comparison.service";
import { VehicleActiveTheftError, VehicleService } from "../services/vehicle.service";
import { VehicleEventService } from "../services/events/vehicle-event.service";
import { deviceClaimService } from "../services/device-claim.service";
import {
  parseClaimCredentials,
  parseVehicleCreate,
  parseVehicleUpdate,
} from "../services/vehicle/vehicle-input";

const vehicleService = new VehicleService();
const vehicleEventService = new VehicleEventService();

export class VehicleController {
  async create(req: Request, res: Response) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Não autenticado.",
        });
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const profile = parseVehicleCreate(body);
      const { serial, claimCode } = parseClaimCredentials(body);

      await deviceClaimService.assertClaimable(userId, serial, claimCode);

      if (!req.file) {
        throw new RegistrationDocumentError("DOCUMENT_REQUIRED");
      }
      if (req.file.size === 0 || !isPdfBuffer(req.file.buffer)) {
        throw new DocumentReadError("NOT_PDF");
      }

      const verification = await vehicleDocumentComparisonService.checkForRegistration(
        {
          plate: profile.plate,
          brand: profile.brand,
          model: profile.model,
          color: profile.color ?? null,
          year: profile.year ?? null,
          country: profile.country ?? null,
        },
        req.file.buffer,
      );

      const vehicle = await deviceClaimService.claimAndCreateVehicle(
        userId,
        profile,
        serial,
        claimCode,
        verification,
      );

      return res.status(201).json({
        success: true,
        vehicle,
      });
    } catch (error: unknown) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      if (error instanceof DeviceClaimError) {
        return res.status(error.status).json({ success: false, code: error.code, message: error.message });
      }
      if (error instanceof RegistrationDocumentError) {
        // Só o código: os valores do documento não ficam na auditoria.
        await writeAuditSafely({ action: "DEVICE_CLAIM", outcome: error.code, userId: req.user?.userId });
        return res.status(error.status).json({ success: false, code: error.code, message: error.message, rows: error.rows });
      }
      if (error instanceof DocumentReadError) {
        return res.status(error.status).json({ success: false, code: error.code, message: error.message });
      }

      console.error("Erro ao criar veículo:", error instanceof Error ? error.message : String(error));

      return res.status(500).json({
        success: false,
        message: "Erro ao criar veículo.",
      });
    }
  }

  async getMyVehicles(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Não autenticado.",
        });
      }

      const vehicles =
        await vehicleService.getVehiclesByUserId(
          userId,
        );

      return res.status(200).json({
        success: true,
        vehicles,
      });
    } catch (error: unknown) {
      console.error("Erro ao obter veículos:", error);

      return res.status(500).json({
        success: false,
        message: "Erro ao obter veículos.",
      });
    }
  }

  async getById(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Não autenticado.",
        });
      }

      const vehicleId = Number(req.params.id);

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message: "ID do veículo inválido.",
        });
      }

      const vehicle =
        await vehicleService.getVehicleById(
          vehicleId,
          userId,
        );

      return res.status(200).json({
        success: true,
        vehicle,
      });
    } catch (error: unknown) {
      console.error(error);

      const message =
        error instanceof Error ? error.message : undefined;

      if (message === "Veículo não encontrado.") {
        return res.status(404).json({
          success: false,
          message,
        });
      }

      console.error("Erro ao obter veículo:", error);

      return res.status(500).json({
        success: false,
        message: "Erro ao obter veículo.",
      });
    }
  }

  async getVerification(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Não autenticado.",
        });
      }

      const vehicleId = Number(req.params.id);

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message: "ID do veículo inválido.",
        });
      }

      const vehicle =
        await vehicleService.getVerificationById(
          vehicleId,
          userId,
        );

      return res.status(200).json({
        success: true,
        vehicle,
      });
    } catch (error: unknown) {
      console.error(error);

      const message =
        error instanceof Error ? error.message : undefined;

      if (message === "Veículo não encontrado.") {
        return res.status(404).json({
          success: false,
          message,
        });
      }

      console.error("Erro ao obter estado da verificação:", error);

      return res.status(500).json({
        success: false,
        message: "Erro ao obter estado da verificação.",
      });
    }
  }

  async update(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Não autenticado.",
        });
      }

      const vehicleId = Number(req.params.id);

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message: "ID do veículo inválido.",
        });
      }

      const vehicle =
        await vehicleService.updateVehicle(
          vehicleId,
          userId,
          parseVehicleUpdate((req.body ?? {}) as Record<string, unknown>),
        );

      return res.status(200).json({
        success: true,
        vehicle,
      });
    } catch (error: unknown) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return res.status(409).json({
          success: false,
          code: "PLATE_TAKEN",
          message: "Já existe um veículo registado com esta matrícula.",
        });
      }

      console.error(error);

      const message =
        error instanceof Error ? error.message : undefined;

      if (message === "Veículo não encontrado.") {
        return res.status(404).json({
          success: false,
          message,
        });
      }

      console.error("Erro ao atualizar veículo:", error);

      return res.status(500).json({
        success: false,
        message: "Erro ao atualizar veículo.",
      });
    }
  }

  async delete(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Não autenticado.",
        });
      }

      const vehicleId = Number(req.params.id);

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message: "ID do veículo inválido.",
        });
      }

      await vehicleService.deleteVehicle(
        vehicleId,
        userId,
      );

      return res.status(200).json({
        success: true,
        message: "Veículo eliminado com sucesso.",
      });
    } catch (error: unknown) {
      if (error instanceof VehicleActiveTheftError) {
        return res.status(409).json({ success: false, code: "THEFT_ACTIVE", message: error.message });
      }

      console.error(error);

      const message =
        error instanceof Error ? error.message : undefined;

      if (message === "Veículo não encontrado.") {
        return res.status(404).json({
          success: false,
          message,
        });
      }

      console.error("Erro ao eliminar veículo:", error);

      return res.status(500).json({
        success: false,
        message: "Erro ao eliminar veículo.",
      });
    }
  }
}

export const vehicleController =
  new VehicleController();

export async function getVehicleLocation(
  req: Request,
  res: Response,
) {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Não autenticado.",
      });
    }

    const vehicleId = Number(req.params.id);

    if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
      return res.status(400).json({
        success: false,
        message: "ID do veículo inválido.",
      });
    }

    const response = await vehicleService.getLatestLocation(vehicleId, userId);

    return res.status(200).json({
      success: true,
      ...response,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : undefined;

    if (message === "Veículo não encontrado.") {
      return res.status(404).json({
        success: false,
        message,
      });
    }

    console.error("Erro ao obter localização do veículo:", error);
    return res.status(500).json({
      success: false,
      message: "Erro ao obter localização do veículo.",
    });
  }
}

export async function getVehicleEvents(
  req: Request,
  res: Response,
) {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Não autenticado.",
      });
    }

    const vehicleId = Number(req.params.id);

    if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
      return res.status(400).json({
        success: false,
        message: "ID do veículo inválido.",
      });
    }

    // Verifica que o veículo pertence ao utilizador autenticado
    try {
      await vehicleService.getVehicleById(vehicleId, userId);
    } catch {
      return res.status(404).json({
        success: false,
        message: "Veículo não encontrado.",
      });
    }

    const limitParam = Number(req.query.limit);
    const limit = Number.isInteger(limitParam) && limitParam > 0 && limitParam <= 100
      ? limitParam
      : 50;

    const events = await vehicleEventService.getRecentVehicleEvents(vehicleId, limit);

    return res.status(200).json({
      success: true,
      events,
      total: events.length,
      limit,
    });
  } catch (error: unknown) {
    console.error("Erro ao obter eventos do veículo:", error);
    return res.status(500).json({
      success: false,
      message: "Erro ao obter eventos do veículo.",
    });
  }
}