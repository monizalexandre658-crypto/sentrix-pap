import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";

// Certificado de instalação (A4). Fontes padrão do PDF (Helvetica, WinAnsi): acentos do português funcionam;
// sem símbolos fora do Latin-1 (por isso "OK" em vez de um visto).

const LOGO_PATH = path.join(__dirname, "..", "..", "assets", "sentrix-marca-escuro.png");
const LOGO_RATIO = 900 / 190;
const MARGIN = 50;
const INK = "#111827", MUTED = "#4b5563", LINE = "#d1d5db", OK = "#15803d", WARN = "#b45309", BAD = "#b91c1c", DARK = "#0b0c0e";

export interface CertificateInput {
  number: string;
  completedAt: Date;
  installerName: string;
  device: { serial: string };
  vehicle: { plate: string; brand: string; model: string };
  mountLocation: string;
  /** Morada onde foi feita a instalação (tarefas atribuídas pela administração). */
  installationAddress?: string | null;
  notes: string | null;
  checklist: Array<{ label: string; done: boolean }>;
  test: { at: Date; passed: boolean; checks: Array<{ label: string; status: string; value: string | null }> };
  /** Assinatura do cliente feita com o dedo no telemóvel do técnico, ao concluir. */
  customerSignature?: { png: Buffer; signerName: string; signedAt: Date } | null;
  /** Documento assinado (depois da confirmação do cliente na app): QR de verificação e confirmação digital. */
  signed?: {
    number: string;
    verifyUrl: string;
    payloadHash: string;
    acceptedAt: Date;
    position: { latitude: number; longitude: number; at: string } | null;
  } | null;
}

const STATUS_PT: Record<string, string> = { OK: "Normal", WARN: "Atenção", FAIL: "Falha", NODATA: "Sem dados" };
const STATUS_COLOR: Record<string, string> = { OK, WARN, FAIL: BAD, NODATA: MUTED };

// A fonte padrão do PDF (WinAnsi) não tem alguns símbolos: troca-os por equivalentes.
function safe(t: string): string {
  return t.replace(/≈/g, "~").replace(/→/g, "->").replace(/[‒–—]/g, "-");
}

// Data curta (01/12/2026, 20:36) nas confirmações, para caberem numa linha.
function fmtShort(d: Date): string {
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(d);
}

function fmt(d: Date): string {
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(d);
}

