import type {
  DocumentField,
  VehicleDocumentExtraction,
  VehicleFormValues,
} from "../types/vehicle.ts";

export type FieldFlags = Partial<Record<keyof VehicleFormValues, DocumentField>>;

export interface DocumentReview {
  values: VehicleFormValues;
  flags: FieldFlags;
}

const FORM_FIELDS = {
  brand: "brand",
  model: "model",
  plate: "plate",
  color: "color",
  year: "year",
} as const;

const REQUIRED: (keyof typeof FORM_FIELDS)[] = ["brand", "model", "plate"];

// Passa os dados lidos para o formulário e assinala só o que precisa da atenção do utilizador.
export function buildDocumentReview(extraction: VehicleDocumentExtraction): DocumentReview {
  const values: VehicleFormValues = { brand: "", model: "", plate: "", color: "", nickname: "", year: "" };
  const flags: FieldFlags = {};

  for (const key of Object.keys(FORM_FIELDS) as (keyof typeof FORM_FIELDS)[]) {
    const field = extraction.fields[key];
    values[key] = field.value ?? "";

    const needsAttention =
      field.status === "uncertain" ||
      field.status === "ambiguous" ||
      field.status === "invalid" ||
      field.status === "unreadable" ||
      (field.status === "missing" && REQUIRED.includes(key));
    if (needsAttention) flags[key] = field;
  }

  return { values, flags };
}

// Só os campos lidos com dúvida exigem confirmação; os que faltam são pedidos pelo próprio formulário.
export function needsExplicitConfirmation(flags: FieldFlags): boolean {
  return Object.values(flags).some(
    (field) => field?.status === "uncertain" || field?.status === "ambiguous" || field?.status === "invalid",
  );
}

export function countIdentified(extraction: VehicleDocumentExtraction): number {
  return Object.values(extraction.fields).filter((field) => field.value !== null).length;
}

export function formatDocumentDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${day}/${month}/${year}`;
}

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export function checkDocumentFile(file: { name: string; type: string; size: number }): string | null {
  const looksLikePdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (!looksLikePdf) return "Selecione um ficheiro em formato PDF.";
  if (file.size === 0) return "O ficheiro selecionado está vazio.";
  if (file.size > MAX_DOCUMENT_BYTES) return "O ficheiro excede o tamanho máximo permitido de 10 MB.";
  return null;
}
