// "Ninguém fica para trás": alguém (criança, idoso, animal) ficou dentro do carro depois de o dono sair.
//
// O dispositivo junta três sinais e só então envia OCCUPANT_LEFT_BEHIND: motor desligado, o telemóvel do dono
// afastou-se (ou, sem telemóvel-chave, o carro parado há algum tempo) e o radar do habitáculo sente presença
// (respiração) durante vários segundos seguidos. Repete o evento com a temperatura enquanto a situação durar e
// envia OCCUPANT_CLEARED quando acaba (o dono voltou, ou o radar deixou de sentir alguém).
//
// Escada de avisos (contada pela hora do servidor, não pela do dispositivo):
//   0 min   dono: push urgente + email, com "Já fui buscar" / "Não está ninguém" na app
//   2 min   sem resposta: guardiões e contacto de emergência (email), lembrete ao dono
//   5 min   ou temperatura perigosa: EMERGÊNCIA para todos, a pedir que liguem 112, com a localização e o
//           hospital mais próximo. O SentriX não contacta as autoridades (decisão do projeto).
// Um evento que chega muito atrasado (caixa negra, sem rede) avisa só o dono: a escada já não faz sentido.
// A proteção vem ligada por defeito em cada veículo; só o dono a desliga, com o PIN.

import type { PrismaClient } from "../../generated/prisma/client";
import type { OccupantAlertOutcome, OccupantAlertStep } from "../../generated/prisma/enums";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { OutboxService } from "../outbox.service";
import { writeAuditSafely } from "../audit.service";
import { escapeHtml, formatDate } from "../watchdog/device-silence-alert.service";
import { findNearestPlace, type NearbyPlace } from "../report/nearby-places.service";
import { pushService, type PushMessage } from "../push/push.service";

export const GUARDIANS_AFTER_MS = 2 * 60 * 1000;
export const EMERGENCY_AFTER_MS = 5 * 60 * 1000;
/** Acima disto o interior de um carro já é perigoso para uma criança: passa logo a emergência. */
export const EMERGENCY_TEMP_C = 35;
/** Evento que chega ao servidor mais de 10 min depois de acontecer: só avisa o dono. */
export const LATE_AFTER_MS = 10 * 60 * 1000;
/** Ciclo rápido do servidor enquanto houver alertas abertos. */
export const OCCUPANT_TICK_MS = 15_000;

export type OccupantEventOutcome = "OPENED" | "UPDATED" | "RESOLVED" | "DISABLED" | "NO_VEHICLE" | "NO_OPEN_ALERT" | "REPEAT_IGNORED" | "SKIPPED" | "FAILED";

export class OccupantAlertNotFoundError extends Error {
  constructor() { super("Alerta não encontrado ou já terminado."); this.name = "OccupantAlertNotFoundError"; }
}

/** Temperatura do habitáculo vinda do dispositivo: número plausível, senão ignorada. */
export function parseCabinTemp(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < -40 || n > 100) return null;
  return Math.round(n * 10) / 10;
}

export function parseOwnerOutcome(raw: unknown): OccupantAlertOutcome | null {
  return raw === "RESCUED" || raw === "FALSE_ALARM" ? raw : null;
}

const STEP_ORDER: Record<OccupantAlertStep, number> = { OWNER: 0, GUARDIANS: 1, EMERGENCY: 2 };

// ── Emails ────────────────────────────────────────────────────────────────────────────────────────────────

interface VehicleInfo { plate: string; brand: string; model: string; color: string | null; ownerName: string }

