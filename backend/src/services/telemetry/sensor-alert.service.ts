// Avisos ao dono para os eventos dos sensores do veículo (etapa 4), quando o próprio dispositivo diz que
// geram alerta (metadata.alert === true). É o motor de modos no dispositivo que decide: em modo Oficina,
// por exemplo, ignição, cortes de bateria, portas e diagnóstico OBD são normais e chegam com alert:false.
//
//   IGNITION_ON           ignição ligada (pela tensão)
//   POWER_LOST            alimentação do veículo cortada (o dispositivo continua com a bateria de reserva)
//   ACCESS_SUSPECTED      porta aberta suspeita (queda de tensão com a ignição desligada) — um indício
//   OBD_SESSION_DETECTED  sessão de diagnóstico sensível pela ficha OBD (ex.: programar uma chave)
//   MOVEMENT_DETECTED     acelerómetro: pancada, inclinação (macaco/reboque), movimento sem ignição, reboque
//   TAMPER_DETECTED       caixa do dispositivo aberta (sempre com alerta)
//   IGNITION_WITHOUT_KEY  ignição ligada sem a prova de desbloqueio do telemóvel do dono (lib/sxkey)
//   PHONE_FORGOTTEN       o telemóvel do dono ficou dentro do carro estacionado
//   PHONE_LEFT_MOVING     o telemóvel do dono deixou de responder com o carro em andamento
//   RELAY_SUSPECTED       o sinal do telemóvel do dono parece retransmitido de longe
//   MOVING_WITHOUT_KEY    o carro andou sem a chave do telemóvel (dispositivo sem sensor de tensão)
//
// Os mais graves entram na cadeia de avisos (alert-escalation.service): se o dono não confirmar na aplicação
// em 10 min, os guardiões são avisados.
//
// Um aviso por veículo e por tipo a cada 30 min. Os eventos chegam muitas vezes depois de acontecerem
// (caixa negra): o email diz a hora em que aconteceram. Uma falha aqui nunca falha o pedido do dispositivo.

import type { PrismaClient } from "../../generated/prisma/client";
import type { VehicleEventType } from "../../generated/prisma/enums";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { OutboxService } from "../outbox.service";
import { deliverOwnerAlert, type OwnerAlertResult, type PushService } from "../push/push.service";
import { writeAuditSafely } from "../audit.service";
import { escapeHtml, formatDate } from "../watchdog/device-silence-alert.service";
import { alertEscalationService, isEscalated } from "../phonekey/alert-escalation.service";

export const SENSOR_ALERT_DEDUP_MS = 30 * 60 * 1000;

export const SENSOR_ALERT_TYPES = [
  "IGNITION_ON", "POWER_LOST", "ACCESS_SUSPECTED", "OBD_SESSION_DETECTED", "MOVEMENT_DETECTED", "TAMPER_DETECTED",
  "IGNITION_WITHOUT_KEY", "PHONE_FORGOTTEN", "PHONE_LEFT_MOVING", "RELAY_SUSPECTED", "MOVING_WITHOUT_KEY",
] as const;
export type SensorAlertType = (typeof SENSOR_ALERT_TYPES)[number];

export type SensorAlertOutcome = "SKIPPED" | "QUEUED" | "DEDUPED" | "NO_VEHICLE" | "FAILED";

export interface SensorAlertInput {
  eventDbId: number;
  type: string;
  vehicleId: number;
  deviceId: number;
  occurredAt: Date;
  extra?: Record<string, unknown>;
}

export interface SensorAlertDeps {
  prisma?: PrismaClient;
  outbox?: Pick<OutboxService, "enqueue">;
  push?: Pick<PushService, "sendToUser">;
}

export function isSensorAlert(type: string, extra?: Record<string, unknown>): type is SensorAlertType {
  return (SENSOR_ALERT_TYPES as readonly string[]).includes(type) && extra?.alert === true;
}

