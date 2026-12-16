// Aviso ao dono quando o dispositivo deixa de comunicar (COMMUNICATION_LOST) e quando volta
// (COMMUNICATION_RECOVERED). Um email por evento: só é chamado quando o evento acabou de ser criado,
// e os eventos já são idempotentes (um LOST aberto não gera outro).
//
// O email vai pelo outbox (o processo periódico envia e volta a tentar). Uma falha aqui nunca
// desfaz o evento nem falha o pedido do dispositivo: fica registada na auditoria.
//
// Não se afirma a causa: pode ser falta de rede, bateria, avaria ou bloqueio de sinal.

import type { PrismaClient } from "../../generated/prisma/client";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { OutboxService } from "../outbox.service";
import { deliverOwnerAlert, type OwnerAlertResult, type PushService } from "../push/push.service";
import { writeAuditSafely } from "../audit.service";
import type { SuspiciousReason } from "./suspicious-silence";

export type SilenceAlertKind = "LOST" | "RECOVERED";
export type SilenceAlertOutcome = "QUEUED" | "NO_VEHICLE" | "FAILED";

export interface SilenceAlertInput {
  kind: SilenceAlertKind;
  vehicleId: number;
  deviceId: number;
  /** LOST: último contacto. RECOVERED: momento em que voltou a comunicar. */
  at: Date;
  /** RECOVERED: início do silêncio (hora do COMMUNICATION_LOST), se conhecido. */
  silentSince?: Date | null;
  /** LOST: o dispositivo calou-se quando devia estar acordado (aviso urgente, ao fim de ~10 min). */
  suspiciousReason?: SuspiciousReason | null;
}

const SUSPICIOUS_TEXT: Record<SuspiciousReason, string> = {
  IGNITION: "com a ignição ligada",
  THEFT: "com uma declaração de roubo ativa",
  DURESS: "depois de ter sido usado o PIN de coação",
  JAMMING: "durante um possível bloqueio de sinal",
  TAMPER: "pouco depois de a caixa do dispositivo ter sido aberta",
};

