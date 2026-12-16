// Motor de modos (etapa 3) — o modo de vigilância de cada veículo, escolhido pelo dono.
//
//   PROTECTED     o normal: estacionado e vigiado. Sem linha na tabela = PROTECTED, versão 0.
//   WORKSHOP      oficina: outra pessoa pode conduzir sem alertas de movimento/ignição. Prazo obrigatório
//                 (10 min a 7 dias) e zona opcional (círculo de 100 m a 20 km). Baixa a proteção: pede o PIN.
//                 Não é permitido com uma declaração de roubo ativa.
//   LONG_ABSENCE  ausência longa (férias, hospital): vigilância mais apertada (relatório a cada 30 min).
//                 Sobe a proteção: não pede o PIN. Prazo opcional (até 90 dias).
//   "Em andamento" não é um modo: é o dispositivo que o deteta.
//
// Prazo: quando acaba, o servidor volta sozinho a PROTECTED (evento MODE_CHANGED de origem SYSTEM e email
// ao dono). O dispositivo também volta sozinho à hora marcada, mesmo sem rede (recebe o expiresAt).
//
// Zona da oficina: avaliada com as posições recebidas, só as medidas depois de o modo começar (a caixa negra
// pode enviar posições antigas). Saída → GEOFENCE_EXIT + email; regresso → GEOFENCE_ENTRY. Há uma margem
// (histerese) para o ruído do GNSS não fazer alternar.
//
// O dispositivo pergunta o modo a cada ~5 min (POST /api/telemetry/mode) e diz qual versão aplicou.

import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { VehicleMode } from "../../generated/prisma/enums";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { writeAudit, writeAuditSafely } from "../audit.service";
import { OutboxService } from "../outbox.service";
import { deliverOwnerAlert, type PushService } from "../push/push.service";
import { escapeHtml, formatDate } from "../watchdog/device-silence-alert.service";

type TxClient = Prisma.TransactionClient;
type Db = PrismaClient | TxClient;

export const MODES = ["PROTECTED", "WORKSHOP", "LONG_ABSENCE"] as const;
export const WORKSHOP_MIN_MIN = 10;
export const ABSENCE_MIN_MIN = 15;
export const WORKSHOP_MAX_MIN = 7 * 24 * 60;
export const ABSENCE_MAX_MIN = 90 * 24 * 60;
export const ZONE_MIN_RADIUS_M = 100;
export const ZONE_MAX_RADIUS_M = 20_000;
/** Regresso à zona só abaixo de raio − margem: o ruído do GNSS não faz alternar saída/entrada. */
export function zoneReentryRadiusM(radiusM: number): number {
  return radiusM - Math.min(50, radiusM / 4);
}

export const MODE_LABELS: Record<VehicleMode, string> = {
  PROTECTED: "Protegido",
  WORKSHOP: "Oficina",
  LONG_ABSENCE: "Ausência longa",
};

/** Baixar a proteção pede o PIN. */
export function requiresPin(target: VehicleMode): boolean {
  return target === "WORKSHOP";
}

export class ModeVehicleNotFoundError extends Error {
  constructor() { super("Veículo não encontrado."); this.name = "ModeVehicleNotFoundError"; }
}
export class ModeValidationError extends Error {
  constructor(message: string) { super(message); this.name = "ModeValidationError"; }
}
export class ModeTheftActiveError extends Error {
  constructor() {
    super("Há uma declaração de roubo ativa: não é possível passar ao modo Oficina.");
    this.name = "ModeTheftActiveError";
  }
}

export interface ModeZone { latitude: number; longitude: number; radiusM: number }

export interface ModeRequest {
  mode: VehicleMode;
  durationMin?: number;
  zone?: ModeZone | null;
}

export interface ModeView {
  mode: VehicleMode;
  label: string;
  version: number;
  since: string | null;
  expiresAt: string | null;
  zone: ModeZone | null;
  zoneOutside: boolean;
  theftActive: boolean;
  device: { appliedVersion: number | null; appliedAt: string | null; inSync: boolean };
}

