import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { verifyReportChain, type ReportPayload } from "./event-chain";
import type { EmergencyReport } from "../services/report/emergency-report.service";

// PDF dos relatórios: o relatório de roubo / SOS e o relatório verificável (QR).
// Desenho de papel timbrado, como um documento de empresa: emblema em grafite no topo, título, um parágrafo em
// texto corrido a explicar o documento, secções simples e tabelas de formulário com linhas finas.
// Fontes padrão do PDF (Helvetica, WinAnsi): os acentos do português funcionam; evitar símbolos fora do Latin-1.

// Emblema para papel branco: a mesma imagem em tom grafite (a original é prateada, feita para fundo escuro).
const LOGO_PATH = path.join(__dirname, "..", "..", "assets", "sentrix-logo-dark.png");
const LOGO_RATIO = 360 / 153;
const M = 56;                     // margem lateral
const FOOT_H = 44;                // rodapé

const INK = "#1a1d23", MUTED = "#5f6670", LINE = "#c9ced6", SOFT = "#f2f3f5", LINK = "#1d4ed8";
const OK = "#15803d", BAD = "#b91c1c";

const EVENT_LABELS: Record<string, string> = {
  GNSS_LOST: "Sinal GNSS perdido", GNSS_RECOVERED: "Sinal GNSS recuperado", MOVEMENT_DETECTED: "Movimento detetado",
  IGNITION_ON: "Ignição ligada", IGNITION_OFF: "Ignição desligada", GEOFENCE_EXIT: "Saída de zona",
  GEOFENCE_ENTRY: "Entrada em zona", OWNER_AUTHORIZED: "Proprietário autorizado",
  OWNER_NOT_AUTHORIZED: "Proprietário não autorizado", TAMPER_DETECTED: "Adulteração detetada",
  POWER_LOST: "Alimentação perdida", POWER_RECOVERED: "Alimentação recuperada",
  COMMUNICATION_LOST: "Comunicação perdida", COMMUNICATION_RECOVERED: "Comunicação recuperada",
  BACKUP_ACTIVE: "Bateria de reserva ativa", THEFT_BUTTON: "Roubo declarado",
  THEFT_CLEARED: "Declaração de roubo terminada", TRUST_STATE_CHANGED: "Estado de confiança alterado",
  JAMMING_SUSPECTED: "Bloqueio de sinal suspeito", JAMMING_CLEARED: "Bloqueio de sinal terminado",
  MODE_CHANGED: "Modo alterado", ACCESS_SUSPECTED: "Possível abertura do veículo",
  OBD_SESSION_DETECTED: "Diagnóstico pela ficha OBD", IGNITION_WITHOUT_KEY: "Ignição sem a chave do telemóvel",
  PHONE_FORGOTTEN: "Telemóvel esquecido no carro", PHONE_LEFT_MOVING: "Telemóvel afastou-se em andamento",
  RELAY_SUSPECTED: "Possível retransmissão do sinal da chave", MOVING_WITHOUT_KEY: "Em movimento sem a chave do telemóvel",
  OCCUPANT_LEFT_BEHIND: "Alguém ficou dentro do carro", OCCUPANT_CLEARED: "Já não há ninguém no carro",
  IMMOBILIZER_REQUESTED: "Bloqueio do arranque pedido", IMMOBILIZER_LOCKED: "Arranque bloqueado",
  IMMOBILIZER_UNLOCKED: "Arranque desbloqueado",
};

export function eventLabel(type: string | undefined): string {
  return (type && EVENT_LABELS[type]) || type || "Evento";
}

export function formatPtDate(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(d);
}

