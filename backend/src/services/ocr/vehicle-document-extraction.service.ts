import { DocumentReadError } from "../../errors/document-read-error";
import { VehicleRepository } from "../../repositories/vehicle.repository";
import {
  VehicleDocumentExtractorService,
  type VehicleDocumentFields,
} from "../verification/vehicle-document-extractor.service";
import { VehicleDocumentOCRService, type PdfReadResult } from "./vehicle-document-ocr.service";

// O OCR ocupa o processador; acima disto o pedido é recusado em vez de atrasar toda a API.
const MAX_CONCURRENT_READS = 2;
const MIN_READABLE_CHARS = 20;

export interface VehicleDocumentExtraction {
  source: PdfReadResult["source"];
  pages: number;
  confidence: number | null;
  // false quando o documento foi lido mas não tem matrícula, marca nem modelo.
  recognized: boolean;
  // A matrícula lida já está numa viatura desta conta. Não se consulta a de outros utilizadores.
  alreadyRegistered: boolean;
  fields: VehicleDocumentFields;
}

function readableChars(text: string): number {
  return text.replace(/--- PÁGINA \d+ ---/g, "").replace(/[^\p{L}\p{N}]/gu, "").length;
}

function isRecognized(fields: VehicleDocumentFields): boolean {
  return Boolean(fields.plate.value || fields.brand.value || fields.model.value);
}

const REQUIRED = ["plate", "brand", "model"] as const;

// Abaixo disto a camada de texto pode ser só uma marca de água ou um rodapé sobre a imagem do documento.
const MIN_IDENTIFIED_FROM_TEXT_LAYER = 2;

function identifiedRequired(fields: VehicleDocumentFields): number {
  return REQUIRED.filter((key) => fields[key].status === "identified").length;
}

// Mais campos obrigatórios identificados ganha; em empate, mais campos obrigatórios com valor válido.
function score(fields: VehicleDocumentFields): number {
  const withValue = REQUIRED.filter((key) => fields[key].value !== null && fields[key].status !== "invalid").length;
  return identifiedRequired(fields) * 10 + withValue;
}

function plateKey(plate: string): string {
  return plate.toUpperCase().replace(/[\s-]/g, "");
}

export class VehicleDocumentExtractionService {
  private readonly ocr = new VehicleDocumentOCRService();
  private readonly extractor = new VehicleDocumentExtractorService();
  private readonly vehicles = new VehicleRepository();
  private activeReads = 0;

  // Só lê e devolve: não grava o ficheiro nem escreve na base de dados.
  async extract(userId: number, bytes: Buffer): Promise<VehicleDocumentExtraction> {
    const read = await this.readFields(bytes);
    return {
      ...read,
      alreadyRegistered: await this.isAlreadyRegistered(userId, read.fields.plate.value),
    };
  }

  async readFields(bytes: Buffer): Promise<Omit<VehicleDocumentExtraction, "alreadyRegistered">> {
    if (this.activeReads >= MAX_CONCURRENT_READS) {
      throw new DocumentReadError("OCR_BUSY");
    }

    this.activeReads++;
    try {
      const { read, fields } = await this.readAndExtract(bytes);
      return {
        source: read.source,
        pages: read.pages,
        confidence: read.confidence,
        recognized: isRecognized(fields),
        fields,
      };
    } finally {
      this.activeReads--;
    }
  }

  private async readAndExtract(bytes: Buffer) {
    let read = await this.ocr.readPdf(bytes, { useTextLayer: true });
    let fields = this.extractor.extractFields(read.text, read.confidence, read.lines);

    // O texto do PDF pode ser só um rodapé ou uma marca de água sobre a imagem digitalizada do documento.
    // Nesse caso lê-se também por OCR e fica a leitura com mais campos obrigatórios identificados.
    // As duas leituras nunca se misturam: o resultado vem todo de uma ou de outra.
    if (read.source === "text_layer" && identifiedRequired(fields) < MIN_IDENTIFIED_FROM_TEXT_LAYER) {
      const textRecognized = isRecognized(fields);
      try {
        const ocrRead = await this.ocr.readPdf(bytes, { useTextLayer: false });
        const ocrFields = this.extractor.extractFields(ocrRead.text, ocrRead.confidence, ocrRead.lines);
        if (!textRecognized || score(ocrFields) > score(fields)) {
          read = ocrRead;
          fields = ocrFields;
        }
      } catch (error) {
        // Sem leitura útil da camada de texto, a falha do OCR é a resposta, como até aqui.
        if (!textRecognized) throw error;
      }
    }

    if (readableChars(read.text) < MIN_READABLE_CHARS) {
      throw new DocumentReadError("NO_READABLE_TEXT");
    }

    return { read, fields };
  }

  private async isAlreadyRegistered(userId: number, plate: string | null): Promise<boolean> {
    if (!plate) return false;
    const own = await this.vehicles.findByUserId(userId);
    return own.some((vehicle) => plateKey(vehicle.plate) === plateKey(plate));
  }
}

export const vehicleDocumentExtractionService = new VehicleDocumentExtractionService();