const p = (t: string) => `<p style="margin:0 0 12px;line-height:1.5">${t}</p>`;
function wrap(title: string, body: string, danger: boolean): string {
  return `<!DOCTYPE html><html lang="pt"><head><meta charset="UTF-8"></head>` +
    `<body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px;margin:0 auto;padding:16px">` +
    `<h1 style="font-size:19px;margin:0 0 16px;color:${danger ? "#B42318" : "#1f2933"}">${escapeHtml(title)}</h1>` + body +
    `<p style="margin:16px 0 0;font-size:12px;color:#5b6472">Mensagem automática do SentriX. O SentriX avisa, mas não substitui ` +
    `o cuidado de quem conduz nem contacta as autoridades.</p></body></html>`;
}
function vehicleText(v: VehicleInfo): string {
  return `${v.brand} ${v.model}${v.color ? `, ${v.color}` : ""} (${v.plate})`;
}
function tempText(t: number | null): string {
  return t === null ? "" : p(`Temperatura no interior do carro: <strong>${t.toFixed(1).replace(".", ",")} °C</strong>.`);
}
export function mapLink(lat: number, lon: number): string {
  const la = lat.toFixed(6), lo = lon.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=18/${la}/${lo}`;
}
function locationText(loc: { latitude: number; longitude: number; at: Date | null } | null): string {
  if (!loc) return p("A localização do carro ainda não está disponível.");
  return p(`Localização do carro${loc.at ? ` (às ${escapeHtml(formatDate(loc.at))})` : ""}: ` +
    `<a href="${mapLink(loc.latitude, loc.longitude)}">abrir no mapa</a> ` +
    `(${loc.latitude.toFixed(5)}, ${loc.longitude.toFixed(5)}).`);
}

/** Local mais próximo (hospital ou esquadra): nome, morada, distância e coordenadas, com ligação ao mapa. */
function placeText(label: string, place: NearbyPlace | null): string {
  if (!place) return "";
  return p(`${label}: <strong>${escapeHtml(place.name)}</strong>` +
    `${place.address ? `, ${escapeHtml(place.address)}` : ""} (a cerca de ${place.distanceKm.toFixed(1).replace(".", ",")} km; ` +
    `<a href="${mapLink(place.latitude, place.longitude)}">${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)}</a>).`);
}

export function buildOwnerEmail(v: VehicleInfo, at: Date, temp: number | null, late: boolean) {
  const subject = late
    ? `SentriX: aviso atrasado - pode ter ficado alguém no carro - ${v.plate}`
    : `URGENTE SentriX: pode ter ficado alguém no carro - ${v.plate}`;
  const body =
    p(`Olá, ${escapeHtml(v.ownerName)}.`) +
    p(`O SentriX do veículo <strong>${escapeHtml(vehicleText(v))}</strong> sente alguém dentro do carro desde as ` +
      `<strong>${escapeHtml(formatDate(at))}</strong>, depois de o motor ser desligado e de o seu telemóvel se afastar.`) +
    tempText(temp) +
    (late
      ? p("Este aviso chegou atrasado porque o dispositivo esteve sem rede. Confirme o quanto antes que está tudo bem.")
      : p("<strong>Volte ao carro já, ou peça a alguém que vá.</strong> Uma criança, um idoso ou um animal fechado num carro " +
          "pode correr perigo em poucos minutos, sobretudo com calor.") +
        p("Na aplicação, escolha <strong>«Já fui buscar»</strong> ou <strong>«Não está ninguém»</strong>. Se não responder em " +
          "2 minutos, os seus guardiões e o seu contacto de emergência serão avisados.")) +
    p("<strong>Se houver perigo, ligue 112.</strong>");
  return { subject, html: wrap(late ? "Aviso atrasado: alguém no carro?" : "Pode ter ficado alguém no carro", body, !late) };
}

export function buildGuardianEmail(v: VehicleInfo, recipientName: string, at: Date, temp: number | null,
  loc: { latitude: number; longitude: number; at: Date | null } | null) {
  const subject = `URGENTE SentriX: pode estar alguém fechado no carro de ${v.ownerName.substring(0, 40)} - ${v.plate}`;
  const body =
    p(`Olá, ${escapeHtml(recipientName)}.`) +
    p(`${escapeHtml(v.ownerName)} escolheu-o como pessoa de confiança no SentriX. O dispositivo do veículo ` +
      `<strong>${escapeHtml(vehicleText(v))}</strong> sente alguém dentro do carro desde as ` +
      `<strong>${escapeHtml(formatDate(at))}</strong>, com o carro desligado e o dono afastado, e ` +
      `${escapeHtml(v.ownerName)} ainda não respondeu ao aviso.`) +
    tempText(temp) + locationText(loc) +
    p(`<strong>Tente falar já com ${escapeHtml(v.ownerName)}.</strong> Se não conseguir e estiver perto, vá ao carro.`) +
    p("<strong>Se houver perigo, ligue 112.</strong>") +
    p("Este aviso não confirma que esteja alguém no carro: pode haver uma explicação normal.");
  return { subject, html: wrap("Pode estar alguém fechado num carro", body, true) };
}

export function buildEmergencyEmail(v: VehicleInfo, recipientName: string, at: Date, temp: number | null, maxTemp: number | null,
  loc: { latitude: number; longitude: number; at: Date | null } | null, hospital: NearbyPlace | null, byTemp: boolean,
  police: NearbyPlace | null = null) {
  const subject = `EMERGÊNCIA SentriX: ligue 112 - alguém pode estar fechado no carro - ${v.plate}`;
  const why = byTemp
    ? "a temperatura dentro do carro chegou a um nível perigoso"
    : "ninguém respondeu aos avisos nos últimos minutos";
  const say = `«Pode estar uma criança, um idoso ou um animal fechado num carro: ${vehicleText(v)}` +
    (loc ? `, nas coordenadas ${loc.latitude.toFixed(5)}, ${loc.longitude.toFixed(5)}` : "") + "».";
  const body =
    p(`Olá, ${escapeHtml(recipientName)}.`) +
    p(`O SentriX sente alguém dentro do veículo <strong>${escapeHtml(vehicleText(v))}</strong> desde as ` +
      `<strong>${escapeHtml(formatDate(at))}</strong> e ${why}.`) +
    tempText(temp) +
    (maxTemp !== null && temp !== null && maxTemp > temp ? p(`Temperatura máxima registada: ${maxTemp.toFixed(1).replace(".", ",")} °C.`) : "") +
    locationText(loc) +
    p("<strong>Ligue 112 agora</strong> (o SentriX não contacta as autoridades sozinho). Pode dizer: " + escapeHtml(say)) +
    placeText("Hospital mais próximo", hospital) +
    placeText("Esquadra mais próxima", police) +
    (loc && (!hospital || !police) ? p("Não foi possível encontrar todos os locais próximos; o 112 encaminha a ajuda a partir das coordenadas.") : "") +
    p("Se estiver junto ao carro e a pessoa ou o animal estiver em sofrimento, siga as indicações do 112.");
  return { subject, html: wrap("Emergência: ligue 112", body, true) };
}

export function buildClosedEmail(v: VehicleInfo, recipientName: string, outcome: OccupantAlertOutcome) {
  const how: Record<OccupantAlertOutcome, string> = {
    RESCUED: `${v.ownerName} confirmou na aplicação que já foi ao carro.`,
    FALSE_ALARM: `${v.ownerName} confirmou na aplicação que não estava ninguém no carro.`,
    OWNER_RETURNED: `o telemóvel de ${v.ownerName} voltou a estar junto ao carro.`,
    SENSOR_CLEARED: "o dispositivo deixou de sentir alguém dentro do carro.",
  };
  const subject = `SentriX: situação terminada - ${v.plate}`;
  const body = p(`Olá, ${escapeHtml(recipientName)}.`) +
    p(`O aviso sobre o veículo <strong>${escapeHtml(vehicleText(v))}</strong> terminou: ${escapeHtml(how[outcome])}`) +
    (outcome === "SENSOR_CLEARED" ? p(`Se ainda não falou com ${escapeHtml(v.ownerName)}, confirme que está tudo bem.`) : "") +
    p("Obrigado por estar atento.");
  return { subject, html: wrap("Situação terminada", body, false) };
}

// ── Serviço ───────────────────────────────────────────────────────────────────────────────────────────────

export interface OccupantDeps {
  prisma?: PrismaClient;
  outbox?: Pick<OutboxService, "enqueue">;
  push?: { sendToUser(userId: number, m: PushMessage): Promise<number> };
  findPlace?: (kind: "hospital" | "police", lat: number, lon: number) => Promise<NearbyPlace | null>;
  now?: () => Date;
}

export interface OccupantEventInput {
  eventDbId: number;
  type: string;
  vehicleId: number;
  deviceId: number;
  occurredAt: Date;
  extra?: Record<string, unknown>;
}

export class OccupantAlertService {
  constructor(private readonly deps: OccupantDeps = {}) {}
  private get db(): PrismaClient { return this.deps.prisma ?? defaultPrisma; }
  private now(): Date { return this.deps.now ? this.deps.now() : new Date(); }
  private outbox() { return this.deps.outbox ?? new OutboxService(); }
  private push() { return this.deps.push ?? pushService; }

  private async vehicleInfo(vehicleId: number) {
    return this.db.vehicle.findUnique({
      where: { id: vehicleId },
      select: {
        plate: true, brand: true, model: true, color: true, occupantProtection: true,
        user: { select: { id: true, name: true, email: true, emergencyEmail: true } },
      },
    });
  }

  private async lastLocation(vehicleId: number) {
    const l = await this.db.vehicleLocation.findFirst({
      where: { vehicleId }, orderBy: [{ deviceTimestamp: { sort: "desc", nulls: "last" } }, { id: "desc" }],
      select: { latitude: true, longitude: true, deviceTimestamp: true },
    });
    return l ? { latitude: l.latitude, longitude: l.longitude, at: l.deviceTimestamp } : null;
  }

  /** Guardiões + contacto de emergência do dono, sem repetidos e sem o próprio dono. */
  private async helpers(userId: number, ownerEmail: string, emergencyEmail: string | null) {
    const guardians = await this.db.guardian.findMany({ where: { userId }, orderBy: { id: "asc" }, select: { name: true, email: true } });
    const list: { name: string; email: string }[] = [];
    const seen = new Set([ownerEmail.toLowerCase()]);
    for (const g of guardians) {
      if (seen.has(g.email.toLowerCase())) continue;
      seen.add(g.email.toLowerCase()); list.push(g);
    }
    if (emergencyEmail && !seen.has(emergencyEmail.toLowerCase())) list.push({ name: "contacto de emergência", email: emergencyEmail });
    return list;
  }

  /** Eventos do dispositivo (chamado na receção dos eventos). Nunca lança. */
  async handleDeviceEvent(input: OccupantEventInput): Promise<OccupantEventOutcome> {
    if (input.type !== "OCCUPANT_LEFT_BEHIND" && input.type !== "OCCUPANT_CLEARED") return "SKIPPED";
    try {
      return input.type === "OCCUPANT_LEFT_BEHIND" ? await this.onDetected(input) : await this.onCleared(input);
    } catch (err) {
      console.error("[SentriX Ocupante] Falha ao tratar o evento:", err instanceof Error ? err.message : String(err));
      return "FAILED";
    }
  }

  private async onDetected(input: OccupantEventInput): Promise<OccupantEventOutcome> {
    const v = await this.vehicleInfo(input.vehicleId);
    if (!v?.user) return "NO_VEHICLE";
    if (!v.occupantProtection) {
      await writeAuditSafely({ action: "OCCUPANT_ALERT_IGNORED", outcome: "DISABLED", userId: v.user.id, vehicleId: input.vehicleId, deviceId: input.deviceId, metadata: { eventDbId: input.eventDbId } });
      return "DISABLED";
    }
    const now = this.now();
    const temp = parseCabinTemp(input.extra?.tempC);
    const late = now.getTime() - input.occurredAt.getTime() > LATE_AFTER_MS;

    // Um só alerta aberto por veículo: a linha do veículo fica presa durante a decisão.
    const r = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${input.vehicleId} FOR UPDATE`;
      const open = await tx.occupantAlert.findFirst({ where: { vehicleId: input.vehicleId, resolvedAt: null }, orderBy: { id: "desc" } });
      if (open) {
        const max = temp === null ? open.maxCabinTempC : Math.max(temp, open.maxCabinTempC ?? temp);
        const u = await tx.occupantAlert.update({
          where: { id: open.id },
          data: { ...(temp !== null ? { cabinTempC: temp } : {}), maxCabinTempC: max, lastReadingAt: input.occurredAt },
        });
        return { created: false, alert: u };
      }
      // Leitura repetida do mesmo episódio (o dispositivo reenvia a temperatura): só atualiza. Se o alerta já
      // terminou (o dono respondeu), não abre outro — a resposta do dono vale para o episódio inteiro.
      if (input.extra?.repeat === true) return null;
      const a = await tx.occupantAlert.create({
        data: {
          vehicleId: input.vehicleId, userId: v.user.id, deviceId: input.deviceId, eventDbId: input.eventDbId,
          detectedAt: input.occurredAt, cabinTempC: temp, maxCabinTempC: temp, lastReadingAt: input.occurredAt, late,
        },
      });
      return { created: true, alert: a };
    });

    if (!r) return "REPEAT_IGNORED";
    if (r.created) {
      await this.notifyOwner(r.alert.id, input.vehicleId, v, input.occurredAt, temp, late);
      await writeAuditSafely({ action: "OCCUPANT_ALERT_OPENED", outcome: late ? "LATE" : "OK", userId: v.user.id, vehicleId: input.vehicleId, deviceId: input.deviceId, metadata: { alertId: r.alert.id, eventDbId: input.eventDbId, tempC: temp } });
    }
    // Calor perigoso: não espera pelos minutos da escada.
    if (!r.alert.late && temp !== null && temp >= EMERGENCY_TEMP_C && r.alert.step !== "EMERGENCY") {
      await this.advance(r.alert.id, "EMERGENCY", true);
    }
    return r.created ? "OPENED" : "UPDATED";
  }

  private async onCleared(input: OccupantEventInput): Promise<OccupantEventOutcome> {
    const outcome: OccupantAlertOutcome = input.extra?.reason === "OWNER_RETURNED" ? "OWNER_RETURNED" : "SENSOR_CLEARED";
    const open = await this.db.occupantAlert.findFirst({
      where: { vehicleId: input.vehicleId, resolvedAt: null, detectedAt: { lte: input.occurredAt } },
      orderBy: { id: "desc" }, select: { id: true, userId: true },
    });
    if (!open) return "NO_OPEN_ALERT";
    await this.resolve(open.id, outcome, open.userId);
    return "RESOLVED";
  }

  private async notifyOwner(alertId: number, vehicleId: number, v: NonNullable<Awaited<ReturnType<OccupantAlertService["vehicleInfo"]>>>,
    at: Date, temp: number | null, late: boolean) {
    const info = { plate: v.plate, brand: v.brand, model: v.model, color: v.color, ownerName: v.user.name };
    await this.push().sendToUser(v.user.id, {
      title: late ? "Aviso atrasado: alguém no carro?" : "Pode ter ficado alguém no carro",
      body: `O SentriX sente alguém dentro do ${v.brand} ${v.model} (${v.plate})${temp !== null ? `, ${temp.toFixed(1).replace(".", ",")} °C` : ""}. Toque para responder.`,
      data: { type: "OCCUPANT_ALERT", alertId: String(alertId), vehicleId: String(vehicleId) },
      urgent: !late,
    });
    try {
      const { subject, html } = buildOwnerEmail(info, at, temp, late);
      await this.outbox().enqueue(v.user.id, null, v.user.email, subject, html);
    } catch (err) {
      console.error("[SentriX Ocupante] Email ao dono não colocado em envio:", err instanceof Error ? err.message : String(err));
    }
    await this.db.occupantAlert.update({ where: { id: alertId }, data: { ownerNotifiedAt: this.now() } });
  }

  /**
   * Sobe um degrau (escrita condicional: só uma chamada ganha, mesmo com dois processos ou com o dono a
   * responder entretanto). EMERGENCY avisa todos; GUARDIANS avisa guardiões e contacto de emergência.
   */
  async advance(alertId: number, to: "GUARDIANS" | "EMERGENCY", byTemp = false): Promise<boolean> {
    const lower = (Object.keys(STEP_ORDER) as OccupantAlertStep[]).filter((s) => STEP_ORDER[s] < STEP_ORDER[to]);
    const now = this.now();
    const { count } = await this.db.occupantAlert.updateMany({
      where: { id: alertId, resolvedAt: null, late: false, step: { in: lower } },
      data: to === "EMERGENCY" ? { step: to, emergencyNotifiedAt: now } : { step: to, guardiansNotifiedAt: now },
    });
    if (count === 0) return false;

    const a = await this.db.occupantAlert.findUnique({ where: { id: alertId } });
    if (!a) return false;
    const v = await this.vehicleInfo(a.vehicleId);
    if (!v?.user) return false;
    const info = { plate: v.plate, brand: v.brand, model: v.model, color: v.color, ownerName: v.user.name };
    const loc = await this.lastLocation(a.vehicleId);
    const people = await this.helpers(v.user.id, v.user.email, v.user.emergencyEmail);
    let sent = 0;

    if (to === "GUARDIANS") {
      for (const h of people) {
        try {
          const { subject, html } = buildGuardianEmail(info, h.name, a.detectedAt, a.cabinTempC, loc);
          await this.outbox().enqueue(v.user.id, null, h.email, subject, html); sent++;
        } catch (err) { console.error("[SentriX Ocupante] Aviso ao guardião falhou:", err instanceof Error ? err.message : String(err)); }
      }
      await this.push().sendToUser(v.user.id, {
        title: "Ainda não respondeu: guardiões avisados",
        body: `Pode estar alguém no ${v.brand} ${v.model}. Responda na app.`,
        data: { type: "OCCUPANT_ALERT", alertId: String(a.id), vehicleId: String(a.vehicleId) }, urgent: true,
      });
    } else {
      // Hospital e esquadra mais próximos (cada um pode faltar sem impedir o aviso).
      let hospital: NearbyPlace | null = null;
      let police: NearbyPlace | null = null;
      if (loc) {
        const find = this.deps.findPlace ?? findNearestPlace;
        [hospital, police] = await Promise.all([
          find("hospital", loc.latitude, loc.longitude).catch(() => null),
          find("police", loc.latitude, loc.longitude).catch(() => null),
        ]);
      }
      // A emergência vai também ao dono.
      for (const h of [{ name: v.user.name, email: v.user.email }, ...people]) {
        try {
          const { subject, html } = buildEmergencyEmail(info, h.name, a.detectedAt, a.cabinTempC, a.maxCabinTempC, loc, hospital, byTemp, police);
          await this.outbox().enqueue(v.user.id, null, h.email, subject, html); sent++;
        } catch (err) { console.error("[SentriX Ocupante] Aviso de emergência falhou:", err instanceof Error ? err.message : String(err)); }
      }
      // Quem salta diretamente para a emergência também conta como guardiões avisados.
      if (!a.guardiansNotifiedAt) await this.db.occupantAlert.update({ where: { id: a.id }, data: { guardiansNotifiedAt: now } });
      await this.push().sendToUser(v.user.id, {
        title: "EMERGÊNCIA: ligue 112",
        body: `Pode estar alguém fechado no ${v.brand} ${v.model}${a.cabinTempC !== null ? ` (${a.cabinTempC.toFixed(1).replace(".", ",")} °C)` : ""}.`,
        data: { type: "OCCUPANT_ALERT", alertId: String(a.id), vehicleId: String(a.vehicleId) }, urgent: true,
      });
    }
    await writeAuditSafely({ action: "OCCUPANT_ALERT_STEP", outcome: to, userId: v.user.id, vehicleId: a.vehicleId, metadata: { alertId: a.id, emails: sent, byTemp } });
    return true;
  }

  /** Fecha o alerta (uma vez) e avisa quem já tinha sido envolvido. */
  private async resolve(alertId: number, outcome: OccupantAlertOutcome, userId: number): Promise<boolean> {
    const { count } = await this.db.occupantAlert.updateMany({
      where: { id: alertId, resolvedAt: null }, data: { resolvedAt: this.now(), outcome },
    });
    if (count === 0) return false;
    const a = await this.db.occupantAlert.findUnique({ where: { id: alertId } });
    if (a?.guardiansNotifiedAt) {
      const v = await this.vehicleInfo(a.vehicleId);
      if (v?.user) {
        const info = { plate: v.plate, brand: v.brand, model: v.model, color: v.color, ownerName: v.user.name };
        const people = await this.helpers(v.user.id, v.user.email, v.user.emergencyEmail);
        for (const h of people) {
          try {
            const { subject, html } = buildClosedEmail(info, h.name, outcome);
            await this.outbox().enqueue(v.user.id, null, h.email, subject, html);
          } catch (err) { console.error("[SentriX Ocupante] Aviso de fim falhou:", err instanceof Error ? err.message : String(err)); }
        }
      }
    }
    await writeAuditSafely({ action: "OCCUPANT_ALERT_RESOLVED", outcome, userId, vehicleId: a?.vehicleId, metadata: { alertId } });
    return true;
  }

  /** O dono responde na app: "Já fui buscar" (RESCUED) ou "Não está ninguém" (FALSE_ALARM). */
  async respond(userId: number, vehicleId: number, alertId: number, outcome: OccupantAlertOutcome): Promise<void> {
    const a = await this.db.occupantAlert.findFirst({ where: { id: alertId, vehicleId, userId, resolvedAt: null }, select: { id: true } });
    if (!a) throw new OccupantAlertNotFoundError();
    if (!(await this.resolve(a.id, outcome, userId))) throw new OccupantAlertNotFoundError();
  }

  /** Alerta aberto do veículo (para a app). */
  async active(userId: number, vehicleId: number) {
    const a = await this.db.occupantAlert.findFirst({
      where: { userId, vehicleId, resolvedAt: null }, orderBy: { id: "desc" },
    });
    if (!a) return null;
    return {
      id: a.id, step: a.step, late: a.late,
      detectedAt: a.detectedAt.toISOString(), createdAt: a.createdAt.toISOString(),
      cabinTempC: a.cabinTempC, maxCabinTempC: a.maxCabinTempC,
      lastReadingAt: a.lastReadingAt?.toISOString() ?? null,
      guardiansNotified: a.guardiansNotifiedAt !== null, emergency: a.emergencyNotifiedAt !== null,
      guardiansAt: new Date(a.createdAt.getTime() + GUARDIANS_AFTER_MS).toISOString(),
      emergencyAt: new Date(a.createdAt.getTime() + EMERGENCY_AFTER_MS).toISOString(),
    };
  }

  /** Últimos alertas terminados (histórico na app e números para a validação). */
  async history(userId: number, vehicleId: number) {
    const rows = await this.db.occupantAlert.findMany({
      where: { userId, vehicleId, resolvedAt: { not: null } }, orderBy: { id: "desc" }, take: 20,
    });
    return rows.map((a) => ({
      id: a.id, detectedAt: a.detectedAt.toISOString(), resolvedAt: a.resolvedAt!.toISOString(),
      outcome: a.outcome, step: a.step, maxCabinTempC: a.maxCabinTempC, late: a.late,
    }));
  }

  /** Ligar/desligar a proteção do veículo (desligar exige o PIN, verificado no controlador). */
  async setProtection(userId: number, vehicleId: number, enabled: boolean): Promise<boolean> {
    const { count } = await this.db.vehicle.updateMany({
      where: { id: vehicleId, userId }, data: { occupantProtection: enabled, occupantProtectionChangedAt: this.now() },
    });
    if (count > 0) await writeAuditSafely({ action: "OCCUPANT_PROTECTION_CHANGED", outcome: enabled ? "ON" : "OFF", userId, vehicleId });
    return count > 0;
  }

  async getProtection(userId: number, vehicleId: number): Promise<{ enabled: boolean; changedAt: string | null } | null> {
    const v = await this.db.vehicle.findFirst({ where: { id: vehicleId, userId }, select: { occupantProtection: true, occupantProtectionChangedAt: true } });
    return v ? { enabled: v.occupantProtection, changedAt: v.occupantProtectionChangedAt?.toISOString() ?? null } : null;
  }

  /** Ciclo rápido: sobe os degraus devidos. Devolve quantos degraus subiu. */
  async tick(): Promise<number> {
    const now = this.now().getTime();
    const open = await this.db.occupantAlert.findMany({
      where: { resolvedAt: null, late: false, step: { not: "EMERGENCY" } },
      orderBy: { id: "asc" }, take: 200,
      select: { id: true, step: true, createdAt: true, ownerNotifiedAt: true, maxCabinTempC: true },
    });
    let n = 0;
    for (const a of open) {
      const age = now - a.createdAt.getTime();
      const hot = a.maxCabinTempC !== null && a.maxCabinTempC >= EMERGENCY_TEMP_C;
      try {
        if (age >= EMERGENCY_AFTER_MS || hot) { if (await this.advance(a.id, "EMERGENCY", hot)) n++; }
        else if (a.step === "OWNER" && age >= GUARDIANS_AFTER_MS) { if (await this.advance(a.id, "GUARDIANS")) n++; }
      } catch (err) {
        console.error("[SentriX Ocupante] Escada falhou:", a.id, err instanceof Error ? err.message : String(err));
      }
    }
    return n;
  }
}

export const occupantAlertService = new OccupantAlertService();