/** Texto do veredicto, para o PDF e para os testes. */
export function verdictText(v: ReturnType<typeof verifyReportChain>): { ok: boolean; title: string; detail: string } {
  if (v.ok) return { ok: true, title: "Íntegro", detail: "Os eventos não foram alterados nem apagados desde que foram selados." };
  const where = v.seq !== undefined ? `, evento n.º ${v.seq}` : "";
  const detail: Record<typeof v.reason, string> = {
    MISSING_EVENT: "Um evento selado foi apagado.",
    ALTERED_EVENT: "Um evento foi alterado depois de ser selado.",
    GAP: "Falta um troço da cadeia de selos.",
    HEAD_MISMATCH: "O fim da cadeia não corresponde ao relatório assinado.",
    QR_MISMATCH: "O código do QR não corresponde aos eventos.",
  };
  return { ok: false, title: `Adulterado${where}`, detail: detail[v.reason] };
}

// ── Peças comuns ───────────────────────────────────────────────────────────────

function loadLogo(): Buffer | null {
  try { return fs.readFileSync(LOGO_PATH); } catch { return null; }
}

function newDoc(title: string): PDFKit.PDFDocument {
  return new PDFDocument({
    size: "A4",
    margins: { top: 50, left: M, right: M, bottom: FOOT_H + 24 },
    bufferPages: true,
    info: { Title: title, Author: "SentriX", Creator: "SentriX" },
  });
}

function toBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
}

const contentW = (doc: PDFKit.PDFDocument) => doc.page.width - 2 * M;

/** Garante espaço para um bloco de altura h; se não couber, passa à página seguinte. */
function ensure(doc: PDFKit.PDFDocument, h: number) {
  if (doc.y + h > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  }
}

/** Papel timbrado: emblema à esquerda e o tipo de documento à direita, com a data de emissão. */
function letterhead(doc: PDFKit.PDFDocument, docType: string, issuedAt: string) {
  const logo = loadLogo();
  const top = 42, logoH = 34, w = contentW(doc);
  if (logo) doc.image(logo, M - 4, top, { height: logoH });
  else doc.font("Helvetica-Bold").fontSize(15).fillColor(INK).text("SentriX", M, top + 8, { lineBreak: false });
  doc.font("Helvetica-Bold").fontSize(10).fillColor(INK).text(docType, M + w - 240, top + 6, { width: 240, align: "right", lineBreak: false });
  doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(`Emitido a ${formatPtDate(issuedAt)}`, M + w - 240, top + 20, { width: 240, align: "right", lineBreak: false });
  const y = top + logoH + 12;
  doc.save().moveTo(M, y).lineTo(M + w, y).lineWidth(0.8).strokeColor(INK).stroke().restore();
  doc.x = M;
  doc.y = y + 22;
}

