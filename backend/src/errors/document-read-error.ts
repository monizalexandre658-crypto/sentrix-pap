export type DocumentReadErrorCode =
  | "FILE_MISSING"
  | "NOT_PDF"
  | "FILE_TOO_LARGE"
  | "PDF_CORRUPTED"
  | "PDF_ENCRYPTED"
  | "TOO_MANY_PAGES"
  | "NO_READABLE_TEXT"
  | "OCR_BUSY"
  | "OCR_TIMEOUT"
  | "OCR_FAILED";

const DETAILS: Record<DocumentReadErrorCode, { status: number; message: string }> = {
  FILE_MISSING: { status: 400, message: "Selecione um ficheiro PDF." },
  NOT_PDF: { status: 400, message: "O ficheiro enviado não é um PDF válido." },
  FILE_TOO_LARGE: { status: 413, message: "O ficheiro excede o tamanho máximo permitido de 10 MB." },
  PDF_CORRUPTED: { status: 422, message: "Não foi possível abrir o PDF. O ficheiro pode estar danificado." },
  PDF_ENCRYPTED: { status: 422, message: "O PDF está protegido por palavra-passe. Envie uma versão sem proteção." },
  TOO_MANY_PAGES: { status: 422, message: "O documento tem demasiadas páginas. Envie só as páginas do documento do veículo (máximo 5)." },
  NO_READABLE_TEXT: { status: 422, message: "Não foi possível ler texto neste documento. Experimente uma digitalização mais nítida ou preencha os dados manualmente." },
  OCR_BUSY: { status: 503, message: "O serviço de leitura está ocupado. Tente novamente dentro de alguns instantes." },
  OCR_TIMEOUT: { status: 504, message: "A leitura do documento demorou demasiado. Tente novamente ou preencha os dados manualmente." },
  OCR_FAILED: { status: 503, message: "O serviço de leitura de documentos falhou. Tente novamente ou preencha os dados manualmente." },
};

export class DocumentReadError extends Error {
  readonly status: number;

  constructor(readonly code: DocumentReadErrorCode) {
    super(DETAILS[code].message);
    this.name = "DocumentReadError";
    this.status = DETAILS[code].status;
  }
}
