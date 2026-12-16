// Imobilizador real — só o arranque.
//
// O relé corta APENAS o circuito do motor de arranque: com o motor a trabalhar não faz nada, por isso nunca
// desliga um carro em andamento, nem por engano nem por avaria. O servidor só diz ao dispositivo o que o dono
// (ou uma declaração de roubo) pede; é o dispositivo que decide QUANDO liga o bloqueio, e só com o carro parado
// e desligado (regras no firmware, lib/sxsense/src/sxs_immob.h):
//   - ignição desligada há 1 min, sem movimento há 1 min e velocidade GNSS ~0;
//   - e uma porta aberta depois de desligar (o condutor saiu) OU 5 min parado (carros com start-stop:
//     no semáforo ninguém abre a porta, por isso nunca fica bloqueado no meio do trânsito);
//   - nunca em modo Oficina; nunca sem sensor de ignição.
// Desbloquear é sempre seguro: o dispositivo desbloqueia logo que recebe a ordem, ou pela chave do telemóvel
// (prova de dono por Bluetooth), mesmo sem rede. Sem aviso ao condutor.
//
// Quem pede: o dono com o PIN (motivo OWNER) ou a declaração de roubo (motivo THEFT, liga-se na próxima
// paragem). Terminar a declaração de roubo retira o pedido feito por ela. O dispositivo recebe o pedido na
// resposta do pedido de modo (~5 min) e diz que versão aplicou e se o relé está bloqueado.
// Estado mostrado (Vehicle.immobilizerState): o que o dispositivo confirmou, cruzado com o que foi pedido.

import type { PrismaClient } from "../../generated/prisma/client";
import type { ImmobilizerState } from "../../generated/prisma/enums";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { writeAuditSafely } from "../audit.service";

export type ImmobReason = "OWNER" | "THEFT";

export class ImmobilizerRuleError extends Error {
  constructor(public readonly code: "WORKSHOP_MODE" | "NO_DEVICE", message: string) {
    super(message);
  }
}

export interface ImmobilizerView {
  state: ImmobilizerState;
  requested: boolean;
  reason: ImmobReason | null;
  version: number;
  appliedVersion: number | null;
  deviceInSync: boolean;
  message: string;
}

const MESSAGES: Record<ImmobilizerState, string> = {
  UNLOCKED: "Arranque livre.",
  LOCK_PENDING: "Bloqueio pedido: liga-se quando o carro estiver parado e desligado.",
  LOCKED: "Arranque bloqueado: o motor não volta a pegar até desbloquear.",
  UNLOCK_PENDING: "Desbloqueio pedido: aplica-se na próxima ligação do dispositivo.",
  OFFLINE: "Sem confirmação do dispositivo.",
  FAULT: "O dispositivo comunicou uma falha no imobilizador.",
};

type Db = PrismaClient;

/** Estado a mostrar: o que o dispositivo diz (relé bloqueado ou não) cruzado com o pedido em vigor. */
export function deriveState(requested: boolean, deviceLocked: boolean | null): ImmobilizerState {
  if (deviceLocked === null) return requested ? "LOCK_PENDING" : "OFFLINE";
  if (deviceLocked) return requested ? "LOCKED" : "UNLOCK_PENDING";
  return requested ? "LOCK_PENDING" : "UNLOCKED";
}

export class ImmobilizerService {
  constructor(private readonly db: Db = defaultPrisma) {}

  async status(vehicleId: number): Promise<ImmobilizerView> {
    const [v, s] = await Promise.all([
      this.db.vehicle.findUnique({ where: { id: vehicleId }, select: { immobilizerState: true } }),
      this.db.vehicleModeState.findUnique({
        where: { vehicleId },
        select: { immobRequested: true, immobReason: true, immobVersion: true, immobAppliedVersion: true },
      }),
    ]);
    const state = v?.immobilizerState ?? "OFFLINE";
    const version = s?.immobVersion ?? 0;
    const applied = s?.immobAppliedVersion ?? null;
    return {
      state,
      requested: s?.immobRequested ?? false,
      reason: (s?.immobReason as ImmobReason | null) ?? null,
      version,
      appliedVersion: applied,
      deviceInSync: version === 0 || applied === version,
      message: MESSAGES[state],
    };
  }

