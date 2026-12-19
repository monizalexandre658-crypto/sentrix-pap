import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";

// Etiqueta do dispositivo, em A6 (105 × 148 mm):
//  - em cima, a etiqueta exterior da caixa, só com a série (dado público);
//  - por baixo, separado por uma linha de corte, o cartão de dentro da caixa com o QR e o código (secreto).
// O código não fica guardado em lado nenhum: o PDF é gerado com o código que o administrador acabou de receber.

const MM = 72 / 25.4;
const W = 105 * MM;
const H = 148 * MM;
const PAD = 7 * MM;
const LOGO_PATH = path.join(__dirname, "..", "..", "assets", "sentrix-marca-escuro.png");
const LOGO_RATIO = 900 / 190;
const INK = "#111827", MUTED = "#4b5563", LINE = "#9ca3af", DARK = "#0b0c0e";

export interface DeviceLabelInput {
  serial: string;
  code: string;
  qrPayload: string;
  expiresAt: Date;
}

function formatDay(d: Date): string {
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeZone: "Europe/Lisbon" }).format(d);
}

export async function renderDeviceLabel(input: DeviceLabelInput): Promise<Buffer> {
  const qr = await QRCode.toBuffer(input.qrPayload, { errorCorrectionLevel: "M", margin: 1, width: 600, color: { dark: "#000000", light: "#ffffff" } });

  const doc = new PDFDocument({
    size: [W, H],
    margin: 0,
    info: { Title: `SentriX ${input.serial}`, Author: "SentriX", Subject: "Etiqueta do dispositivo" },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  // ── Etiqueta exterior (pública) ──
  const outerH = 38 * MM;
  doc.rect(0, 0, W, outerH).fill(DARK);
  if (fs.existsSync(LOGO_PATH)) {
    const lh = 7.5 * MM;
    doc.image(LOGO_PATH, PAD, PAD - 1 * MM, { height: lh, width: lh * LOGO_RATIO });
  } else {
    doc.font("Helvetica-Bold").fontSize(14).fillColor("#ffffff").text("SENTRIX", PAD, PAD);
  }
  doc.font("Helvetica").fontSize(6.5).fillColor("#c7cbd1")
    .text("ETIQUETA EXTERIOR", W - PAD - 40 * MM, PAD + 1 * MM, { width: 40 * MM, align: "right", characterSpacing: 1 });
  doc.font("Helvetica").fontSize(7).fillColor("#c7cbd1").text("Número de série", PAD, 21 * MM);
  doc.font("Helvetica-Bold").fontSize(17).fillColor("#ffffff").text(input.serial, PAD, 24.5 * MM, { characterSpacing: 1 });

  // ── Linha de corte ──
  const cutY = outerH + 4 * MM;
  doc.save().moveTo(PAD, cutY).lineTo(W - PAD, cutY).dash(3, { space: 3 }).lineWidth(0.6).strokeColor(LINE).stroke().restore();
  doc.font("Helvetica").fontSize(6).fillColor(MUTED).text("cortar aqui", 0, cutY + 1.5 * MM, { width: W, align: "center" });

  // ── Cartão interior (secreto) ──
  let y = cutY + 7 * MM;
  doc.font("Helvetica-Bold").fontSize(10.5).fillColor(INK).text("Associe o dispositivo à sua conta", PAD, y, { width: W - 2 * PAD });
  y += 5.5 * MM;
  doc.font("Helvetica").fontSize(7.5).fillColor(MUTED)
    .text("Na app SentriX: Adicionar veículo > Ler QR. Ou escreva a série e o código à mão.", PAD, y, { width: W - 2 * PAD });
  y += 8 * MM;

  const qrSize = 40 * MM;
  doc.image(qr, PAD, y, { width: qrSize, height: qrSize });
  const colX = PAD + qrSize + 5 * MM;
  const colW = W - colX - PAD;
  doc.font("Helvetica").fontSize(7).fillColor(MUTED).text("Número de série", colX, y + 2 * MM, { width: colW });
  doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text(input.serial, colX, y + 5.5 * MM, { width: colW });
  doc.font("Helvetica").fontSize(7).fillColor(MUTED).text("Código de associação", colX, y + 14 * MM, { width: colW });
  const groups = input.code.split("-");
  doc.font("Helvetica-Bold").fontSize(11).fillColor(INK)
    .text(groups.slice(0, 2).join("-"), colX, y + 17.5 * MM, { width: colW, characterSpacing: 0.8 })
    .text(groups.slice(2).join("-"), colX, y + 22.5 * MM, { width: colW, characterSpacing: 0.8 });
  doc.font("Helvetica").fontSize(7).fillColor(MUTED).text(`Válido até ${formatDay(input.expiresAt)}`, colX, y + 31 * MM, { width: colW });
  y += qrSize + 6 * MM;

  doc.roundedRect(PAD, y, W - 2 * PAD, 17 * MM, 2 * MM).lineWidth(0.6).strokeColor(LINE).stroke();
  doc.font("Helvetica-Bold").fontSize(7.5).fillColor(INK).text("Guarde este cartão em segurança.", PAD + 3 * MM, y + 2.5 * MM, { width: W - 2 * PAD - 6 * MM });
  doc.font("Helvetica").fontSize(7).fillColor(MUTED)
    .text("O código só serve uma vez e liga o dispositivo à primeira conta que o usar. Não o fotografe nem o partilhe. Se o perder, contacte a SentriX para emitir outro.",
      PAD + 3 * MM, y + 6.5 * MM, { width: W - 2 * PAD - 6 * MM });

  doc.font("Helvetica").fontSize(6).fillColor(MUTED).text("sentrixguard.pt", 0, H - PAD, { width: W, align: "center" });

  doc.end();
  return done;
}
