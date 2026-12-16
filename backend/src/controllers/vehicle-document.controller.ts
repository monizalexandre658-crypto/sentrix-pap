import { Request, Response } from "express";
import fs from "fs/promises";
import { isPdfBuffer } from "../config/multer";
import { DocumentReadError } from "../errors/document-read-error";
import { vehicleDocumentExtractionService } from "../services/ocr/vehicle-document-extraction.service";
import { VehicleDocumentService } from "../services/vehicle-document.service";
import {
  ComparisonVehicleNotFoundError,
  vehicleDocumentComparisonService,
} from "../services/verification/vehicle-document-comparison.service";
import { DocumentType } from "../generated/prisma/enums";

export class VehicleDocumentController {
  private vehicleDocumentService: VehicleDocumentService;

  constructor() {
    this.vehicleDocumentService =
      new VehicleDocumentService();
  }



  async extract(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Utilizador não autenticado.",
        });
      }

      if (!req.file) {
        throw new DocumentReadError("FILE_MISSING");
      }

      if (req.file.size === 0 || !isPdfBuffer(req.file.buffer)) {
        throw new DocumentReadError("NOT_PDF");
      }

      const extraction =
        await vehicleDocumentExtractionService.extract(
          userId,
          req.file.buffer,
        );

      return res.status(200).json({
        success: true,
        extraction,
      });
    } catch (error) {
      if (error instanceof DocumentReadError) {
        return res.status(error.status).json({
          success: false,
          code: error.code,
          message: error.message,
        });
      }

      // Só o nome do erro: a mensagem de uma biblioteca pode conter conteúdo do documento.
      console.error(
        "Erro na leitura do documento:",
        error instanceof Error ? error.name : "desconhecido",
      );

      return res.status(500).json({
        success: false,
        message: "Não foi possível ler o documento. Tente novamente ou preencha os dados manualmente.",
      });
    }
  }

  async compare(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Utilizador não autenticado.",
        });
      }

      const vehicleId = Number(req.params.id);

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message: "ID do veículo inválido.",
        });
      }

      if (!req.file) {
        throw new DocumentReadError("FILE_MISSING");
      }

      if (req.file.size === 0 || !isPdfBuffer(req.file.buffer)) {
        throw new DocumentReadError("NOT_PDF");
      }

      const comparison =
        await vehicleDocumentComparisonService.compare(
          vehicleId,
          userId,
          req.file.buffer,
        );

      return res.status(200).json({
        success: true,
        comparison,
      });
    } catch (error) {
      if (error instanceof ComparisonVehicleNotFoundError) {
        return res.status(404).json({
          success: false,
          message: error.message,
        });
      }

      if (error instanceof DocumentReadError) {
        return res.status(error.status).json({
          success: false,
          code: error.code,
          message: error.message,
        });
      }

      console.error(
        "Erro na comparação do documento:",
        error instanceof Error ? error.name : "desconhecido",
      );

      return res.status(500).json({
        success: false,
        message: "Não foi possível comparar o documento. Tente novamente.",
      });
    }
  }

  async upload(
    req: Request,
    res: Response,
  ) {
    try {

      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message:
            "Utilizador não autenticado.",
        });
      }


      const vehicleId = Number(
        req.params.id,
      );

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message:
            "ID do veículo inválido.",
        });
      }


      const file = req.file;

      if (!file) {
        return res.status(400).json({
          success: false,
          message:
            "Nenhum ficheiro foi enviado.",
        });
      }


      const type =
        req.body.type ||
        DocumentType.VEHICLE_REGISTRATION;

      if (
        type !==
        DocumentType.VEHICLE_REGISTRATION
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Tipo de documento inválido.",
        });
      }

      const document =
        await this.vehicleDocumentService.createDocument(
          vehicleId,
          userId,
          type,
          file.filename,
          file.originalname,
          file.mimetype,
          file.path,
        );

      return res.status(201).json({
        success: true,
        message:
          "Documento enviado com sucesso.",
        document,
      });
    } catch (error) {
      // O documento não ficou associado a nada: não pode permanecer no disco.
      if (req.file?.path) {
        await fs.unlink(req.file.path).catch(() => {});
      }

      if (
        error instanceof Error &&
        error.message.includes("não pertence")
      ) {
        return res.status(404).json({
          success: false,
          message: "Veículo não encontrado.",
        });
      }

      console.error(
        "Erro ao enviar documento:",
        error instanceof Error ? error.message : "desconhecido",
      );

      return res.status(500).json({
        success: false,
        message: "Erro ao enviar documento.",
      });
    }
  }


  async getByVehicle(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message:
            "Utilizador não autenticado.",
        });
      }

      const vehicleId = Number(
        req.params.id,
      );

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message:
            "ID do veículo inválido.",
        });
      }

      const documents =
        await this.vehicleDocumentService.getDocumentsByVehicleId(
          vehicleId,
          userId,
        );

      return res.status(200).json({
        success: true,
        message:
          "Documentos do veículo obtidos com sucesso.",
        documents,
      });
    } catch (error) {
      console.error(
        "Erro ao obter documentos:",
        error,
      );

      return res.status(404).json({
        success: false,
        message:
          error instanceof Error
            ? error.message
            : "Documentos não encontrados.",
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
          message:
            "Utilizador não autenticado.",
        });
      }

      const vehicleId = Number(
        req.params.id,
      );

      const documentId = Number(
        req.params.documentId,
      );

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message:
            "ID do veículo inválido.",
        });
      }

      if (!Number.isInteger(documentId) || documentId <= 0) {
        return res.status(400).json({
          success: false,
          message:
            "ID do documento inválido.",
        });
      }

      const document =
        await this.vehicleDocumentService.getDocumentById(
          documentId,
          vehicleId,
          userId,
        );

      return res.status(200).json({
        success: true,
        message:
          "Documento obtido com sucesso.",
        document,
      });
    } catch (error) {
      console.error(
        "Erro ao obter documento:",
        error,
      );

      return res.status(404).json({
        success: false,
        message:
          error instanceof Error
            ? error.message
            : "Documento não encontrado.",
      });
    }
  }



  async verify(
    req: Request,
    res: Response,
  ) {
    try {
      const userId = req.user?.userId;

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: "Utilizador não autenticado.",
        });
      }

      const vehicleId = Number(req.params.id);
      const documentId = Number(req.params.documentId);

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message: "ID do veículo inválido.",
        });
      }

      if (!Number.isInteger(documentId) || documentId <= 0) {
        return res.status(400).json({
          success: false,
          message: "ID do documento inválido.",
        });
      }

      const result =
        await this.vehicleDocumentService.verifyDocument(
          documentId,
          vehicleId,
          userId,
        );

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error("Erro na verificação do documento:", error);

      const message =
        error instanceof Error
          ? error.message
          : "Erro ao verificar o documento.";

      const isKnown =
        message.includes("não encontrado") ||
        message.includes("não pertence") ||
        message.includes("não autenticado");

      const status =
        message.includes("não encontrado") ||
        message.includes("não pertence")
          ? 404
          : message.includes("não autenticado")
          ? 401
          : 422;

      return res.status(status).json({
        success: false,
        message: isKnown ? message : "Não foi possível verificar o documento.",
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
          message:
            "Utilizador não autenticado.",
        });
      }

      const vehicleId = Number(
        req.params.id,
      );

      const documentId = Number(
        req.params.documentId,
      );

      if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
        return res.status(400).json({
          success: false,
          message:
            "ID do veículo inválido.",
        });
      }

      if (!Number.isInteger(documentId) || documentId <= 0) {
        return res.status(400).json({
          success: false,
          message:
            "ID do documento inválido.",
        });
      }

      const document =
        await this.vehicleDocumentService.deleteDocument(
          documentId,
          vehicleId,
          userId,
        );

      return res.status(200).json({
        success: true,
        message:
          "Documento eliminado com sucesso.",
        document,
      });
    } catch (error) {
      console.error(
        "Erro ao eliminar documento:",
        error,
      );

      return res.status(404).json({
        success: false,
        message:
          error instanceof Error
            ? error.message
            : "Documento não encontrado.",
      });
    }
  }
}