export async function renderInstallationCertificate(c: CertificateInput): Promise<Buffer> {
  // Com documento assinado, o QR abre a página pública de verificação; antes disso, só identifica o registo.
  const qrText = c.signed ? c.signed.verifyUrl : `SENTRIX-INSTALACAO|${c.number}|${c.device.serial}|${c.completedAt.toISOString()}`;
  const qr = await QRCode.toBuffer(qrText, { errorCorrectionLevel: "M", margin: 1, width: 300 });
  // Margem de baixo pequena: o rodapé e as assinaturas ficam na mesma página (sem quebras automáticas).
  const doc = new PDFDocument({ size: "A4", margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: 10 }, info: { Title: `Certificado ${c.number}`, Author: "SentriX", Subject: "Certificado de instalação" } });
  const chunks: Buffer[] = [];
  doc.on("data", (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  const W = doc.page.width;
  const inner = W - 2 * MARGIN;

  // Cabeçalho escuro com o logótipo.
  doc.rect(0, 0, W, 110).fill(DARK);
  if (fs.existsSync(LOGO_PATH)) doc.image(LOGO_PATH, MARGIN, 37, { height: 36, width: 36 * LOGO_RATIO });
  doc.font("Helvetica").fontSize(9).fillColor("#c7cbd1").text("CERTIFICADO DE INSTALAÇÃO", W - MARGIN - 220, 38, { width: 220, align: "right", characterSpacing: 1.5 });
  doc.font("Helvetica-Bold").fontSize(18).fillColor("#ffffff").text(c.number, W - MARGIN - 220, 54, { width: 220, align: "right" });

  let y = 140;
  doc.font("Helvetica").fontSize(10.5).fillColor(MUTED)
    .text(`Certifica-se que o dispositivo SentriX abaixo foi instalado e testado em ${fmt(c.completedAt)}.`, MARGIN, y, { width: inner - 120 });
  doc.image(qr, W - MARGIN - 100, y - 10, { width: 100, height: 100 });
  // A primeira secção começa por baixo do QR.
  y += 78;

  // Rede de segurança: se o conteúdo não couber, continua numa página nova (em vez de o PDF partir cada linha).
  const ensure = (needed: number) => {
    if (y + needed > doc.page.height - 44) {
      doc.addPage({ size: "A4", margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: 10 } });
      y = MARGIN;
    }
  };
  const section = (title: string) => {
    ensure(50);
    y += 8;
    doc.font("Helvetica-Bold").fontSize(9).fillColor(MUTED).text(title.toUpperCase(), MARGIN, y, { characterSpacing: 1.2 });
    y += 13;
    doc.moveTo(MARGIN, y).lineTo(W - MARGIN, y).lineWidth(0.6).strokeColor(LINE).stroke();
    y += 6;
  };
  // Etiqueta e valor lado a lado; a linha seguinte começa por baixo do mais alto dos dois.
  const row = (label: string, value: string, color = INK) => {
    ensure(20);
    const labelW = 190;
    doc.font("Helvetica").fontSize(10);
    const lh = doc.heightOfString(safe(label), { width: labelW });
    doc.fillColor(MUTED).text(safe(label), MARGIN, y, { width: labelW });
    doc.font("Helvetica-Bold").fontSize(10.5);
    const vh = doc.heightOfString(safe(value), { width: inner - labelW - 10 });
    doc.fillColor(color).text(safe(value), MARGIN + labelW + 10, y, { width: inner - labelW - 10 });
    y += Math.max(lh, vh, 13) + 3;
  };

  // Duas etiquetas e valores por linha (lista de verificação e teste final), para caber tudo numa página.
  const pairs = (items: Array<{ label: string; value: string; color: string }>) => {
    const half = inner / 2, labelW = 112, valueW = half - labelW - 12;
    for (let i = 0; i < items.length; i += 2) {
      ensure(30);
      let h = 13;
      items.slice(i, i + 2).forEach((it, k) => {
        const x = MARGIN + k * half;
        doc.font("Helvetica").fontSize(9.5);
        const lh = doc.heightOfString(safe(it.label), { width: labelW });
        doc.fillColor(MUTED).text(safe(it.label), x, y, { width: labelW });
        doc.font("Helvetica-Bold").fontSize(10);
        const vh = doc.heightOfString(safe(it.value), { width: valueW });
        doc.fillColor(it.color).text(safe(it.value), x + labelW + 6, y, { width: valueW });
        h = Math.max(h, lh, vh);
      });
      y += h + 3;
    }
  };

  section("Veículo");
  row("Matrícula", c.vehicle.plate);
  row("Marca e modelo", `${c.vehicle.brand} ${c.vehicle.model}`);

  section("Dispositivo e montagem");
  row("Número de série", c.device.serial);
  if (c.installationAddress) row("Morada da instalação", c.installationAddress);
  row("Local de montagem", c.mountLocation);
  pairs(c.checklist.map((item) => ({ label: item.label, value: item.done ? "OK" : "Não confirmado", color: item.done ? OK : BAD })));
  if (c.notes) row("Notas", c.notes);

  section("Teste final");
  row("Realizado", fmt(c.test.at));
  row("Resultado", c.test.passed ? "Aprovado" : "Reprovado", c.test.passed ? OK : BAD);
  pairs(c.test.checks.map((ch) => ({
    label: ch.label, value: `${STATUS_PT[ch.status] ?? ch.status}${ch.value ? ` · ${ch.value}` : ""}`, color: STATUS_COLOR[ch.status] ?? INK,
  })));

  // Sem papel: as duas confirmações são digitais (técnico com sessão própria; cliente na app, com o PIN).
  section("Confirmações");
  row("Técnico", `${c.installerName} · concluiu em ${fmtShort(c.completedAt)}`);
  if (c.customerSignature) {
    const sig = c.customerSignature;
    // Nome e data à esquerda dos valores; a imagem numa caixa clara à direita, na mesma linha.
    ensure(56);
    const boxW = 150, boxH = 50, boxX = W - MARGIN - boxW, textX = MARGIN + 200, textW = boxX - textX - 10;
    doc.font("Helvetica").fontSize(10).fillColor(MUTED).text("Assinatura do cliente", MARGIN, y, { width: 190 });
    doc.font("Helvetica-Bold").fontSize(10.5).fillColor(INK).text(safe(sig.signerName), textX, y, { width: textW });
    doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(`No local, no telemóvel do técnico · ${fmtShort(sig.signedAt)}`, textX, doc.y + 2, { width: textW });
    doc.rect(boxX, y - 2, boxW, boxH).lineWidth(0.6).strokeColor(LINE).stroke();
    doc.image(sig.png, boxX + 4, y + 1, { fit: [boxW - 8, boxH - 6], align: "center", valign: "center" });
    y = Math.max(doc.y, y - 2 + boxH) + 6;
  }
  if (c.signed) {
    row("Cliente", `Confirmou na app SentriX com o PIN · ${fmtShort(c.signed.acceptedAt)}`, OK);
    if (c.signed.position) {
      row("Posição do dispositivo", `${c.signed.position.latitude.toFixed(5)}, ${c.signed.position.longitude.toFixed(5)} (GNSS, ${fmtShort(new Date(c.signed.position.at))})`);
    }
    row("Documento assinado", c.signed.number);
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text(`SHA-256: ${c.signed.payloadHash}`, MARGIN, y, { width: inner });
    y += 12;
  } else {
    row("Cliente", "A aguardar a confirmação do cliente na app SentriX", WARN);
  }

  const footer = c.signed
    ? `SentriX · sentrixguard.pt · Documento ${c.signed.number}, assinado digitalmente. Leia o QR para confirmar que é autêntico e não foi alterado.`
    : `SentriX · sentrixguard.pt · Registo ${c.number}. O documento assinado é emitido quando o cliente confirmar a instalação na app.`;
  doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(footer, MARGIN, doc.page.height - 34, { width: inner, align: "center", lineBreak: false });
  doc.end();
  return done;
}