/** O que o dispositivo recebe. sensitive = relatório de saúde a cada 30 min. */
export interface DeviceModeView {
  mode: VehicleMode;
  version: number;
  expiresAt: string | null;
  theftActive: boolean;
  sensitive: boolean;
}

type StateRow = {
  vehicleId: number;
  mode: VehicleMode;
  version: number;
  since: Date;
  expiresAt: Date | null;
  zoneLat: number | null;
  zoneLon: number | null;
  zoneRadiusM: number | null;
  zoneOutside: boolean;
  deviceAppliedVersion: number | null;
  deviceAppliedAt: Date | null;
};

// ── Validação do pedido do dono ───────────────────────────────────────────────

function isInt(v: unknown): v is number { return typeof v === "number" && Number.isInteger(v); }

export function validateModeRequest(body: unknown): { ok: true; data: ModeRequest } | { ok: false; message: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, message: "Pedido inválido." };
  const b = body as Record<string, unknown>;
  if (typeof b.mode !== "string" || !(MODES as readonly string[]).includes(b.mode)) {
    return { ok: false, message: "Modo inválido." };
  }
  const mode = b.mode as VehicleMode;
  let durationMin: number | undefined;
  if (b.durationMin !== undefined && b.durationMin !== null) {
    if (!isInt(b.durationMin)) return { ok: false, message: "A duração tem de ser um número inteiro de minutos." };
    durationMin = b.durationMin;
  }
  let zone: ModeZone | null = null;
  if (b.zone !== undefined && b.zone !== null) {
    const z = b.zone as Record<string, unknown>;
    if (typeof z !== "object" || Array.isArray(z)) return { ok: false, message: "Zona inválida." };
    const lat = z.latitude, lon = z.longitude, r = z.radiusM;
    if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90 ||
        typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      return { ok: false, message: "Centro da zona inválido." };
    }
    if (!isInt(r) || r < ZONE_MIN_RADIUS_M || r > ZONE_MAX_RADIUS_M) {
      return { ok: false, message: `O raio da zona tem de estar entre ${ZONE_MIN_RADIUS_M} m e ${ZONE_MAX_RADIUS_M / 1000} km.` };
    }
    zone = { latitude: lat, longitude: lon, radiusM: r };
  }

  if (mode === "WORKSHOP") {
    if (durationMin === undefined) return { ok: false, message: "O modo Oficina precisa de uma duração." };
    if (durationMin < WORKSHOP_MIN_MIN || durationMin > WORKSHOP_MAX_MIN) {
      return { ok: false, message: "A duração do modo Oficina tem de estar entre 10 minutos e 7 dias." };
    }
  } else if (zone) {
    return { ok: false, message: "Só o modo Oficina tem zona." };
  }
  if (mode === "LONG_ABSENCE" && durationMin !== undefined && (durationMin < ABSENCE_MIN_MIN || durationMin > ABSENCE_MAX_MIN)) {
    return { ok: false, message: "A duração da ausência longa tem de estar entre 15 minutos e 90 dias." };
  }
  if (mode === "PROTECTED" && durationMin !== undefined) {
    return { ok: false, message: "O modo Protegido não tem duração." };
  }
  return { ok: true, data: { mode, durationMin, zone } };
}

// ── Leitura ───────────────────────────────────────────────────────────────────

export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

async function theftActive(db: Db, vehicleId: number): Promise<boolean> {
  const last = await db.vehicleEvent.findFirst({
    where: { vehicleId, type: "THEFT_BUTTON", source: "USER" },
    orderBy: { id: "desc" },
    select: { id: true },
  });
  if (!last) return false;
  const cleared = await db.vehicleEvent.findFirst({
    where: { vehicleId, type: "THEFT_CLEARED", id: { gt: last.id } },
    select: { id: true },
  });
  return !cleared;
}