  /**
   * Pede (lock=true) ou retira (lock=false) o bloqueio do arranque. Idempotente: pedir o que já está pedido não
   * muda nada. Regista o evento IMMOBILIZER_REQUESTED (selado na cadeia como os outros).
   */
  async request(vehicleId: number, lock: boolean, reason: ImmobReason,
    actor: { source: "USER" | "SYSTEM"; userId?: number }): Promise<ImmobilizerView> {
    await this.db.$transaction(async (tx) => {
      const veh = await tx.vehicle.findUnique({
        where: { id: vehicleId },
        select: { id: true, immobilizerState: true, device: { select: { id: true } } },
      });
      if (!veh) throw new Error("Veículo não encontrado.");
      if (lock && !veh.device) throw new ImmobilizerRuleError("NO_DEVICE", "Este veículo ainda não tem um dispositivo associado.");
      const s = await tx.vehicleModeState.findUnique({ where: { vehicleId } });
      if (lock && reason === "OWNER" && s?.mode === "WORKSHOP") {
        throw new ImmobilizerRuleError("WORKSHOP_MODE", "Em modo Oficina o bloqueio do arranque não está disponível.");
      }
      const was = s?.immobRequested ?? false;
      if (was === lock && (!lock || s?.immobReason === reason || s?.immobReason === "OWNER")) return;
      const version = (s?.immobVersion ?? 0) + 1;
      const data = { immobRequested: lock, immobReason: lock ? reason : null, immobVersion: version };
      if (s) await tx.vehicleModeState.update({ where: { vehicleId }, data });
      else await tx.vehicleModeState.create({ data: { vehicleId, ...data } });
      const deviceLocked = veh.immobilizerState === "LOCKED" || veh.immobilizerState === "UNLOCK_PENDING" ? true
        : veh.immobilizerState === "UNLOCKED" || veh.immobilizerState === "LOCK_PENDING" ? false : null;
      await tx.vehicle.update({ where: { id: vehicleId }, data: { immobilizerState: deriveState(lock, deviceLocked) } });
      await tx.vehicleEvent.create({
        data: {
          vehicleId, type: "IMMOBILIZER_REQUESTED", source: actor.source,
          metadata: { lock, reason, version, ...(actor.userId ? { byUserId: actor.userId } : {}) },
        },
      });
    });
    await writeAuditSafely({
      action: lock ? "IMMOBILIZER_LOCK_REQUESTED" : "IMMOBILIZER_UNLOCK_REQUESTED",
      outcome: "OK", userId: actor.userId, vehicleId, metadata: { reason },
    });
    return this.status(vehicleId);
  }

  /** O que vai na resposta do pedido de modo do dispositivo. */
  async forDevice(vehicleId: number): Promise<{ lock: boolean; version: number }> {
    const s = await this.db.vehicleModeState.findUnique({
      where: { vehicleId }, select: { immobRequested: true, immobVersion: true },
    });
    return { lock: s?.immobRequested ?? false, version: s?.immobVersion ?? 0 };
  }

  /** O dispositivo diz que versão aplicou e se o relé está bloqueado. Campos ausentes = firmware sem imobilizador. */
  async deviceReport(vehicleId: number, report: { appliedVersion?: number; locked?: boolean }): Promise<void> {
    if (report.appliedVersion === undefined && report.locked === undefined) return;
    const s = await this.db.vehicleModeState.findUnique({
      where: { vehicleId }, select: { immobRequested: true, immobVersion: true },
    });
    if (report.appliedVersion !== undefined && s && report.appliedVersion <= s.immobVersion) {
      await this.db.vehicleModeState.update({ where: { vehicleId }, data: { immobAppliedVersion: report.appliedVersion } });
    }
    if (report.locked !== undefined) {
      await this.db.vehicle.update({
        where: { id: vehicleId }, data: { immobilizerState: deriveState(s?.immobRequested ?? false, report.locked) },
      });
    }
  }

  /**
   * Eventos do imobilizador enviados pelo dispositivo. Um desbloqueio pela chave do telemóvel (sem rede) retira
   * o pedido no servidor, senão o dispositivo voltaria a bloquear na paragem seguinte.
   */
  async handleDeviceEvent(input: { vehicleId: number; type: string; extra?: Record<string, unknown> | null }): Promise<void> {
    if (input.type !== "IMMOBILIZER_LOCKED" && input.type !== "IMMOBILIZER_UNLOCKED") return;
    try {
      if (input.type === "IMMOBILIZER_UNLOCKED" && input.extra?.source === "PHONE_KEY") {
        await this.request(input.vehicleId, false, "OWNER", { source: "SYSTEM" });
      }
      await this.deviceReport(input.vehicleId, { locked: input.type === "IMMOBILIZER_LOCKED" });
    } catch (err) {
      console.error("[SentriX] Evento do imobilizador não processado:", err instanceof Error ? err.message : String(err));
    }
  }

  /** Declaração de roubo: o bloqueio fica pedido e liga-se na próxima paragem. Nunca falha a declaração. */
  async onTheftDeclared(vehicleId: number): Promise<void> {
    try {
      const v = await this.db.vehicle.findUnique({ where: { id: vehicleId }, select: { device: { select: { id: true } } } });
      if (!v?.device) return;
      await this.request(vehicleId, true, "THEFT", { source: "SYSTEM" });
    } catch (err) {
      console.error("[SentriX] Bloqueio por roubo não pedido:", err instanceof Error ? err.message : String(err));
    }
  }

  /** Fim da declaração (o dono usou o PIN): retira o pedido feito pelo roubo; um pedido do dono mantém-se. */
  async onTheftCleared(vehicleId: number): Promise<void> {
    try {
      const s = await this.db.vehicleModeState.findUnique({ where: { vehicleId }, select: { immobRequested: true, immobReason: true } });
      if (s?.immobRequested && s.immobReason === "THEFT") await this.request(vehicleId, false, "THEFT", { source: "SYSTEM" });
    } catch (err) {
      console.error("[SentriX] Pedido de bloqueio por roubo não retirado:", err instanceof Error ? err.message : String(err));
    }
  }
}

export const immobilizerService = new ImmobilizerService();