export interface SilenceAlertDeps {
  prisma?: PrismaClient;
  outbox?: Pick<OutboxService, "enqueue">;
  push?: Pick<PushService, "sendToUser">;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatDate(d: Date): string {
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(d);
}

export function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function buildSilenceEmail(input: SilenceAlertInput, v: { plate: string; brand: string; model: string; ownerName: string }):
  { subject: string; html: string } {
  const vehicle = `${v.brand} ${v.model} (${v.plate})`;
  const p = (text: string) => `<p style="margin:0 0 12px;line-height:1.5">${text}</p>`;
  let subject: string;
  let body: string;
  if (input.kind === "LOST" && input.suspiciousReason) {
    subject = `SentriX: o dispositivo deixou de comunicar numa situação suspeita - ${v.plate}`;
    body =
      p(`Olá, ${escapeHtml(v.ownerName)}.`) +
      p(`O dispositivo SentriX do veículo <strong>${escapeHtml(vehicle)}</strong> deixou de comunicar às ` +
        `<strong>${escapeHtml(formatDate(input.at))}</strong>, ${escapeHtml(SUSPICIOUS_TEXT[input.suspiciousReason])}. ` +
        "Nesta situação o dispositivo devia estar a comunicar de minuto a minuto.") +
      p("Pode ser um bloqueador de sinal, o dispositivo arrancado ou apenas uma zona sem rede, como um túnel. " +
        "O dispositivo continua a gravar na caixa negra e envia tudo quando voltar a ter rede.") +
      p("Se o veículo não estiver onde o deixou, use a opção de roubo na aplicação e contacte as autoridades. " +
        "Receberá outro email quando o dispositivo voltar a comunicar.");
  } else if (input.kind === "LOST") {
    subject = `SentriX: o dispositivo deixou de comunicar - ${v.plate}`;
    body =
      p(`Olá, ${escapeHtml(v.ownerName)}.`) +
      p(`O dispositivo SentriX do veículo <strong>${escapeHtml(vehicle)}</strong> não comunica desde ` +
        `<strong>${escapeHtml(formatDate(input.at))}</strong>, mais tempo do que o previsto.`) +
      p("Pode ser falta de rede móvel no local, bateria, avaria ou um bloqueio do sinal. " +
        "O dispositivo continua a gravar na caixa negra e envia tudo quando voltar a ter rede.") +
      p("Se o veículo não estiver onde o deixou, use a opção de roubo na aplicação. " +
        "Receberá outro email quando o dispositivo voltar a comunicar.");
  } else {
    subject = `SentriX: o dispositivo voltou a comunicar - ${v.plate}`;
    const since = input.silentSince ?? null;
    const duration = since ? ` depois de ${escapeHtml(formatDuration(input.at.getTime() - since.getTime()))} sem comunicar` : "";
    body =
      p(`Olá, ${escapeHtml(v.ownerName)}.`) +
      p(`O dispositivo SentriX do veículo <strong>${escapeHtml(vehicle)}</strong> voltou a comunicar às ` +
        `<strong>${escapeHtml(formatDate(input.at))}</strong>${duration}.`) +
      p("Os registos guardados durante esse período são enviados automaticamente e aparecem no histórico da aplicação.");
  }
  const html = `<!DOCTYPE html><html lang="pt"><head><meta charset="UTF-8"></head>` +
    `<body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px;margin:0 auto;padding:16px">` +
    `<h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(subject.replace(/^SentriX: /, "").replace(/ - .*$/, ""))}</h1>` +
    body +
    `<p style="margin:16px 0 0;font-size:12px;color:#5b6472">Mensagem automática do SentriX.</p></body></html>`;
  return { subject, html };
}

export async function notifyDeviceSilence(input: SilenceAlertInput, deps: SilenceAlertDeps = {}): Promise<SilenceAlertOutcome> {
  const db = deps.prisma ?? defaultPrisma;
  let outcome: SilenceAlertOutcome;
  let delivery: OwnerAlertResult | undefined;
  try {
    const vehicle = await db.vehicle.findUnique({
      where: { id: input.vehicleId },
      select: { plate: true, brand: true, model: true, user: { select: { id: true, name: true, email: true } } },
    });
    if (!vehicle || !vehicle.user?.email) {
      outcome = "NO_VEHICLE";
    } else {
      const { subject, html } = buildSilenceEmail(input, {
        plate: vehicle.plate, brand: vehicle.brand, model: vehicle.model, ownerName: vehicle.user.name,
      });
      const suspicious = input.kind === "LOST" && !!input.suspiciousReason;
      delivery = await deliverOwnerAlert({
        userId: vehicle.user.id, email: vehicle.user.email, subject, html, vehicleId: input.vehicleId,
        kind: suspicious ? "SILENCE_SUSPICIOUS" : `SILENCE_${input.kind}`, level: suspicious ? "GRAVE" : "INFO",
      }, { outbox: deps.outbox ?? new OutboxService(), push: deps.push, db });
      outcome = "QUEUED";
    }
    await writeAuditSafely({
      action: "DEVICE_SILENCE_ALERT",
      outcome,
      userId: vehicle?.user?.id,
      vehicleId: input.vehicleId,
      deviceId: input.deviceId,
      metadata: { kind: input.kind, ...(input.suspiciousReason ? { suspiciousReason: input.suspiciousReason } : {}),
        ...(delivery ? { level: delivery.level, email: delivery.emailQueued, pushed: delivery.pushed } : {}) },
    });
  } catch (err) {
    outcome = "FAILED";
    console.error("[SentriX] Aviso de silêncio não colocado em envio:", err instanceof Error ? err.message : String(err));
    await writeAuditSafely({
      action: "DEVICE_SILENCE_ALERT",
      outcome,
      vehicleId: input.vehicleId,
      deviceId: input.deviceId,
      metadata: { kind: input.kind },
    });
  }
  return outcome;
}