function zoneOf(s: StateRow | null): ModeZone | null {
  if (!s || s.zoneLat === null || s.zoneLon === null || s.zoneRadiusM === null) return null;
  return { latitude: s.zoneLat, longitude: s.zoneLon, radiusM: s.zoneRadiusM };
}

function toView(s: StateRow | null, theft: boolean): ModeView {
  const mode: VehicleMode = s?.mode ?? "PROTECTED";
  const version = s?.version ?? 0;
  const applied = s?.deviceAppliedVersion ?? null;
  return {
    mode,
    label: MODE_LABELS[mode],
    version,
    since: s ? s.since.toISOString() : null,
    expiresAt: s?.expiresAt ? s.expiresAt.toISOString() : null,
    zone: zoneOf(s),
    zoneOutside: s?.zoneOutside ?? false,
    theftActive: theft,
    device: {
      appliedVersion: applied,
      appliedAt: s?.deviceAppliedAt ? s.deviceAppliedAt.toISOString() : null,
      inSync: applied === version || (version === 0 && applied === null),
    },
  };
}

async function lockOwnedVehicle(tx: TxClient, vehicleId: number, userId: number): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: number }>>`
    SELECT id FROM "Vehicle" WHERE id = ${vehicleId} AND "userId" = ${userId} FOR UPDATE`;
  if (rows.length === 0) throw new ModeVehicleNotFoundError();
}

// ── Emails ao dono ────────────────────────────────────────────────────────────

export type ModeEmailKind = "EXPIRED" | "ZONE_EXIT";

export function buildModeEmail(
  kind: ModeEmailKind,
  v: { plate: string; brand: string; model: string; ownerName: string },
  info: { at: Date; mode: VehicleMode; outsideZone?: boolean; distanceM?: number; radiusM?: number },
): { subject: string; html: string } {
  const vehicle = `${v.brand} ${v.model} (${v.plate})`;
  const p = (t: string) => `<p style="margin:0 0 12px;line-height:1.5">${t}</p>`;
  let subject: string, title: string, body: string;
  if (kind === "EXPIRED") {
    subject = `SentriX: o modo ${MODE_LABELS[info.mode]} terminou - ${v.plate}`;
    title = `O modo ${MODE_LABELS[info.mode]} terminou`;
    body =
      p(`Olá, ${escapeHtml(v.ownerName)}.`) +
      p(`O prazo do modo ${escapeHtml(MODE_LABELS[info.mode])} do veículo <strong>${escapeHtml(vehicle)}</strong> acabou às ` +
        `<strong>${escapeHtml(formatDate(info.at))}</strong>. O veículo voltou ao modo Protegido.`) +
      (info.outsideZone
        ? p("<strong>Atenção:</strong> a última posição conhecida estava fora da zona que definiu para a oficina.")
        : "") +
      p("Se o veículo ainda estiver na oficina, pode voltar a ativar o modo Oficina na aplicação.");
  } else {
    subject = `SentriX: o veículo saiu da zona da oficina - ${v.plate}`;
    title = "O veículo saiu da zona da oficina";
    const dist = info.distanceM !== undefined ? ` (a cerca de ${escapeHtml(String(Math.round(info.distanceM)))} m do centro; raio de ${escapeHtml(String(info.radiusM))} m)` : "";
    body =
      p(`Olá, ${escapeHtml(v.ownerName)}.`) +
      p(`O veículo <strong>${escapeHtml(vehicle)}</strong> está em modo Oficina e foi registado fora da zona definida ` +
        `às <strong>${escapeHtml(formatDate(info.at))}</strong>${dist}.`) +
      p("Pode ser um teste de estrada da oficina. Se não for, contacte a oficina e, se o veículo não estiver onde devia, use a opção de roubo na aplicação.");
  }
  const html = `<!DOCTYPE html><html lang="pt"><head><meta charset="UTF-8"></head>` +
    `<body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px;margin:0 auto;padding:16px">` +
    `<h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(title)}</h1>` + body +
    `<p style="margin:16px 0 0;font-size:12px;color:#5b6472">Mensagem automática do SentriX.</p></body></html>`;
  return { subject, html };
}

