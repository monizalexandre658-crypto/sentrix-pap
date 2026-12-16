// Cadeia de avisos e PIN de coação.
//
// Cadeia: os alertas mais graves (ignição sem a chave do telemóvel, telemóvel afastou-se do carro em andamento,
// retransmissão suspeita, em movimento sem chave, caixa aberta) criam uma linha AlertEscalation quando o email
// ao dono é colocado em envio. O dono confirma na aplicação que viu o aviso. Se não confirmar em 10 min, o
// processo periódico avisa os guardiões por email (SMS e chamadas precisariam de um fornecedor pago: não há).
//
// Coação: o PIN de coação usado para baixar a proteção parece funcionar (a aplicação mostra o modo pedido), mas
// o dispositivo recebe theftActive=true (todas as regras com alerta) e os guardiões são avisados logo, sem
// passar pelo dono (quem obrigou o dono pode estar a ver o telemóvel dele). Nada disto aparece na aplicação.
// Termina com o PIN normal (POST /api/vehicles/:id/duress/clear).

import type { PrismaClient } from "../../generated/prisma/client";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { OutboxService } from "../outbox.service";
import { writeAudit, writeAuditSafely } from "../audit.service";
import { escapeHtml, formatDate } from "../watchdog/device-silence-alert.service";

export const ESCALATION_DELAY_MS = 10 * 60 * 1000;

/** Tipos de evento que entram na cadeia de avisos (quando o email ao dono é enviado). */
export const ESCALATED_TYPES = [
  "IGNITION_WITHOUT_KEY", "PHONE_LEFT_MOVING", "RELAY_SUSPECTED", "MOVING_WITHOUT_KEY", "TAMPER_DETECTED",
] as const;

export function isEscalated(type: string): boolean {
  return (ESCALATED_TYPES as readonly string[]).includes(type);
}

const KIND_TEXT: Record<string, string> = {
  IGNITION_WITHOUT_KEY: "a ignição foi ligada sem a chave do telemóvel do dono",
  PHONE_LEFT_MOVING: "o telemóvel do dono deixou o carro enquanto o carro andava",
  RELAY_SUSPECTED: "o sinal do telemóvel do dono parece estar a ser retransmitido de longe",
  MOVING_WITHOUT_KEY: "o carro andou sem a chave do telemóvel do dono",
  TAMPER_DETECTED: "a caixa do dispositivo foi aberta ou arrancada",
  DURESS: "o dono usou o PIN de coação: pode estar a ser obrigado a desligar a proteção",
};

export interface EscalationDeps {
  prisma?: PrismaClient;
  outbox?: Pick<OutboxService, "enqueue">;
  now?: () => Date;
}

export function buildGuardianEmail(kind: string, at: Date,
  v: { plate: string; brand: string; model: string; ownerName: string }, guardianName: string): { subject: string; html: string } {
  const vehicle = `${v.brand} ${v.model} (${v.plate})`;
  const p = (t: string) => `<p style="margin:0 0 12px;line-height:1.5">${t}</p>`;
  const duress = kind === "DURESS";
  const subject = duress
    ? `SentriX: alerta de ${v.ownerName.substring(0, 40)} - ${v.plate}`
    : `SentriX: ${v.ownerName.substring(0, 40)} não confirmou um alerta - ${v.plate}`;
  const what = KIND_TEXT[kind] ?? "aconteceu um alerta importante";
  const body =
    p(`Olá, ${escapeHtml(guardianName)}.`) +
    p(`${escapeHtml(v.ownerName)} escolheu-o como guardião no SentriX. No veículo <strong>${escapeHtml(vehicle)}</strong>, ` +
      `${escapeHtml(what)}, às <strong>${escapeHtml(formatDate(at))}</strong>.`) +
    (duress
      ? p("<strong>Não responda pelo telemóvel do dono.</strong> Tente contactá-lo por outro meio e, se não conseguir ou se suspeitar de perigo, ligue 112.")
      : p(`${escapeHtml(v.ownerName)} não confirmou este aviso nos últimos 10 minutos. Tente contactá-lo. ` +
          "Se não conseguir e suspeitar de roubo, contacte as autoridades (112).")) +
    p("Este aviso não confirma um crime: pode haver uma explicação normal.");
  const html = `<!DOCTYPE html><html lang="pt"><head><meta charset="UTF-8"></head>` +
    `<body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px;margin:0 auto;padding:16px">` +
    `<h1 style="font-size:18px;margin:0 0 16px">${duress ? "Alerta silencioso" : "Alerta não confirmado"}</h1>` + body +
    `<p style="margin:16px 0 0;font-size:12px;color:#5b6472">Mensagem automática do SentriX.</p></body></html>`;
  return { subject, html };
}

export class DuressNotActiveError extends Error {
  constructor() { super("Não há nenhum alerta de coação ativo."); this.name = "DuressNotActiveError"; }
}

export class AlertEscalationService {
  constructor(private readonly deps: EscalationDeps = {}) {}
  private get db(): PrismaClient { return this.deps.prisma ?? defaultPrisma; }
  private now(): Date { return this.deps.now ? this.deps.now() : new Date(); }

