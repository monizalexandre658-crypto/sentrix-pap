import { prisma } from "../../lib/prisma";
import { OutboxService, type OutboxAttachment } from "../outbox.service";
import { writeAuditSafely } from "../audit.service";
import { emergencyReportService } from "./emergency-report.service";
import { eventLedgerService, REPORT_MAX_DAYS } from "../ledger/event-ledger.service";
import { emergencyReportPdf, occurrenceReportPdf } from "../../lib/report-pdf";

// Envia por email os dois relatórios do roubo em PDF ao contacto de emergência e, numa mensagem à parte, ao
// próprio dono (para ter a mesma cópia):
//   1. o relatório de roubo (última posição, esquadra mais próxima);
//   2. o relatório verificável (QR): o último desta declaração, ou um novo, criado aqui, com o período do roubo.

/** O roubo começa antes de o dono dar por ele (igual a frontend/src/lib/theftReport.ts). */
export const THEFT_LOOKBACK_MS = 24 * 3600_000;
/** Um envio por veículo a cada 2 min: toques repetidos não enchem a caixa do contacto. */
export const SHARE_RESEND_AFTER_MS = 2 * 60_000;

export class ShareError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "NO_EMERGENCY_EMAIL" | "NO_DECLARATION", message: string) {
    super(message);
    this.name = "ShareError";
  }
}

/** to: contacto de emergência; owner: email da conta do dono (recebe a mesma cópia). */
export type ShareResult =
  | { status: "QUEUED"; to: string | null; owner: string; reportToken: string; reportCreated: boolean }
  | { status: "ALREADY_SENT"; to: string | null; owner: string };

/** Origem do site (link do QR). PUBLIC_APP_URL, senão CORS_ORIGIN (o site), senão o endereço de desenvolvimento. */
export function publicAppOrigin(env: NodeJS.ProcessEnv = process.env): string {
  for (const v of [env.PUBLIC_APP_URL, env.CORS_ORIGIN]) {
    const c = (v ?? "").trim().replace(/\/+$/, "");
    if (/^https?:\/\/[^/\s,]+$/i.test(c)) return c;
  }
  return "http://localhost:5173";
}

/** Período do relatório verificável: desde 24 h antes da declaração até agora, no máximo REPORT_MAX_DAYS. */
export function theftPeriod(declaredAt: Date, now: Date): { from: Date; to: Date } {
  const maxMs = REPORT_MAX_DAYS * 86_400_000;
  const from = new Date(Math.max(declaredAt.getTime() - THEFT_LOOKBACK_MS, now.getTime() - maxMs));
  return { from, to: now };
}

function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Mensagem para o dono: a cópia dos mesmos PDF enviados ao contacto de emergência. */
function ownerEmailHtml(ownerName: string, plate: string, verifyUrl: string, contact: string | null): string {
  const name = escapeHtml(ownerName), p = escapeHtml(plate), url = escapeHtml(verifyUrl);
  const intro = contact
    ? `Os relatórios do roubo do veículo <strong>${p}</strong> foram enviados ao seu contacto de emergência
  (<strong>${escapeHtml(contact)}</strong>). Esta é a sua cópia, com os mesmos dois PDF em anexo:`
    : `Seguem os relatórios do roubo do veículo <strong>${p}</strong>, com dois PDF em anexo. Ainda não indicou o email
  de um contacto de emergência: quando o indicar, ele também os recebe.`;
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Relatório de roubo: ${p}</h2>
  <p>Olá ${name}. ${intro}</p>
  <ul>
    <li><strong>Relatório de roubo</strong>: última posição conhecida e esquadra mais próxima.</li>
    <li><strong>Relatório verificável</strong>: lista dos eventos com um QR que prova que não foram alterados.</li>
  </ul>
  <p>Pode apresentá-los às autoridades ou à seguradora. Para confirmar a integridade: <a href="${url}">${url}</a></p>
  <p style="color:#4b5563;font-size:13px">O SentriX não contacta as autoridades: tem de as contactar diretamente.</p>
</div>`;
}

function emailHtml(ownerName: string, plate: string, verifyUrl: string): string {
  const name = escapeHtml(ownerName), p = escapeHtml(plate), url = escapeHtml(verifyUrl);
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Relatório de roubo: ${p}</h2>
  <p><strong>${name}</strong> indicou-o como contacto de emergência no SentriX e declarou o roubo do veículo <strong>${p}</strong>.</p>
  <p>Seguem em anexo dois PDF:</p>
  <ul>
    <li><strong>Relatório de roubo</strong>: última posição conhecida e esquadra mais próxima.</li>
    <li><strong>Relatório verificável</strong>: lista dos eventos com um QR que prova que não foram alterados.</li>
  </ul>
  <p>Para confirmar a integridade, abra: <a href="${url}">${url}</a></p>
  <p style="color:#4b5563;font-size:13px">O SentriX não contacta as autoridades. Se for preciso, contacte ${name} ou as autoridades diretamente.</p>
</div>`;
}

