// Silêncio suspeito: o dispositivo calou-se quando devia estar acordado e a falar.
//
// Com o carro estacionado e calmo, o dispositivo dorme e só fala de hora a hora (relatório de saúde), por isso
// o aviso normal de silêncio espera 2 × intervalo + 5 min. Mas o firmware (lib/sxsense, sxs_power) NÃO dorme
// com a ignição ligada, com roubo declarado, durante um episódio de bloqueio de sinal nem com a caixa aberta:
// nesses estados sincroniza a cada 30 s e envia posições a cada 60 s. Se ficar calado mais de
// SUSPICIOUS_SILENCE_MS num desses estados, o normal é ter perdido a rede de forma anormal (bloqueador,
// dispositivo arrancado) — o dono deve saber logo, não 2 horas depois.
//
// A decisão usa só eventos já guardados até ao último contacto (sem tabelas novas). Em modo Oficina a ignição
// é normal e não conta, exceto com roubo declarado ou PIN de coação.
// Pode haver avisos sem roubo: um túnel ou uma zona sem rede com o carro em andamento. O aviso diz isso.

import type { PrismaClient } from "../../generated/prisma/client";
import type { VehicleEventType } from "../../generated/prisma/enums";

/** Estados em que o dispositivo não dorme (ver firmware lib/sxsense/src/sxs_power.h). */
export type SuspiciousReason = "THEFT" | "DURESS" | "JAMMING" | "TAMPER" | "IGNITION";

export interface SuspiciousSilence {
  suspicious: boolean;
  reason: SuspiciousReason | null;
}

/** Eventos de ignição, bloqueio ou caixa mais antigos do que isto (antes do último contacto) já não contam. */
export const SUSPICIOUS_LOOKBACK_MS = 24 * 60 * 60 * 1000;
/** A caixa aberta não tem evento de fecho: só conta se tiver sido aberta pouco antes do último contacto. */
export const TAMPER_RECENT_MS = 30 * 60 * 1000;

type Db = Pick<PrismaClient, "vehicleEvent" | "vehicleModeState">;

async function lastOf(db: Db, vehicleId: number, types: VehicleEventType[], since: Date, until: Date) {
  return db.vehicleEvent.findFirst({
    where: { vehicleId, type: { in: types }, occurredAt: { gte: since, lte: until } },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    select: { id: true, type: true, occurredAt: true },
  });
}

async function theftDeclared(db: Db, vehicleId: number): Promise<boolean> {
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

/**
 * O dispositivo devia estar acordado no momento do último contacto? Se sim, um silêncio curto já é suspeito.
 * A ordem dá a razão mais forte primeiro.
 */
export async function assessSuspiciousSilence(db: Db, vehicleId: number, lastContactAt: Date): Promise<SuspiciousSilence> {
  const no: SuspiciousSilence = { suspicious: false, reason: null };
  // Um pouco de folga: o evento pode trazer a hora do dispositivo, ligeiramente depois do último contacto.
  const until = new Date(lastContactAt.getTime() + 60_000);
  const since = new Date(lastContactAt.getTime() - SUSPICIOUS_LOOKBACK_MS);

  if (await theftDeclared(db, vehicleId)) return { suspicious: true, reason: "THEFT" };

  const mode = await db.vehicleModeState.findUnique({
    where: { vehicleId },
    select: { mode: true, duressActive: true },
  });
  if (mode?.duressActive) return { suspicious: true, reason: "DURESS" };

  const jam = await lastOf(db, vehicleId, ["JAMMING_SUSPECTED", "JAMMING_CLEARED"], since, until);
  if (jam?.type === "JAMMING_SUSPECTED") return { suspicious: true, reason: "JAMMING" };

  const tamper = await lastOf(db, vehicleId, ["TAMPER_DETECTED"],
    new Date(lastContactAt.getTime() - TAMPER_RECENT_MS), until);
  if (tamper) return { suspicious: true, reason: "TAMPER" };

  if (mode?.mode === "WORKSHOP") return no;
  const ign = await lastOf(db, vehicleId, ["IGNITION_ON", "IGNITION_OFF"], since, until);
  if (ign?.type === "IGNITION_ON") return { suspicious: true, reason: "IGNITION" };

  return no;
}
