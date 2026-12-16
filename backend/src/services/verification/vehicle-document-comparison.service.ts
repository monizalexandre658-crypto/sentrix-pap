import { VehicleRepository } from "../../repositories/vehicle.repository";
import type { RegistrationVerification } from "../device-claim.service";
import { writeAuditSafely } from "../audit.service";
import { vehicleDocumentExtractionService } from "../ocr/vehicle-document-extraction.service";
import type { DocumentField, VehicleDocumentFields } from "./vehicle-document-extractor.service";

export class ComparisonVehicleNotFoundError extends Error {
  constructor() {
    super("Veículo não encontrado.");
    this.name = "ComparisonVehicleNotFoundError";
  }
}

export type RegistrationDocumentErrorCode = "DOCUMENT_REQUIRED" | "DOCUMENT_MISMATCH" | "DOCUMENT_UNCONFIRMED";

const REGISTRATION_MESSAGES: Record<RegistrationDocumentErrorCode, { status: number; message: string }> = {
  DOCUMENT_REQUIRED: { status: 400, message: "O PDF do documento do veículo é obrigatório. Sem ele o veículo não é registado." },
  DOCUMENT_MISMATCH: { status: 422, message: "Os dados não coincidem com o documento. Corrija os dados ou envie o documento certo. O veículo não foi registado." },
  DOCUMENT_UNCONFIRMED: { status: 422, message: "Não conseguimos confirmar a matrícula, a marca e o modelo neste PDF. Envie uma digitalização mais nítida. O veículo não foi registado." },
};

export class RegistrationDocumentError extends Error {
  readonly status: number;

  constructor(readonly code: RegistrationDocumentErrorCode, readonly rows: ComparisonRow[] = []) {
    super(REGISTRATION_MESSAGES[code].message);
    this.name = "RegistrationDocumentError";
    this.status = REGISTRATION_MESSAGES[code].status;
  }
}

export type ComparisonFieldResult = "match" | "mismatch" | "unreadable" | "not_compared";
export type ComparisonOutcome = "verified" | "rejected" | "inconclusive";

export interface ComparisonRow {
  field: string;
  label: string;
  vehicleValue: string | null;
  documentValue: string | null;
  result: ComparisonFieldResult;
}

export interface VehicleDocumentComparison {
  outcome: ComparisonOutcome;
  message: string;
  rows: ComparisonRow[];
  verificationStatus: string;
}

export interface ComparableVehicle {
  plate: string;
  brand: string;
  model: string;
  color: string | null;
  year: number | null;
  country: string | null;
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[\s-]/g, "");
}

function compareRequired(field: string, label: string, vehicleValue: string, document: DocumentField): ComparisonRow {
  const base = { field, label, vehicleValue, documentValue: document.value };
  // Uma leitura com dúvida nunca aprova nem rejeita: fica por confirmar.
  if (document.status !== "identified" || document.value === null) return { ...base, result: "unreadable" };
  return { ...base, result: normalize(vehicleValue) === normalize(document.value) ? "match" : "mismatch" };
}

function compareOptional(field: string, label: string, vehicleValue: string | null, document: DocumentField): ComparisonRow {
  const base = { field, label, vehicleValue, documentValue: document.value };
  // Sem valor num dos lados não há nada a comparar, por isso não conta contra o veículo.
  if (vehicleValue === null) return { ...base, result: "not_compared" };
  // O campo está no documento mas não se lê: fica por confirmar, sem contar contra o veículo.
  if (document.status === "unreadable") return { ...base, result: "unreadable" };
  if (document.value === null) return { ...base, result: "not_compared" };
  if (document.status !== "identified") return { ...base, result: "unreadable" };
  return { ...base, result: normalize(vehicleValue) === normalize(document.value) ? "match" : "mismatch" };
}

export function compareVehicleWithDocument(
  vehicle: ComparableVehicle,
  fields: VehicleDocumentFields,
): { outcome: ComparisonOutcome; rows: ComparisonRow[] } {
  const required = [
    compareRequired("plate", "Matrícula", vehicle.plate, fields.plate),
    compareRequired("brand", "Marca", vehicle.brand, fields.brand),
    compareRequired("model", "Modelo", vehicle.model, fields.model),
  ];
  const optional = [
    compareOptional("color", "Cor", vehicle.color, fields.color),
    compareOptional("year", "Ano", vehicle.year === null ? null : String(vehicle.year), fields.year),
    compareOptional("country", "País", vehicle.country, fields.country),
  ];
  const rows = [...required, ...optional];

  if (rows.some((row) => row.result === "mismatch")) return { outcome: "rejected", rows };
  if (required.some((row) => row.result !== "match")) return { outcome: "inconclusive", rows };
  return { outcome: "verified", rows };
}