  /** Cria a linha da cadeia (chamado quando o email ao dono foi colocado em envio). Nunca lança. */
  async open(input: { vehicleId: number; userId: number; kind: string; eventDbId?: number; occurredAt: Date }): Promise<number | null> {
    try {
      const r = await this.db.alertEscalation.create({
        data: { vehicleId: input.vehicleId, userId: input.userId, kind: input.kind, eventDbId: input.eventDbId ?? null, occurredAt: input.occurredAt },
        select: { id: true },
      });
      return r.id;
    } catch (err) {
      console.error("[SentriX] Cadeia de avisos não criada:", err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  /** Alertas por confirmar do dono (para a aplicação). */
  async pending(userId: number, vehicleId: number) {
    const rows = await this.db.alertEscalation.findMany({
      where: { userId, vehicleId, acknowledgedAt: null, kind: { not: "DURESS" } },
      orderBy: { id: "desc" }, take: 20,
      select: { id: true, kind: true, occurredAt: true, createdAt: true, escalatedAt: true },
    });
    return rows.map((r) => ({
      id: r.id, kind: r.kind, occurredAt: r.occurredAt.toISOString(), createdAt: r.createdAt.toISOString(),
      guardiansNotified: r.escalatedAt !== null,
    }));
  }

  /** O dono confirma que viu (idempotente). false = não existe ou não é dele. A coação não se confirma aqui. */
  async acknowledge(userId: number, vehicleId: number, id: number): Promise<boolean> {
    const { count } = await this.db.alertEscalation.updateMany({
      where: { id, userId, vehicleId, kind: { not: "DURESS" }, acknowledgedAt: null },
      data: { acknowledgedAt: this.now() },
    });
    if (count > 0) await writeAuditSafely({ action: "ALERT_ACKNOWLEDGED", outcome: "OK", userId, vehicleId, metadata: { escalationId: id } });
    else {
      const exists = await this.db.alertEscalation.findFirst({ where: { id, userId, vehicleId, kind: { not: "DURESS" } }, select: { id: true } });
      if (!exists) return false;
    }
    return true;
  }

  private async emailGuardians(escalationId: number, vehicleId: number, userId: number, kind: string, at: Date): Promise<number> {
    const v = await this.db.vehicle.findUnique({
      where: { id: vehicleId },
      select: { plate: true, brand: true, model: true, user: { select: { name: true } } },
    });
    const guardians = await this.db.guardian.findMany({ where: { userId }, orderBy: { id: "asc" } });
    if (!v) return 0;
    const outbox = this.deps.outbox ?? new OutboxService();
    let n = 0;
    for (const g of guardians) {
      try {
        const { subject, html } = buildGuardianEmail(kind, at, { plate: v.plate, brand: v.brand, model: v.model, ownerName: v.user.name }, g.name);
        // A fila de envio está associada ao dono (userId); o destinatário é o guardião.
        await outbox.enqueue(userId, null, g.email, subject, html);
        n++;
      } catch (err) {
        console.error("[SentriX] Aviso ao guardião não colocado em envio:", err instanceof Error ? err.message : String(err));
      }
    }
    await writeAuditSafely({ action: "ALERT_ESCALATED", outcome: n > 0 ? "QUEUED" : "NO_GUARDIANS", userId, vehicleId, metadata: { escalationId, kind, guardians: n } });
    return n;
  }

  /**
   * Reserva o alerta para escalar (escrita condicional): só uma chamada devolve true, mesmo com dois processos
   * em paralelo ou com o dono a confirmar entretanto.
   */
  async claim(id: number): Promise<boolean> {
    const { count } = await this.db.alertEscalation.updateMany({
      where: { id, acknowledgedAt: null, escalatedAt: null }, data: { escalatedAt: this.now() },
    });
    return count > 0;
  }

  /** Processo periódico: alertas não confirmados há 10 min vão aos guardiões (uma vez por alerta). */
  async escalateDue(): Promise<number> {
    const limit = new Date(this.now().getTime() - ESCALATION_DELAY_MS);
    const due = await this.db.alertEscalation.findMany({
      where: { acknowledgedAt: null, escalatedAt: null, createdAt: { lte: limit } },
      orderBy: { id: "asc" }, take: 200,
      select: { id: true, vehicleId: true, userId: true, kind: true, occurredAt: true },
    });
    let n = 0;
    for (const e of due) {
      if (!(await this.claim(e.id))) continue;
      try { await this.emailGuardians(e.id, e.vehicleId, e.userId, e.kind, e.occurredAt); n++; }
      catch (err) { console.error("[SentriX] Escalada falhou:", e.id, err instanceof Error ? err.message : String(err)); }
    }
    return n;
  }

  /** PIN de coação usado: modo roubo encoberto no dispositivo e guardiões avisados logo. */
  async triggerDuress(vehicleId: number, userId: number, operation: string): Promise<void> {
    const now = this.now();
    const id = await this.db.$transaction(async (tx) => {
      await tx.vehicleModeState.upsert({
        where: { vehicleId },
        create: { vehicleId, duressActive: true, duressSince: now, version: 1 },
        update: { duressActive: true, duressSince: now },
      });
      const e = await tx.alertEscalation.create({
        data: { vehicleId, userId, kind: "DURESS", occurredAt: now, escalatedAt: now },
        select: { id: true },
      });
      await writeAudit({ action: "DURESS_TRIGGERED", outcome: "OK", userId, vehicleId, metadata: { operation, escalationId: e.id } }, tx);
      return e.id;
    });
    try { await this.emailGuardians(id, vehicleId, userId, "DURESS", now); }
    catch (err) { console.error("[SentriX] Aviso de coação aos guardiões falhou:", err instanceof Error ? err.message : String(err)); }
  }

  async clearDuress(vehicleId: number, userId: number): Promise<void> {
    const { count } = await this.db.vehicleModeState.updateMany({
      where: { vehicleId, duressActive: true, vehicle: { userId } },
      data: { duressActive: false, duressSince: null },
    });
    if (count === 0) throw new DuressNotActiveError();
    await writeAuditSafely({ action: "DURESS_CLEARED", outcome: "OK", userId, vehicleId });
  }
}

export const alertEscalationService = new AlertEscalationService();
