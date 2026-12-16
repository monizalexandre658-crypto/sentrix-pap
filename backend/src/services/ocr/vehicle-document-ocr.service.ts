import fs from "fs/promises";
import path from "path";

import { createCanvas } from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

import { DocumentReadError } from "../../errors/document-read-error";
import type { OcrLine } from "../verification/vehicle-document-extractor.service";

export const MAX_PDF_PAGES = 5;

// Limita a memória usada ao desenhar uma página, por maior que seja o tamanho declarado no PDF.
const MAX_RENDER_PIXELS = 12_000_000;
const RENDER_SCALE = 2;
const DEFAULT_TIMEOUT_MS = 90_000;
// Abaixo disto a camada de texto não chega para identificar um documento (ex.: só um rodapé).
const MIN_TEXT_LAYER_CHARS = 40;

const STANDARD_FONTS_URL =
  path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts").replace(/\\/g, "/") + "/";

export interface PdfReadResult {
  text: string;
  source: "text_layer" | "ocr";
  pages: number;
  // Confiança média do Tesseract (0-100); null quando o texto veio diretamente do PDF.
  confidence: number | null;
  // Só no OCR: as linhas com a confiança e a posição de cada palavra. Ficam só em memória.
  lines?: OcrLine[];
}

interface TesseractWord {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

interface TesseractData {
  text: string;
  confidence: number;
  blocks?: { paragraphs: { lines: { words: TesseractWord[]; bbox: { y0: number; y1: number } }[] }[] }[] | null;
}

interface OcrWorker {
  recognize(image: Buffer, options?: object, output?: object): Promise<{ data: TesseractData }>;
  terminate(): Promise<unknown>;
}

function toOcrLines(data: TesseractData): OcrLine[] {
  return (data.blocks ?? []).flatMap((block) =>
    block.paragraphs.flatMap((paragraph) =>
      paragraph.lines.map((line) => ({
        height: Math.max(1, line.bbox.y1 - line.bbox.y0),
        words: line.words.map((word) => ({ text: word.text, confidence: word.confidence, x0: word.bbox.x0, x1: word.bbox.x1 })),
      })),
    ),
  );
}

interface TextItem {
  str?: string;
  transform?: number[];
}

function timeoutMs(): number {
  const configured = Number(process.env.OCR_TIMEOUT_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT_MS;
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DocumentReadError("OCR_TIMEOUT")), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

// Agrupa os fragmentos por linha, pela posição na página, para as etiquetas ficarem junto dos valores.
function textItemsToLines(items: TextItem[]): string {
  const rows = new Map<number, { x: number; text: string }[]>();
  for (const item of items) {
    if (!item.str?.trim() || !item.transform) continue;
    const y = Math.round(item.transform[5] / 3);
    const row = rows.get(y) ?? [];
    row.push({ x: item.transform[4], text: item.str });
    rows.set(y, row);
  }
  return [...rows.entries()]
    .sort(([a], [b]) => b - a)
    .map(([, row]) => row.sort((a, b) => a.x - b.x).map((part) => part.text).join(" "))
    .join("\n");
}

export class VehicleDocumentOCRService {
  // Isolado num método para os testes poderem simular a falha do motor.
  async createOcrWorker(): Promise<OcrWorker> {
    return createWorker("por") as unknown as Promise<OcrWorker>;
  }

  // Usado pela verificação de um veículo já registado: lê sempre por OCR, como até aqui.
  async extractTextFromPdf(filePath: string): Promise<string> {
    if (!filePath) {
      throw new Error("Localização do ficheiro não fornecida.");
    }

    let bytes: Buffer;
    try {
      bytes = await fs.readFile(filePath);
    } catch {
      throw new Error("O ficheiro PDF não foi encontrado.");
    }

    const result = await this.readPdf(bytes, { useTextLayer: false });
    return result.text;
  }

  async readPdf(bytes: Buffer, options: { useTextLayer: boolean }): Promise<PdfReadResult> {
    return withDeadline(this.read(bytes, options), timeoutMs());
  }

  private async read(bytes: Buffer, { useTextLayer }: { useTextLayer: boolean }): Promise<PdfReadResult> {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(bytes),
      verbosity: 0,
      disableFontFace: true,
      useSystemFonts: false,
      enableXfa: false,
      maxImageSize: MAX_RENDER_PIXELS,
      standardFontDataUrl: STANDARD_FONTS_URL,
    });

    try {
      const pdf = await loadingTask.promise.catch((error: unknown) => {
        const name = error instanceof Error ? error.name : "";
        throw new DocumentReadError(name === "PasswordException" ? "PDF_ENCRYPTED" : "PDF_CORRUPTED");
      });

      if (pdf.numPages > MAX_PDF_PAGES) {
        throw new DocumentReadError("TOO_MANY_PAGES");
      }

      if (useTextLayer) {
        const text = await this.readTextLayer(pdf);
        if (text.replace(/[^\p{L}\p{N}]/gu, "").length >= MIN_TEXT_LAYER_CHARS) {
          return { text, source: "text_layer", pages: pdf.numPages, confidence: null };
        }
      }

      return await this.runOcr(pdf);
    } finally {
      await loadingTask.destroy().catch(() => {});
    }
  }

  private async readTextLayer(pdf: pdfjsLib.PDFDocumentProxy): Promise<string> {
    const pages: string[] = [];
    try {
      for (let number = 1; number <= pdf.numPages; number++) {
        const page = await pdf.getPage(number);
        const content = await page.getTextContent();
        pages.push(textItemsToLines(content.items as TextItem[]));
      }
    } catch {
      throw new DocumentReadError("PDF_CORRUPTED");
    }
    return pages.join("\n").trim();
  }

  private async renderPage(pdf: pdfjsLib.PDFDocumentProxy, number: number): Promise<Buffer> {
    try {
      const page = await pdf.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(RENDER_SCALE, Math.sqrt(MAX_RENDER_PIXELS / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      const width = Math.ceil(viewport.width);
      const height = Math.ceil(viewport.height);

      const canvas = createCanvas(width, height);
      const context = canvas.getContext("2d");
      context.fillStyle = "#FFFFFF";
      context.fillRect(0, 0, width, height);

      await page.render({
        canvas: canvas as any,
        canvasContext: context as any,
        viewport,
      }).promise;

      return canvas.toBuffer("image/png");
    } catch {
      throw new DocumentReadError("PDF_CORRUPTED");
    }
  }

  private async runOcr(pdf: pdfjsLib.PDFDocumentProxy): Promise<PdfReadResult> {
    let worker: OcrWorker;
    try {
      worker = await this.createOcrWorker();
    } catch {
      throw new DocumentReadError("OCR_FAILED");
    }

    try {
      let completeText = "";
      let confidenceTotal = 0;
      const lines: OcrLine[] = [];

      for (let number = 1; number <= pdf.numPages; number++) {
        const image = await this.renderPage(pdf, number);
        const { data } = await worker.recognize(image, {}, { text: true, blocks: true }).catch(() => {
          throw new DocumentReadError("OCR_FAILED");
        });
        completeText += `\n--- PÁGINA ${number} ---\n\n${data.text.trim()}`;
        confidenceTotal += data.confidence;
        lines.push(...toOcrLines(data));
      }

      return {
        text: completeText.trim(),
        source: "ocr",
        pages: pdf.numPages,
        confidence: Math.round(confidenceTotal / pdf.numPages),
        ...(lines.length > 0 ? { lines } : {}),
      };
    } finally {
      await worker.terminate().catch(() => {});
    }
  }
}