export interface ModeDeps {
  prisma?: PrismaClient;
  outbox?: Pick<OutboxService, "enqueue">;
  push?: Pick<PushService, "sendToUser">;
  now?: () => Date;
}

async function emailOwner(db: PrismaClient, deps: ModeDeps, vehicleId: number, kind: ModeEmailKind,
  info: Parameters<typeof buildModeEmail>[2]): Promise<"QUEUED" | "NO_VEHICLE" | "FAILED"> {
  let outcome: "QUEUED" | "NO_VEHICLE" | "FAILED";
  let userId: number | undefined;
  try {
    const v = await db.vehicle.findUnique({
      where: { id: vehicleId },
      select: { plate: true, brand: true, model: true, user: { select: { id: true, name: true, email: true } } },
    });
    userId = v?.user?.id;
    if (!v || !v.user?.email) outcome = "NO_VEHICLE";
    else {
      const { subject, html } = buildModeEmail(kind, { plate: v.plate, brand: v.brand, model: v.model, ownerName: v.user.name }, info);
      await deliverOwnerAlert({
        userId: v.user.id, email: v.user.email, subject, html, vehicleId, kind: `MODE_${kind}`, level: "INFO",
      }, { outbox: deps.outbox ?? new OutboxService(), push: deps.push, db });
      outcome = "QUEUED";
    }
  } catch (err) {
    outcome = "FAILED";
    console.error("[SentriX] Aviso de modo não colocado em envio:", err instanceof Error ? err.message : String(err));
  }
  await writeAuditSafely({ action: "VEHICLE_MODE_ALERT", outcome, userId, vehicleId, metadata: { kind } });
  return outcome;
}

// ── Serviço ───────────────────────────────────────────────────────────────────

const STATE_SELECT = {
  vehicleId: true, mode: true, version: true, since: true, expiresAt: true,
  zoneLat: true, zoneLon: true, zoneRadiusM: true, zoneOutside: true,
  deviceAppliedVersion: true, deviceAppliedAt: true, duressActive: true,
} as const;

export class VehicleModeService {
  constructor(private readonly deps: ModeDeps = {}) {}
  private get db(): PrismaClient { return this.deps.prisma ?? defaultPrisma; }
  private now(): Date { return this.deps.now ? this.deps.now() : new Date(); }

  /** Modo atual para o dono (aplica antes um prazo vencido). */
  async get(vehicleId: number, userId: number): Promise<ModeView> {
    const owned = await this.db.vehicle.findFirst({ where: { id: vehicleId, userId }, select: { id: true } });
    if (!owned) throw new ModeVehicleNotFoundError();
    await this.expireIfDue(vehicleId);
    const s = await this.db.vehicleModeState.findUnique({ where: { vehicleId }, select: STATE_SELECT });
    return toView(s, await theftActive(this.db, vehicleId));
  }

