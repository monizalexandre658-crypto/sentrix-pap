import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";

// PDF dos documentos do processo digital: certificado de garantia e comprovativo de encomenda (não fiscal).
// Mesmo estilo do certificado de instalação: cabeçalho escuro, secções e um QR para a página de verificação.
// Fontes padrão do PDF (WinAnsi): sem símbolos fora do Latin-1.

const LOGO_PATH = path.join(__dirname, "..", "..", "assets", "sentrix-marca-escuro.png");
const LOGO_RATIO = 900 / 190;
const MARGIN = 50;
const INK = "#111827", MUTED = "#4b5563", LINE = "#d1d5db", DARK = "#0b0c0e", WARN = "#b45309";

const fmtDate = (d: Date) => new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeZone: "Europe/Lisbon" }).format(d);
const fmtDateTime = (d: Date) => new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(d);
const safe = (t: string) => t.replace(/≈/g, "~").replace(/→/g, "->").replace(/[‒–—]/g, "-");
const euros = (cents: number) => new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(cents / 100);

interface Common { number: string; verifyUrl: string; payloadHash: string; issuedAt: Date }

async function base(title: string, c: Common, lead: string, body: (api: Api) => void, footer: string): Promise<Buffer> {
  const qr = await QRCode.toBuffer(c.verifyUrl, { errorCorrectionLevel: "M", margin: 1, width: 300 });
  const doc = new PDFDocument({ size: "A4", margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: 10 }, info: { Title: `${title} ${c.number}`, Author: "SentriX" } });
  const chunks: Buffer[] = [];
  doc.on("data", (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  const W = doc.page.width;
  const inner = W - 2 * MARGIN;

  doc.rect(0, 0, W, 110).fill(DARK);
  if (fs.existsSync(LOGO_PATH)) doc.image(LOGO_PATH, MARGIN, 37, { height: 36, width: 36 * LOGO_RATIO });
  doc.font("Helvetica").fontSize(9).fillColor("#c7cbd1").text(title.toUpperCase(), W - MARGIN - 260, 38, { width: 260, align: "right", characterSpacing: 1.5 });
  doc.font("Helvetica-Bold").fontSize(18).fillColor("#ffffff").text(c.number, W - MARGIN - 260, 54, { width: 260, align: "right" });

  let y = 140;
  doc.font("Helvetica").fontSize(10.5).fillColor(MUTED).text(safe(lead), MARGIN, y, { width: inner - 120 });
  doc.image(qr, W - MARGIN - 100, y - 10, { width: 100, height: 100 });
  y += 78;

  const api: Api = {
    section(t) {
      y += 12;
      doc.font("Helvetica-Bold").fontSize(9).fillColor(MUTED).text(t.toUpperCase(), MARGIN, y, { characterSpacing: 1.2 });
      y += 14;
      doc.moveTo(MARGIN, y).lineTo(W - MARGIN, y).lineWidth(0.6).strokeColor(LINE).stroke();
      y += 8;
    },
    row(label, value, color = INK) {
      const labelW = 190;
      doc.font("Helvetica").fontSize(10);
      const lh = doc.heightOfString(safe(label), { width: labelW });
      doc.fillColor(MUTED).text(safe(label), MARGIN, y, { width: labelW });
      doc.font("Helvetica-Bold").fontSize(10.5);
      const vh = doc.heightOfString(safe(value), { width: inner - labelW - 10 });
      doc.fillColor(color).text(safe(value), MARGIN + labelW + 10, y, { width: inner - labelW - 10 });
      y += Math.max(lh, vh, 13) + 4;
    },
    note(text, color = MUTED) {
      y += 6;
      doc.font("Helvetica").fontSize(9.5).fillColor(color).text(safe(text), MARGIN, y, { width: inner });
      y += doc.heightOfString(safe(text), { width: inner }) + 4;
    },
  };
  body(api);
  api.section("Autenticidade");
  api.row("Emitido", fmtDateTime(c.issuedAt));
  doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(`SHA-256: ${c.payloadHash}`, MARGIN, y, { width: inner });
  doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(safe(footer), MARGIN, doc.page.height - 34, { width: inner, align: "center", lineBreak: false });
  doc.end();
  return done;
}

interface Api {
  section(title: string): void;
  row(label: string, value: string, color?: string): void;
  note(text: string, color?: string): void;
}

export interface WarrantyPdfInput extends Common {
  deviceSerial: string;
  vehicle: { plate: string; brand: string; model: string };
  installationNumber: string;
  certificateNumber: string;
  warrantyFrom: Date;
  warrantyUntil: Date;
  warrantyYears: number;
  terms: string;
}

export function renderWarrantyPdf(w: WarrantyPdfInput): Promise<Buffer> {
  return base(
    "Certificado de garantia",
    w,
    `Garantia do dispositivo SentriX ${w.deviceSerial} e da sua instalação, válida de ${fmtDate(w.warrantyFrom)} a ${fmtDate(w.warrantyUntil)}.`,
    (api) => {
      api.section("Equipamento");
      api.row("Número de série", w.deviceSerial);
      api.row("Veículo", `${w.vehicle.plate} · ${w.vehicle.brand} ${w.vehicle.model}`);
      api.row("Instalação", `${w.installationNumber} (certificado ${w.certificateNumber})`);
      api.section("Garantia");
      api.row("Início", `${fmtDate(w.warrantyFrom)} (dia em que o cliente confirmou a instalação)`);
      api.row("Fim", fmtDate(w.warrantyUntil));
      api.row("Duração", `${w.warrantyYears} ${w.warrantyYears === 1 ? "ano" : "anos"}`);
      api.note(w.terms);
    },
    `SentriX · sentrixguard.pt · Garantia ${w.number}, assinada digitalmente. Leia o QR para confirmar que é autêntica.`,
  );
}

export interface ReceiptPdfInput extends Common {
  customerName: string;
  items: Array<{ description: string; quantity: number; unitCents: number }>;
  totalCents: number;
  paymentMethod: string | null;
  paidAt: Date | null;
  deviceSerials: string[];
  invoiceReference: string | null;
}

export function renderOrderReceiptPdf(r: ReceiptPdfInput): Promise<Buffer> {
  return base(
    "Comprovativo de encomenda",
    r,
    `Comprovativo da encomenda de ${r.customerName}. Este documento não serve de fatura.`,
    (api) => {
      api.section("Encomenda");
      for (const item of r.items) api.row(`${item.quantity} x ${item.description}`, euros(item.quantity * item.unitCents));
      api.row("Total", euros(r.totalCents));
      if (r.deviceSerials.length > 0) api.row("Dispositivos", r.deviceSerials.join(", "));
      api.section("Pagamento");
      api.row("Estado", r.paidAt ? `Pago em ${fmtDate(r.paidAt)}` : "Por pagar", r.paidAt ? INK : WARN);
      if (r.paymentMethod) api.row("Meio de pagamento", r.paymentMethod);
      api.row("Fatura", r.invoiceReference ?? "A emitir por programa de faturação certificado");
      api.note("ESTE DOCUMENTO NÃO SERVE DE FATURA. A fatura é emitida por um programa de faturação certificado pela Autoridade Tributária; o SentriX guarda apenas a sua referência.", WARN);
    },
    `SentriX · sentrixguard.pt · Comprovativo ${r.number} (não serve de fatura). Leia o QR para confirmar que é autêntico.`,
  );
}