const MESSAGES: Record<ComparisonOutcome, string> = {
  verified: "Os dados do veículo coincidem com o documento.",
  rejected: "Há diferenças entre os dados do veículo e o documento.",
  inconclusive: "Não foi possível concluir: alguns dados não foram lidos com segurança. O estado do veículo não mudou.",
};

// Uma leitura com dúvida só serve se o valor lido for o que o utilizador indicou.
function documentSupports(entered: string, field: DocumentField): boolean {
  // Um valor com formato inválido ou ilegível nunca apoia o registo.
  if (field.status === "invalid" || field.status === "unreadable") return false;
  const candidates = field.alternatives.length > 0 ? field.alternatives : field.value ? [field.value] : [];
  return candidates.some((candidate) => normalize(candidate) === normalize(entered));
}

export class VehicleDocumentComparisonService {
  private readonly vehicles = new VehicleRepository();

  // Decide se o registo pode avançar. Não escreve nada: o veículo só é criado depois disto.
  async checkForRegistration(profile: ComparableVehicle, bytes: Buffer): Promise<RegistrationVerification> {
    const { fields, recognized } = await vehicleDocumentExtractionService.readFields(bytes);
    if (!recognized) throw new RegistrationDocumentError("DOCUMENT_UNCONFIRMED");

    const { outcome, rows } = compareVehicleWithDocument(profile, fields);

    if (outcome === "rejected") throw new RegistrationDocumentError("DOCUMENT_MISMATCH", rows);

    if (outcome === "verified") {
      return {
        verificationStatus: "VERIFIED",
        verificationDate: new Date(),
        verificationNotes: "Os dados coincidem com o documento comparado.",
      };
    }

    const supported =
      documentSupports(profile.plate, fields.plate) &&
      documentSupports(profile.brand, fields.brand) &&
      documentSupports(profile.model, fields.model);
    if (!supported) throw new RegistrationDocumentError("DOCUMENT_UNCONFIRMED", rows);

    return {
      verificationStatus: "PENDING",
      verificationDate: null,
      verificationNotes: "Registado com um documento cuja leitura deixou dúvidas. Compare de novo com uma digitalização mais nítida.",
    };
  }

  async compare(vehicleId: number, userId: number, bytes: Buffer): Promise<VehicleDocumentComparison> {
    const vehicle = await this.vehicles.findByIdAndUserId(vehicleId, userId);
    if (!vehicle) throw new ComparisonVehicleNotFoundError();

    // Uma falha técnica sai por aqui, antes de qualquer escrita: o estado do veículo fica como estava.
    const { fields, recognized, source } = await vehicleDocumentExtractionService.readFields(bytes);

    if (!recognized) {
      return {
        outcome: "inconclusive",
        message: "Não encontrámos matrícula, marca nem modelo neste PDF. Confirme que é o documento do veículo. O estado do veículo não mudou.",
        rows: [],
        verificationStatus: vehicle.verificationStatus,
      };
    }

    const profile: ComparableVehicle = {
      plate: vehicle.plate,
      brand: vehicle.brand,
      model: vehicle.model,
      color: vehicle.color,
      year: vehicle.year,
      country: vehicle.country,
    };
    const { outcome, rows } = compareVehicleWithDocument(profile, fields);
    const differences = rows.filter((row) => row.result === "mismatch");

    let verificationStatus: string = vehicle.verificationStatus;

    if (outcome !== "inconclusive") {
      const nextStatus = outcome === "verified" ? "VERIFIED" : "REJECTED";
      // Os dados podem ter sido editados durante a leitura; nesse caso este resultado já não se aplica.
      const updated = await this.vehicles.updateVerificationIfProfileUnchanged(vehicleId, userId, profile, {
        verificationStatus: nextStatus,
        verificationDate: new Date(),
        verificationNotes:
          outcome === "verified"
            ? "Os dados coincidem com o documento comparado."
            : `Diferenças encontradas: ${differences.map((row) => row.label.toLowerCase()).join(", ")}.`,
      });

      if (updated.count === 0) {
        return {
          outcome: "inconclusive",
          message: "Os dados do veículo mudaram durante a leitura. Compare novamente.",
          rows: [],
          verificationStatus: vehicle.verificationStatus,
        };
      }
      verificationStatus = nextStatus;
    }

    // Só nomes de campos: os valores do documento não ficam na auditoria.
    await writeAuditSafely({
      action: "VEHICLE_DOCUMENT_COMPARED",
      outcome: outcome.toUpperCase(),
      userId,
      vehicleId,
      metadata: { source, differences: differences.map((row) => row.field) },
    });

    return { outcome, message: MESSAGES[outcome], rows, verificationStatus };
  }
}

export const vehicleDocumentComparisonService = new VehicleDocumentComparisonService();