export class TheftShareService {
  private readonly outbox = new OutboxService();

  private async sentRecently(vehicleId: number, now: Date): Promise<boolean> {
    const recent = await prisma.auditLog.findFirst({
      where: { action: "THEFT_REPORT_SHARED", vehicleId, outcome: "QUEUED", createdAt: { gte: new Date(now.getTime() - SHARE_RESEND_AFTER_MS) } },
      select: { id: true },
    });
    return recent !== null;
  }

  /** O relatório verificável desta declaração: o último não retirado que a cubra, ou um novo. */
  private async occurrenceFor(vehicleId: number, userId: number, declaredAt: Date, now: Date) {
    const existing = await prisma.occurrenceReport.findFirst({
      where: { vehicleId, revokedAt: null, createdAt: { gte: declaredAt }, periodStart: { lte: declaredAt } },
      orderBy: { id: "desc" },
      select: { token: true },
    });
    if (existing) return { token: existing.token, created: false };
    const created = await eventLedgerService.createReport(vehicleId, userId, theftPeriod(declaredAt, now));
    return { token: created.token, created: true };
  }

  async share(vehicleId: number, userId: number, now = new Date()): Promise<ShareResult> {
    const vehicle = await prisma.vehicle.findFirst({
      where: { id: vehicleId, userId },
      select: { plate: true, user: { select: { name: true, email: true, emergencyEmail: true } } },
    });
    if (!vehicle) throw new ShareError("NOT_FOUND", "Veículo não encontrado.");
    const to = vehicle.user.emergencyEmail;
    const owner = vehicle.user.email;
    // Sem contacto de emergência, o dono recebe na mesma os PDF (a sua cópia).

    // A última declaração (ativa ou já terminada: o relatório completo também serve depois de recuperar o carro).
    const declaration = await prisma.vehicleEvent.findFirst({
      where: { vehicleId, type: "THEFT_BUTTON", source: "USER" },
      orderBy: { id: "desc" },
      select: { occurredAt: true },
    });
    if (!declaration) throw new ShareError("NO_DECLARATION", "Não há nenhuma declaração de roubo deste veículo.");

    if (await this.sentRecently(vehicleId, now)) return { status: "ALREADY_SENT", to, owner };

    const occurrence = await this.occurrenceFor(vehicleId, userId, declaration.occurredAt, now);
    const payload = await eventLedgerService.publicReport(occurrence.token);
    if (!payload || payload === "REVOKED") throw new Error("Relatório verificável indisponível.");
    const emergency = await emergencyReportService.generate("THEFT", vehicleId, userId, { send: false });
    const { delivery: _delivery, ...emergencyBase } = emergency;
    void _delivery;

    const fragment = payload.report.headHash;
    const verifyUrl = `${publicAppOrigin()}/verificar/${occurrence.token}#h=${fragment}`;
    const [theftPdf, verifiablePdf] = await Promise.all([
      emergencyReportPdf(emergencyBase),
      occurrenceReportPdf({ payload, verifyUrl, generatedAt: now.toISOString() }),
    ]);
    const safePlate = vehicle.plate.replace(/[^A-Za-z0-9-]/g, "");
    const attachments: OutboxAttachment[] = [
      { filename: `SentriX-relatorio-roubo-${safePlate}.pdf`, contentType: "application/pdf", contentBase64: theftPdf.toString("base64") },
      { filename: `SentriX-relatorio-verificavel-${safePlate}.pdf`, contentType: "application/pdf", contentBase64: verifiablePdf.toString("base64") },
    ];

    // Duas mensagens (e não uma com os dois endereços): nenhum dos destinatários vê o endereço do outro no
    // cabeçalho, e cada um recebe o texto que lhe diz respeito.
    if (to) {
      await this.outbox.enqueue(
        userId, null, to,
        `SentriX: relatório de roubo de ${vehicle.user.name} - ${vehicle.plate}`,
        emailHtml(vehicle.user.name, vehicle.plate, verifyUrl),
        attachments,
      );
    }
    await this.outbox.enqueue(
      userId, null, owner,
      `SentriX: a sua cópia do relatório de roubo - ${vehicle.plate}`,
      ownerEmailHtml(vehicle.user.name, vehicle.plate, verifyUrl, to),
      attachments,
    );
    // Só o resultado: os endereços e a posição não ficam na auditoria.
    await writeAuditSafely({
      action: "THEFT_REPORT_SHARED", outcome: "QUEUED", userId, vehicleId,
      metadata: { reportCreated: occurrence.created, recipients: to ? 2 : 1 },
    });
    if (process.env.REPORT_IMMEDIATE_DELIVERY !== "off") {
      void this.outbox.processOutbox().catch((error: unknown) => {
        console.error("[SentriX] Envio imediato dos relatórios falhou:", error instanceof Error ? error.message : "desconhecido");
      });
    }
    return { status: "QUEUED", to, owner, reportToken: occurrence.token, reportCreated: occurrence.created };
  }
}

export const theftShareService = new TheftShareService();