  /**
   * Muda o modo. O controlador verifica o PIN antes quando requiresPin(mode).
   * Pedir o mesmo modo PROTECTED em que já está não muda nada (nem a versão).
   */
  async set(vehicleId: number, userId: number, req: ModeRequest): Promise<{ changed: boolean; view: ModeView }> {
    const now = this.now();
    const result = await this.db.$transaction(async (tx) => {
      await lockOwnedVehicle(tx, vehicleId, userId);
      const theft = await theftActive(tx, vehicleId);
      if (req.mode === "WORKSHOP" && theft) throw new ModeTheftActiveError();
      const cur = await tx.vehicleModeState.findUnique({ where: { vehicleId }, select: STATE_SELECT });
      const curMode: VehicleMode = cur?.mode ?? "PROTECTED";
      if (req.mode === "PROTECTED" && curMode === "PROTECTED") return { changed: false, state: cur, theft };

      const expiresAt = req.durationMin !== undefined ? new Date(now.getTime() + req.durationMin * 60_000) : null;
      const zone = req.mode === "WORKSHOP" ? req.zone ?? null : null;
      const data = {
        mode: req.mode,
        version: (cur?.version ?? 0) + 1,
        since: now,
        expiresAt,
        zoneLat: zone?.latitude ?? null,
        zoneLon: zone?.longitude ?? null,
        zoneRadiusM: zone?.radiusM ?? null,
        zoneOutside: false,
      };
      const state = await tx.vehicleModeState.upsert({
        where: { vehicleId },
        create: { vehicleId, ...data },
        update: data,
        select: STATE_SELECT,
      });
      await tx.vehicleEvent.create({
        data: {
          vehicleId, type: "MODE_CHANGED", source: "USER", occurredAt: now,
          metadata: {
            from: curMode, to: req.mode, version: state.version,
            expiresAt: expiresAt ? expiresAt.toISOString() : null,
            zone: zone ? { latitude: zone.latitude, longitude: zone.longitude, radiusM: zone.radiusM } : null,
            changedByUserId: userId,
          },
        },
      });
      await writeAudit({
        action: "VEHICLE_MODE_CHANGED", outcome: "OK", userId, vehicleId,
        metadata: { from: curMode, to: req.mode, version: state.version },
      }, tx);
      return { changed: true, state, theft };
    });
    return { changed: result.changed, view: toView(result.state, result.theft) };
  }

