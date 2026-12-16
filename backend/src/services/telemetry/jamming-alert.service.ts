// Aviso ao dono quando o próprio dispositivo registou um bloqueio de sinal PROVÁVEL (JAMMING_SUSPECTED com
// metadata.level = "LIKELY"). Duas causas, com textos diferentes:
//   - rede móvel com potência alta e qualidade péssima ao mesmo tempo que o GNSS caiu;
//   - indicador MOVED_WITHOUT_GNSS: os satélites desapareceram com o veículo parado (o céu não mudou) e depois
//     a ignição ligou ou o veículo começou a mexer-se sem os voltar a receber (bloqueador só de GPS, ou a antena
//     desligada). Neste caso a rede móvel funciona, por isso o aviso chega logo.
//
// Só LIKELY gera email. SUSPECTED (ex.: perda brusca de rede e GNSS ao mesmo tempo, que uma garagem
// subterrânea também provoca) e JAMMING_CLEARED ficam só no histórico.
//
// O evento chega normalmente depois do bloqueio: enquanto dura, o dispositivo não consegue comunicar e guarda-o
// na caixa negra. O aviso em tempo real é o de silêncio (watchdog). O email diz a hora em que foi registado.
//
// Um aviso por veículo a cada 30 min: um bloqueador ligado e desligado várias vezes não enche a caixa do dono.
// Uma falha aqui nunca falha o pedido do dispositivo: fica registada na auditoria.

import type { PrismaClient } from "../../generated/prisma/client";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { OutboxService } from "../outbox.service";
import { deliverOwnerAlert, type PushService } from "../push/push.service";
import { writeAuditSafely } from "../audit.service";
import { escapeHtml, formatDate } from "../watchdog/device-silence-alert.service";

export const JAMMING_ALERT_DEDUP_MS = 30 * 60 * 1000;

export type JammingAlertOutcome = "SKIPPED" | "QUEUED" | "DEDUPED" | "NO_VEHICLE" | "FAILED";

export interface JammingAlertInput {
  eventDbId: number;
  type: string;
  vehicleId: number;
  deviceId: number;
  occurredAt: Date;
  extra?: Record<string, unknown>;
}

export interface JammingAlertDeps {
  prisma?: PrismaClient;
  outbox?: Pick<OutboxService, "enqueue">;
  push?: Pick<PushService, "sendToUser">;
}

export function isLikelyJamming(type: string, extra?: Record<string, unknown>): boolean {
  return type === "JAMMING_SUSPECTED" && extra?.level === "LIKELY";
}

export function isParkedGnssLoss(extra?: Record<string, unknown>): boolean {
  const ind = extra?.indicators;
  return Array.isArray(ind) && ind.includes("MOVED_WITHOUT_GNSS");
}

export function buildJammingEmail(occurredAt: Date, v: { plate: string; brand: string; model: string; ownerName: string },
  parkedLoss = false): { subject: string; html: string } {
  const vehicle = `${v.brand} ${v.model} (${v.plate})`;
  const p = (text: string) => `<p style="margin:0 0 12px;line-height:1.5">${text}</p>`;
  const subject = `SentriX: provável bloqueio de sinal - ${v.plate}`;
  const body =
    p(`Olá, ${escapeHtml(v.ownerName)}.`) +
    (parkedLoss
      ? p(`O dispositivo SentriX do veículo <strong>${escapeHtml(vehicle)}</strong> registou às ` +
          `<strong>${escapeHtml(formatDate(occurredAt))}</strong> um provável bloqueio de GPS: deixou de receber os ` +
          "satélites com o veículo parado e, a seguir, o veículo foi ligado ou começou a mexer-se sem os voltar a " +
          "receber. A causa pode ser um aparelho que bloqueia o GPS ou a antena do dispositivo desligada ou danificada.") +
        p("A rede móvel continua a funcionar, por isso os eventos seguintes continuam a chegar à aplicação, " +
          "mas sem posição.")
      : p(`O dispositivo SentriX do veículo <strong>${escapeHtml(vehicle)}</strong> registou às ` +
          `<strong>${escapeHtml(formatDate(occurredAt))}</strong> um provável bloqueio de sinal: a rede móvel ficou ` +
          "com interferência forte ao mesmo tempo que deixou de receber os satélites.") +
        p("Durante um bloqueio o dispositivo não consegue comunicar, por isso este aviso pode chegar com atraso. " +
          "Os registos desse período ficaram guardados na caixa negra e aparecem no histórico da aplicação.")) +
    p("Se o veículo não estiver onde o deixou, use a opção de roubo na aplicação.");
  const html = `<!DOCTYPE html><html lang="pt"><head><meta charset="UTF-8"></head>` +
    `<body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px;margin:0 auto;padding:16px">` +
    `<h1 style="font-size:18px;margin:0 0 16px">Provável bloqueio de sinal</h1>` +
    body +
    `<p style="margin:16px 0 0;font-size:12px;color:#5b6472">Mensagem automática do SentriX.</p></body></html>`;
  return { subject, html };
}

export async function notifyJammingIfLikely(input: JammingAlertInput, deps: JammingAlertDeps = {}): Promise<JammingAlertOutcome> {
  if (!isLikelyJamming(input.type, input.extra)) return "SKIPPED";
  const db = deps.prisma ?? defaultPrisma;
  let outcome: JammingAlertOutcome;
  let userId: number | undefined;
  try {
    const recent = await db.vehicleEvent.findFirst({
      where: {
        vehicleId: input.vehicleId,
        type: "JAMMING_SUSPECTED",
        id: { not: input.eventDbId },
        occurredAt: {
          gte: new Date(input.occurredAt.getTime() - JAMMING_ALERT_DEDUP_MS),
          lte: new Date(input.occurredAt.getTime() + JAMMING_ALERT_DEDUP_MS),
        },
        metadata: { path: ["extra", "level"], equals: "LIKELY" },
      },
      select: { id: true },
    });
    if (recent) {
      outcome = "DEDUPED";
    } else {
      const vehicle = await db.vehicle.findUnique({
        where: { id: input.vehicleId },
        select: { plate: true, brand: true, model: true, user: { select: { id: true, name: true, email: true } } },
      });
      userId = vehicle?.user?.id;
      if (!vehicle || !vehicle.user?.email) {
        outcome = "NO_VEHICLE";
      } else {
        const { subject, html } = buildJammingEmail(input.occurredAt, {
          plate: vehicle.plate, brand: vehicle.brand, model: vehicle.model, ownerName: vehicle.user.name,
        }, isParkedGnssLoss(input.extra));
        await deliverOwnerAlert({
          userId: vehicle.user.id, email: vehicle.user.email, subject, html, vehicleId: input.vehicleId, kind: "JAMMING", level: "GRAVE",
        }, { outbox: deps.outbox ?? new OutboxService(), push: deps.push, db });
        outcome = "QUEUED";
      }
    }
  } catch (err) {
    outcome = "FAILED";
    console.error("[SentriX] Aviso de bloqueio de sinal não colocado em envio:", err instanceof Error ? err.message : String(err));
  }
  await writeAuditSafely({
    action: "DEVICE_JAMMING_ALERT",
    outcome,
    userId,
    vehicleId: input.vehicleId,
    deviceId: input.deviceId,
    metadata: { eventDbId: input.eventDbId },
  });
  return outcome;
}