const TEXT: Record<SensorAlertType, { subject: string; title: string; what: string; advice: string }> = {
  IGNITION_ON: {
    subject: "a ignição foi ligada",
    title: "Ignição ligada",
    what: "detetou que a ignição foi ligada (o motor começou a trabalhar)",
    advice: "Se não foi você nem alguém autorizado, use a opção de roubo na aplicação.",
  },
  POWER_LOST: {
    subject: "a alimentação foi cortada",
    title: "Alimentação do veículo cortada",
    what: "deixou de receber alimentação da bateria do veículo e está a funcionar com a bateria de reserva",
    advice: "Pode ser uma avaria, a bateria a ser trocada ou uma tentativa de desligar o dispositivo. Se não estiver à espera disto, verifique o veículo.",
  },
  ACCESS_SUSPECTED: {
    subject: "possível abertura do veículo",
    title: "Possível abertura do veículo",
    what: "detetou uma descida de tensão típica de uma porta a abrir, com a ignição desligada",
    advice: "É um indício, não uma prova: também acontece quando o próprio dono destranca o carro. Se não foi você, verifique o veículo.",
  },
  MOVEMENT_DETECTED: {
    subject: "o veículo mexeu-se",
    title: "Movimento detetado",
    what: "sentiu movimento com a ignição desligada",
    advice: "Pode ser alguém encostado ao carro, um camião a passar ou vento forte. Se não estiver à espera disto, verifique o veículo.",
  },
  TAMPER_DETECTED: {
    subject: "a caixa do dispositivo foi aberta",
    title: "Caixa do dispositivo aberta",
    what: "detetou que a sua caixa foi aberta ou arrancada",
    advice: "Se não foi você nem um instalador autorizado, alguém pode estar a tentar desligar o dispositivo: verifique o veículo e, se for o caso, use a opção de roubo na aplicação.",
  },
  IGNITION_WITHOUT_KEY: {
    subject: "ignição ligada sem a sua chave",
    title: "Ignição ligada sem a chave do telemóvel",
    what: "detetou a ignição ligada sem que o seu telemóvel, desbloqueado, estivesse no carro",
    advice: "Se não foi você nem alguém a quem emprestou o carro, use a opção de roubo na aplicação e contacte as autoridades.",
  },
  PHONE_FORGOTTEN: {
    subject: "o seu telemóvel ficou no carro",
    title: "Telemóvel esquecido no carro",
    what: "detetou que o seu telemóvel ficou dentro do carro estacionado",
    advice: "Se não o deixou lá de propósito, vá buscá-lo: um telemóvel esquecido no carro chama a atenção de ladrões.",
  },
  PHONE_LEFT_MOVING: {
    subject: "o seu telemóvel deixou o carro em andamento",
    title: "Telemóvel afastou-se do carro em andamento",
    what: "deixou de detetar o seu telemóvel enquanto o carro continuava a andar",
    advice: "Pode ser o telemóvel sem bateria. Se não, alguém pode ter levado o carro sem si: em caso de perigo, ligue 112.",
  },
  RELAY_SUSPECTED: {
    subject: "possível cópia do sinal da sua chave",
    title: "Possível retransmissão do sinal do telemóvel",
    what: "recebeu respostas do seu telemóvel que não batem com a posição ou o movimento do carro, como acontece quando o sinal é retransmitido de longe",
    advice: "Se não está a conduzir o carro, use a opção de roubo na aplicação e contacte as autoridades.",
  },
  MOVING_WITHOUT_KEY: {
    subject: "o veículo anda sem a sua chave",
    title: "Veículo em movimento sem a chave do telemóvel",
    what: "sentiu o carro a andar há mais de um minuto sem a prova de desbloqueio do seu telemóvel",
    advice: "Se não foi você nem alguém a quem emprestou o carro, use a opção de roubo na aplicação e contacte as autoridades.",
  },
  OBD_SESSION_DETECTED: {
    subject: "diagnóstico pela ficha OBD",
    title: "Diagnóstico pela ficha OBD",
    what: "detetou pedidos de diagnóstico sensíveis pela ficha OBD, do tipo usado para programar chaves ou alterar centralinas",
    advice: "Se o veículo não estiver numa oficina, isto pode ser uma tentativa de roubo: use a opção de roubo na aplicação e contacte as autoridades.",
  },
};

// Movimento: o texto depende do que o acelerómetro sentiu (metadata.kind).
const MOVEMENT_KIND: Record<string, { subject: string; title: string; what: string }> = {
  IMPACT: { subject: "pancada no veículo", title: "Pancada no veículo", what: "sentiu uma pancada forte com a ignição desligada (um embate, uma porta a bater com força ou um vidro partido)" },
  TILT: { subject: "o veículo foi inclinado", title: "Veículo inclinado", what: "sentiu o carro a ser inclinado, como quando é levantado por um macaco ou por um reboque" },
  MOTION: { subject: "o veículo mexeu-se", title: "Movimento detetado", what: "sentiu movimento contínuo com a ignição desligada, como se o carro estivesse a ser empurrado ou transportado" },
  TOW: { subject: "possível reboque do veículo", title: "Possível reboque", what: "sentiu o carro inclinado e em movimento com a ignição desligada: o perfil de um reboque" },
};