  /**
   * Volta a PROTECTED um modo com prazo vencido (idempotente: a linha é bloqueada e revista).
   * Devolve true se mudou. O email ao dono sai fora da transação.
   */
  async expireIfDue(vehicleId: number): Promise<boolean> {
    const now = this.now();
    const done = await this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ vehicleId: number }>>`
        SELECT "vehicleId" FROM "VehicleModeState"
        WHERE "vehicleId" = ${vehicleId} AND "mode" <> 'PROTECTED' AND "expiresAt" IS NOT NULL AND "expiresAt" <= ${now}
        FOR UPDATE`;
      if (rows.length === 0) return null;
      const cur = await tx.vehicleModeState.findUniqueOrThrow({ where: { vehicleId }, select: STATE_SELECT });
      const state = await tx.vehicleModeState.update({
        where: { vehicleId },
        data: {
          mode: "PROTECTED", version: cur.version + 1, since: now, expiresAt: null,
          zoneLat: null, zoneLon: null, zoneRadiusM: null, zoneOutside: false,
        },
        select: STATE_SELECT,
      });
      await tx.vehicleEvent.create({
        data: {
          vehicleId, type: "MODE_CHANGED", source: "SYSTEM", occurredAt: now,
          metadata: {
            from: cur.mode, to: "PROTECTED", version: state.version, reason: "EXPIRED",
            expiredAt: cur.expiresAt!.toISOString(), outsideZoneAtExpiry: cur.zoneOutside,
          },
        },
      });
      await writeAudit({
        action: "VEHICLE_MODE_CHANGED", outcome: "EXPIRED", vehicleId,
        metadata: { from: cur.mode, to: "PROTECTED", version: state.version },
      }, tx);
      return cur;
    });
    if (!done) return false;
    await emailOwner(this.db, this.deps, vehicleId, "EXPIRED", { at: done.expiresAt!, mode: done.mode, outsideZone: done.zoneOutside });
    return true;
  }

  /** Processo periódico: todos os prazos vencidos. Uma falha num veículo não para os outros. */
  async expireAllDue(): Promise<number> {
    const due = await this.db.vehicleModeState.findMany({
      where: { mode: { not: "PROTECTED" }, expiresAt: { lte: this.now() } },
      select: { vehicleId: true },
      take: 500,
    });
    let n = 0;
    for (const { vehicleId } of due) {
      try { if (await this.expireIfDue(vehicleId)) n++; }
      catch (err) { console.error("[SentriX] Fim de prazo do modo falhou:", vehicleId, err instanceof Error ? err.message : String(err)); }
    }
    return n;
  }

  /**
   * Pedido do dispositivo: devolve o modo a aplicar e regista a versão que diz ter aplicado
   * (só se existir: um valor maior do que a versão atual é ignorado).
   */
  async forDevice(vehicleId: number, appliedVersion: number | undefined): Promise<DeviceModeView> {
    await this.expireIfDue(vehicleId);
    const now = this.now();
    let s = await this.db.vehicleModeState.findUnique({ where: { vehicleId }, select: STATE_SELECT });
    if (appliedVersion !== undefined && s && appliedVersion <= s.version && appliedVersion !== s.deviceAppliedVersion) {
      s = await this.db.vehicleModeState.update({
        where: { vehicleId },
        data: { deviceAppliedVersion: appliedVersion, deviceAppliedAt: now },
        select: STATE_SELECT,
      });
    }
    // PIN de coação: o dispositivo passa a modo roubo (todas as regras com alerta), sem que a aplicação o mostre.
    const theft = (await theftActive(this.db, vehicleId)) || (s?.duressActive ?? false);
    const mode: VehicleMode = s?.mode ?? "PROTECTED";
    return {
      mode,
      version: s?.version ?? 0,
      expiresAt: s?.expiresAt ? s.expiresAt.toISOString() : null,
      theftActive: theft,
      sensitive: mode === "LONG_ABSENCE" || theft,
    };
  }

  /**
   * Zona da oficina, com a posição mais recente recebida do dispositivo.
   * Devolve "EXIT", "ENTRY" ou null. Nunca lança (as posições já foram guardadas).
   */
  async checkZone(vehicleId: number, pos: { latitude: number; longitude: number; measuredAt: Date }): Promise<"EXIT" | "ENTRY" | null> {
    try {
      const s = await this.db.vehicleModeState.findUnique({ where: { vehicleId }, select: STATE_SELECT });
      const zone = zoneOf(s);
      if (!s || s.mode !== "WORKSHOP" || !zone) return null;
      if (pos.measuredAt < s.since) return null;                                 // posição de antes do modo
      if (s.expiresAt && pos.measuredAt > s.expiresAt) return null;
      const d = distanceM(zone.latitude, zone.longitude, pos.latitude, pos.longitude);
      let transition: "EXIT" | "ENTRY" | null = null;
      if (!s.zoneOutside && d > zone.radiusM) transition = "EXIT";
      else if (s.zoneOutside && d <= zoneReentryRadiusM(zone.radiusM)) transition = "ENTRY";
      if (!transition) return null;

      const applied = await this.db.$transaction(async (tx) => {
        // Só uma transição por estado: a condição na escrita impede duplicados com pedidos em paralelo.
        const upd = await tx.vehicleModeState.updateMany({
          where: { vehicleId, version: s.version, zoneOutside: transition === "ENTRY" },
          data: { zoneOutside: transition === "EXIT" },
        });
        if (upd.count === 0) return false;
        await tx.vehicleEvent.create({
          data: {
            vehicleId, type: transition === "EXIT" ? "GEOFENCE_EXIT" : "GEOFENCE_ENTRY", source: "SERVER",
            occurredAt: pos.measuredAt, latitude: pos.latitude, longitude: pos.longitude,
            metadata: { mode: "WORKSHOP", modeVersion: s.version, distanceM: Math.round(d), radiusM: zone.radiusM },
          },
        });
        return true;
      });
      if (!applied) return null;
      if (transition === "EXIT") {
        await emailOwner(this.db, this.deps, vehicleId, "ZONE_EXIT", {
          at: pos.measuredAt, mode: "WORKSHOP", distanceM: d, radiusM: zone.radiusM,
        });
      }
      return transition;
    } catch (err) {
      console.error("[SentriX] Verificação da zona do modo falhou:", err instanceof Error ? err.message : String(err));
      return null;
    }
  }
}

export const vehicleModeService = new VehicleModeService();