/** Rodapé de todas as páginas e, a partir da 2.ª, uma linha com o documento e a matrícula. */
function decoratePages(doc: PDFKit.PDFDocument, running: string) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const { width, height } = doc.page;
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;                                  // escrever no rodapé sem criar página nova
    if (i !== range.start) {
      doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(running, M, 30, { width: width - 2 * M, lineBreak: false });
    }
    const fy = height - FOOT_H + 6;
    doc.save().moveTo(M, fy - 8).lineTo(width - M, fy - 8).lineWidth(0.5).strokeColor(LINE).stroke().restore();
    doc.font("Helvetica").fontSize(8).fillColor(MUTED)
      .text("SentriX, segurança do veículo  ·  sentrixguard.pt", M, fy, { width: 300, lineBreak: false });
    doc.text(`Página ${i - range.start + 1} de ${range.count}`, width - M - 120, fy, { width: 120, align: "right", lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

function title(doc: PDFKit.PDFDocument, text: string, subtitle: string) {
  doc.font("Helvetica-Bold").fontSize(17).fillColor(INK).text(text, M, doc.y, { width: contentW(doc) });
  doc.moveDown(0.15);
  doc.font("Helvetica").fontSize(10.5).fillColor(MUTED).text(subtitle, { width: contentW(doc) });
  doc.moveDown(1);
}

function paragraph(doc: PDFKit.PDFDocument, text: string, opts: { color?: string; size?: number } = {}) {
  doc.font("Helvetica").fontSize(opts.size ?? 10).fillColor(opts.color ?? INK)
    .text(text, M, doc.y, { width: contentW(doc), lineGap: 2.5 });
  doc.moveDown(0.8);
}

function section(doc: PDFKit.PDFDocument, n: number, text: string) {
  ensure(doc, 70);
  doc.moveDown(0.4);
  doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text(`${n}. ${text}`, M, doc.y);
  doc.moveDown(0.45);
}

interface KvRow { label: string; value: string; link?: string; note?: string; mono?: boolean }

/** Tabela de formulário: rótulo numa coluna cinzenta, valor ao lado, linhas finas à volta. */
function kvTable(doc: PDFKit.PDFDocument, rows: KvRow[]) {
  const w = contentW(doc), lw = 150, pad = 6, vw = w - lw - 2 * pad;
  rows.forEach((r, i) => {
    doc.font(r.mono ? "Courier" : "Helvetica").fontSize(10);
    const hv = doc.heightOfString(r.value, { width: vw });
    let hn = 0;
    if (r.note) { doc.font("Helvetica").fontSize(8.5); hn = doc.heightOfString(r.note, { width: vw }) + 2; }
    doc.font("Helvetica").fontSize(9);
    const hl = doc.heightOfString(r.label, { width: lw - 2 * pad });
    const h = Math.max(hv + hn, hl) + 2 * pad;
    ensure(doc, h);
    const y = doc.y;
    doc.save().rect(M, y, lw, h).fill(SOFT).restore();
    doc.save().rect(M, y, w, h).lineWidth(0.5).strokeColor(LINE).stroke().restore();
    doc.save().moveTo(M + lw, y).lineTo(M + lw, y + h).lineWidth(0.5).strokeColor(LINE).stroke().restore();
    doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(r.label, M + pad, y + pad + 0.5, { width: lw - 2 * pad });
    doc.font(r.mono ? "Courier" : "Helvetica").fontSize(10).fillColor(r.link ? LINK : INK)
      .text(r.value, M + lw + pad, y + pad, { width: vw, link: r.link, underline: !!r.link });
    if (r.note) doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(r.note, M + lw + pad, y + pad + hv + 2, { width: vw });
    doc.y = y + h;
    void i;
  });
  doc.x = M;
  doc.y += 14;
}

const coord = (n: number) => n.toFixed(5);

// ── Relatório de roubo / SOS ────────────────────────────────────────────────────

export async function emergencyReportPdf(report: Omit<EmergencyReport, "delivery">): Promise<Buffer> {
  const theft = report.kind === "THEFT";
  const doc = newDoc(`${report.title} - ${report.vehicle.plate}`);
  const out = toBuffer(doc);
  const vehicle = `${report.vehicle.brand} ${report.vehicle.model}`;

  letterhead(doc, report.title, report.generatedAt);
  title(doc, report.title, `${vehicle}, matrícula ${report.vehicle.plate}`);
  paragraph(doc, theft
    ? `Este relatório foi gerado pelo SentriX a ${formatPtDate(report.generatedAt)}, na sequência da declaração de roubo `
      + `feita pelo proprietário na aplicação. Reúne os dados do veículo, a última posição conhecida e a esquadra mais `
      + `próxima, para serem entregues às autoridades.`
    : `Este relatório foi gerado pelo SentriX a ${formatPtDate(report.generatedAt)}, na sequência de um pedido de socorro `
      + `(SOS) feito na aplicação. Reúne os dados do veículo, a última posição conhecida e o hospital mais próximo.`);

  section(doc, 1, "Proprietário e veículo");
  kvTable(doc, [
    { label: "Proprietário", value: report.ownerName },
    { label: "Veículo", value: vehicle },
    { label: "Matrícula", value: report.vehicle.plate },
    { label: "N.º de série do dispositivo", value: report.deviceSerial ?? "Sem dispositivo associado" },
  ]);

  section(doc, 2, "Localização do veículo");
  const loc = report.location;
  if (loc.latitude !== null && loc.longitude !== null) {
    kvTable(doc, [
      { label: "Situação", value: loc.label },
      { label: "Latitude", value: coord(loc.latitude), mono: true },
      { label: "Longitude", value: coord(loc.longitude), mono: true },
      ...(loc.measuredAt ? [{ label: "Medida a", value: formatPtDate(loc.measuredAt) }] : []),
      ...(loc.mapUrl ? [{ label: "Mapa", value: "Ver no OpenStreetMap", link: loc.mapUrl }] : []),
    ]);
  } else {
    kvTable(doc, [{ label: "Situação", value: "Não existe nenhuma posição registada" }]);
    paragraph(doc, "O dispositivo ainda não enviou nenhuma posição deste veículo.", { color: MUTED, size: 9 });
  }

  section(doc, 3, report.nearestPlace.label);
  const place = report.nearestPlace.place;
  if (place) {
    const dist = place.distanceKm >= 1 ? `${place.distanceKm.toFixed(1)} km` : `${Math.round(place.distanceKm * 1000)} m`;
    kvTable(doc, [
      { label: "Nome", value: place.name },
      { label: "Distância", value: `${dist} em linha reta` },
      { label: "Latitude", value: coord(place.latitude), mono: true },
      { label: "Longitude", value: coord(place.longitude), mono: true },
      { label: "Mapa", value: "Ver no OpenStreetMap", link: place.mapUrl },
    ]);
  } else {
    kvTable(doc, [{ label: "Resultado", value: "Não foi possível determinar" }]);
  }
  paragraph(doc, report.nearestPlace.note, { color: MUTED, size: 9 });

  section(doc, 4, "Nota");
  paragraph(doc, theft
    ? "O SentriX não contacta as autoridades. Para apresentar queixa, dirija-se à esquadra da PSP ou ao posto da GNR, "
      + "ou ligue 112, e entregue este relatório."
    : "O SentriX não contacta o 112 nem os serviços de emergência. Em caso de perigo, ligue 112.");

  decoratePages(doc, `${report.title}  ·  ${vehicle}  ·  ${report.vehicle.plate}`);
  doc.end();
  return out;
}

// ── Relatório verificável (QR) ─────────────────────────────────────────────────

export interface OccurrencePdfInput {
  payload: ReportPayload & { report: ReportPayload["report"] & { plate: string; brand: string; model: string; periodStart: string; periodEnd: string; createdAt: string } };
  verifyUrl: string;
  generatedAt: string;
}

export async function occurrenceReportPdf({ payload, verifyUrl, generatedAt }: OccurrencePdfInput): Promise<Buffer> {
  const r = payload.report;
  const doc = newDoc(`Relatório verificável - ${r.plate}`);
  const out = toBuffer(doc);
  const verdict = verdictText(verifyReportChain(payload, r.headHash));
  const events = [...payload.events].sort((a, b) => a.seq - b.seq);
  const w = contentW(doc);
  const vehicle = `${r.brand} ${r.model}`;

  letterhead(doc, "Relatório de ocorrência", r.createdAt);
  title(doc, "Relatório de ocorrência", `${vehicle}, matrícula ${r.plate}`);

  // Texto à esquerda, QR à direita.
  const qrSize = 118, top = doc.y, textW = w - qrSize - 20;
  const qr = await QRCode.toBuffer(verifyUrl, { errorCorrectionLevel: "M", margin: 1, width: 420 });
  doc.image(qr, M + w - qrSize, top, { width: qrSize });
  doc.font("Helvetica").fontSize(8).fillColor(MUTED)
    .text("Ler para verificar", M + w - qrSize, top + qrSize + 4, { width: qrSize, align: "center", lineBreak: false });
  doc.font("Helvetica").fontSize(10).fillColor(INK).text(
    `Este documento lista os ${events.length} eventos registados pelo dispositivo SentriX deste veículo entre `
    + `${formatPtDate(r.periodStart)} e ${formatPtDate(r.periodEnd)}. Cada evento foi selado no momento em que chegou `
    + `ao servidor, e o relatório foi assinado a ${formatPtDate(r.createdAt)}.`,
    M, top, { width: textW, lineGap: 2.5 },
  );
  doc.moveDown(0.7);
  doc.font("Helvetica").fontSize(10).fillColor(INK).text("Resultado da verificação feita pelo servidor ao gerar este PDF: ", M, doc.y, { width: textW, continued: true, lineGap: 2.5 })
    .font("Helvetica-Bold").fillColor(verdict.ok ? OK : BAD).text(verdict.title, { continued: true })
    .font("Helvetica").fillColor(INK).text(`. ${verdict.detail}`);
  doc.y = Math.max(doc.y, top + qrSize + 16) + 10;
  doc.x = M;

  section(doc, 1, "Como verificar");
  paragraph(doc,
    "Quem receber este relatório (polícia, perito ou seguradora) pode confirmá-lo lendo o código QR com a câmara do "
    + "telemóvel, ou abrindo o endereço abaixo. A página recalcula a cadeia de selos no próprio navegador e confirma a "
    + "assinatura do servidor SentriX: mostra \"Íntegro\" ou indica o evento que foi alterado ou apagado. "
    + "Este papel, por si só, não prova nada; a prova é a verificação pelo QR.");
  kvTable(doc, [
    { label: "Endereço de verificação", value: verifyUrl, link: verifyUrl },
    { label: "Código de integridade", value: r.headHash, mono: true },
  ]);

  section(doc, 2, "Eventos registados");
  const cols = [
    { title: "N.º", w: 30 }, { title: "Data e hora", w: 92 }, { title: "Evento", w: w - 30 - 92 - 126 }, { title: "Posição", w: 126 },
  ];
  const header = () => {
    const y = doc.y;
    let x = M;
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor(INK);
    for (const c of cols) { doc.text(c.title, x + 4, y + 4, { width: c.w - 8, lineBreak: false }); x += c.w; }
    doc.save().moveTo(M, y + 17).lineTo(M + w, y + 17).lineWidth(0.9).strokeColor(INK).stroke().restore();
    doc.y = y + 18;
  };
  ensure(doc, 40);
  header();
  if (events.length === 0) {
    doc.font("Helvetica").fontSize(9).fillColor(MUTED).text("Não há eventos neste período.", M + 4, doc.y + 6);
    doc.y += 8;
  }
  for (const e of events) {
    const cells = e.missing
      ? [String(e.seq), "-", "Evento apagado", "-"]
      : [
        String(e.seq),
        formatPtDate(e.occurredAt),
        eventLabel(e.type),
        e.latitude != null && e.longitude != null ? `${coord(e.latitude)}, ${coord(e.longitude)}` : "-",
      ];
    doc.font("Helvetica").fontSize(9);
    const h = Math.max(...cells.map((t, k) => doc.heightOfString(t, { width: cols[k].w - 8 }))) + 8;
    if (doc.y + h > doc.page.height - doc.page.margins.bottom) { doc.addPage(); doc.y = doc.page.margins.top; header(); }
    const y = doc.y;
    let x = M;
    cells.forEach((t, k) => {
      doc.font(k === 3 && t !== "-" ? "Courier" : "Helvetica").fontSize(k === 3 ? 8.5 : 9)
        .fillColor(e.missing ? BAD : INK)
        .text(t, x + 4, y + 4, { width: cols[k].w - 8 });
      x += cols[k].w;
    });
    doc.save().moveTo(M, y + h).lineTo(M + w, y + h).lineWidth(0.4).strokeColor(LINE).stroke().restore();
    doc.y = y + h;
  }
  doc.x = M;

  decoratePages(doc, `Relatório de ocorrência  ·  ${vehicle}  ·  ${r.plate}`);
  doc.end();
  return out;
}