export function buildSensorEmail(type: SensorAlertType, occurredAt: Date, highRisk: boolean,
  v: { plate: string; brand: string; model: string; ownerName: string }, kind?: unknown): { subject: string; html: string } {
  const base = TEXT[type];
  const k = type === "MOVEMENT_DETECTED" && typeof kind === "string" ? MOVEMENT_KIND[kind] : undefined;
  const t = k ? { ...base, ...k } : base;
  const vehicle = `${v.brand} ${v.model} (${v.plate})`;
  const p = (text: string) => `<p style="margin:0 0 12px;line-height:1.5">${text}</p>`;
  const subject = `SentriX: ${t.subject} - ${v.plate}`;
  const body =
    p(`Olá, ${escapeHtml(v.ownerName)}.`) +
    p(`O dispositivo SentriX do veículo <strong>${escapeHtml(vehicle)}</strong> ${t.what}, às ` +
      `<strong>${escapeHtml(formatDate(occurredAt))}</strong>.`) +
    (type === "OBD_SESSION_DETECTED" && highRisk
      ? p("<strong>Foi pedido acesso de segurança ou escrita numa centralina.</strong>")
      : "") +
    p(escapeHtml(t.advice)) +
    (isEscalated(type)
      ? p("<strong>Confirme na aplicação que viu este aviso.</strong> Se não confirmar em 10 minutos, os seus guardiões (se os tiver escolhido) serão avisados.")
      : "") +
    p("Se o aviso chegar com atraso, é porque o dispositivo esteve sem rede e só agora o enviou.");
  const html = `<!DOCTYPE html><html lang="pt"><head><meta charset="UTF-8"></head>` +
    `<body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px;margin:0 auto;padding:16px">` +
    `<h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(t.title)}</h1>` + body +
    `<p style="margin:16px 0 0;font-size:12px;color:#5b6472">Mensagem automática do SentriX.</p></body></html>`;
  return { subject, html };
}

export async function notifySensorEvent(input: SensorAlertInput, deps: SensorAlertDeps = {}): Promise<SensorAlertOutcome> {
  if (!isSensorAlert(input.type, input.extra)) return "SKIPPED";
  const type = input.type as SensorAlertType;
  const db = deps.prisma ?? defaultPrisma;
  let outcome: SensorAlertOutcome;
  let userId: number | undefined;
  let delivery: OwnerAlertResult | undefined;
  try {
    const recent = await db.vehicleEvent.findFirst({
      where: {
        vehicleId: input.vehicleId,
        type: type as VehicleEventType,
        id: { not: input.eventDbId },
        occurredAt: {
          gte: new Date(input.occurredAt.getTime() - SENSOR_ALERT_DEDUP_MS),
          lte: new Date(input.occurredAt.getTime() + SENSOR_ALERT_DEDUP_MS),
        },
        metadata: { path: ["extra", "alert"], equals: true },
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
        const highRisk = input.extra?.level === "HIGH_RISK";
        const { subject, html } = buildSensorEmail(type, input.occurredAt, highRisk, {
          plate: vehicle.plate, brand: vehicle.brand, model: vehicle.model, ownerName: vehicle.user.name,
        }, input.extra?.kind);
        delivery = await deliverOwnerAlert({
          userId: vehicle.user.id, email: vehicle.user.email, subject, html, vehicleId: input.vehicleId, kind: type,
          level: isEscalated(type) || highRisk || type === "TAMPER_DETECTED" ? "GRAVE" : "INFO",
        }, { outbox: deps.outbox ?? new OutboxService(), push: deps.push, db });
        outcome = "QUEUED";
        if (isEscalated(type)) {
          await alertEscalationService.open({
            vehicleId: input.vehicleId, userId: vehicle.user.id, kind: type, eventDbId: input.eventDbId, occurredAt: input.occurredAt,
          });
        }
      }
    }
  } catch (err) {
    outcome = "FAILED";
    console.error("[SentriX] Aviso de sensor não colocado em envio:", err instanceof Error ? err.message : String(err));
  }
  await writeAuditSafely({
    action: "DEVICE_SENSOR_ALERT",
    outcome,
    userId,
    vehicleId: input.vehicleId,
    deviceId: input.deviceId,
    metadata: { eventDbId: input.eventDbId, type, ...(delivery ? { level: delivery.level, email: delivery.emailQueued, pushed: delivery.pushed } : {}) },
  });
  return outcome;
}
