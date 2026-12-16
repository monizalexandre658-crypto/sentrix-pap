// Caixa negra verificável — selagem dos eventos e relatórios de ocorrência.
//
// Selagem: os eventos ainda sem selo (de qualquer origem: dispositivo, servidor, dono) entram na cadeia do seu
// veículo pela ordem do id. Corre no processo periódico e antes de cada relatório. Um bloqueio por veículo
// (pg_advisory_xact_lock) impede duas selagens ao mesmo tempo; os eventos com menos de 5 s esperam pela volta
// seguinte, para não ficarem para trás de uma transação ainda aberta.
//
// Relatório: o dono escolhe um período; o relatório cobre o troço contínuo da cadeia entre o primeiro e o último
// selo de eventos desse período (pode incluir eventos fora do período que foram selados pelo meio, por exemplo
// eventos atrasados da caixa negra: ficam marcados). É assinado pelo servidor e tem um token público.
//
// O que isto garante (e o que não): qualquer alteração ou remoção de um evento DEPOIS de selado é detetada por
// quem tiver o QR (o headHash fica no papel, fora do servidor). Não prova que o dispositivo enviou o evento
// (isso pede assinatura no próprio dispositivo, com chip seguro: evolução comercial).

import { randomBytes } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { chainHash, genesisHash, reportMessage, type ChainEvent } from "../../lib/event-chain";
import { reportPublicKey, signReport } from "../../lib/report-signing";

export const SEAL_GRACE_MS = 5_000;
export const REPORT_MAX_DAYS = 31;
const SEAL_LOCK_CLASS = 515_151;

export class ReportValidationError extends Error {
  constructor(message: string) { super(message); this.name = "ReportValidationError"; }
}
export class ReportNotFoundError extends Error {
  constructor() { super("Relatório não encontrado."); this.name = "ReportNotFoundError"; }
}

type EventRow = {
  id: number; vehicleId: number; type: string; source: string; occurredAt: Date;
  latitude: number | null; longitude: number | null; speed: number | null;
  previousTrustState: string | null; newTrustState: string | null; metadata: unknown;
};

export function toChainEvent(e: EventRow): ChainEvent {
  return {
    eventId: e.id, type: e.type, source: e.source, occurredAt: e.occurredAt.toISOString(),
    latitude: e.latitude, longitude: e.longitude, speed: e.speed,
    previousTrustState: e.previousTrustState, newTrustState: e.newTrustState, metadata: e.metadata ?? null,
  };
}

const EVENT_SELECT = {
  id: true, vehicleId: true, type: true, source: true, occurredAt: true, latitude: true, longitude: true, speed: true,
  previousTrustState: true, newTrustState: true, metadata: true,
} as const;

export interface LedgerDeps { prisma?: PrismaClient; now?: () => Date }

export class EventLedgerService {
  constructor(private readonly deps: LedgerDeps = {}) {}
  private get db(): PrismaClient { return this.deps.prisma ?? defaultPrisma; }
  private now(): Date { return this.deps.now ? this.deps.now() : new Date(); }

  /** Sela os eventos pendentes de um veículo (ou de todos). Devolve quantos selou. */
  async sealPending(opts: { vehicleId?: number; graceMs?: number; throwOnError?: boolean } = {}): Promise<number> {
    const cutoff = new Date(this.now().getTime() - (opts.graceMs ?? SEAL_GRACE_MS));
    const vehicles = opts.vehicleId !== undefined ? [opts.vehicleId] : (await this.db.$queryRaw<Array<{ vehicleId: number }>>`
      SELECT DISTINCT e."vehicleId" FROM "VehicleEvent" e
      LEFT JOIN "EventSeal" s ON s."eventId" = e.id
      WHERE s.id IS NULL AND e."createdAt" <= ${cutoff}
      LIMIT 500`).map((r) => r.vehicleId);
    let total = 0;
    for (const vehicleId of vehicles) {
      try { total += await this.sealVehicle(vehicleId, cutoff); }
      catch (err) {
        // No processo periódico regista e segue para os outros veículos; num relatório tem de falhar à vista.
        if (opts.throwOnError) throw err;
        console.error("[SentriX] Selagem falhou:", vehicleId, err instanceof Error ? err.message : String(err));
      }
    }
    return total;
  }

  private async sealVehicle(vehicleId: number, cutoff: Date): Promise<number> {
    return this.db.$transaction(async (tx) => {
      // $executeRaw: pg_advisory_xact_lock devolve void, que o $queryRaw não consegue ler.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SEAL_LOCK_CLASS}::int, ${vehicleId}::int)`;
      const ids = (await tx.$queryRaw<Array<{ id: number }>>`
        SELECT e.id FROM "VehicleEvent" e
        LEFT JOIN "EventSeal" s ON s."eventId" = e.id
        WHERE e."vehicleId" = ${vehicleId} AND s.id IS NULL AND e."createdAt" <= ${cutoff}
        ORDER BY e.id ASC LIMIT 2000`).map((r) => r.id);
      if (ids.length === 0) return 0;
      const events = await tx.vehicleEvent.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" }, select: EVENT_SELECT });
      const last = await tx.eventSeal.findFirst({ where: { vehicleId }, orderBy: { seq: "desc" }, select: { seq: true, hash: true } });
      let seq = last?.seq ?? 0;
      let prev = last?.hash ?? genesisHash(vehicleId);
      const rows = events.map((e) => {
        seq += 1;
        const hash = chainHash(prev, vehicleId, seq, toChainEvent(e as EventRow));
        const row = { vehicleId, seq, eventId: e.id, prevHash: prev, hash };
        prev = hash;
        return row;
      });
      await tx.eventSeal.createMany({ data: rows });
      return rows.length;
    });
  }

  // ── Relatórios ───────────────────────────────────────────────────────────────

  async createReport(vehicleId: number, userId: number, period: { from: Date; to: Date }) {
    const v = await this.db.vehicle.findFirst({ where: { id: vehicleId, userId }, select: { id: true, plate: true } });
    if (!v) throw new ReportNotFoundError();
    const now = this.now();
    const { from, to } = period;
    if (!(from < to)) throw new ReportValidationError("O início do período tem de ser antes do fim.");
    if (to.getTime() - from.getTime() > REPORT_MAX_DAYS * 86_400_000) throw new ReportValidationError(`O período pode ter no máximo ${REPORT_MAX_DAYS} dias.`);
    if (to.getTime() > now.getTime() + 5 * 60_000) throw new ReportValidationError("O fim do período não pode ser no futuro.");

    await this.sealPending({ vehicleId, graceMs: 0, throwOnError: true });
    const range = await this.db.$queryRaw<Array<{ min: number | null; max: number | null }>>`
      SELECT min(s.seq) AS min, max(s.seq) AS max FROM "EventSeal" s
      JOIN "VehicleEvent" e ON e.id = s."eventId"
      WHERE s."vehicleId" = ${vehicleId} AND e."occurredAt" >= ${from} AND e."occurredAt" <= ${to}`;
    const fromSeq = range[0]?.min ?? null, toSeq = range[0]?.max ?? null;
    if (fromSeq === null || toSeq === null) throw new ReportValidationError("Não há eventos neste período.");
    const first = await this.db.eventSeal.findUniqueOrThrow({ where: { vehicleId_seq: { vehicleId, seq: fromSeq } }, select: { prevHash: true } });
    const head = await this.db.eventSeal.findUniqueOrThrow({ where: { vehicleId_seq: { vehicleId, seq: toSeq } }, select: { hash: true } });
    const token = randomBytes(16).toString("base64url");
    const createdAt = new Date(Math.floor(now.getTime()));
    const { keyId } = reportPublicKey();
    const signature = signReport(reportMessage({
      token, vehicleId, plate: v.plate, fromSeq, toSeq, prevHash: first.prevHash, headHash: head.hash, createdAt: createdAt.toISOString(),
    }));
    const r = await this.db.occurrenceReport.create({
      data: {
        token, vehicleId, userId, periodStart: from, periodEnd: to, fromSeq, toSeq,
        prevHash: first.prevHash, headHash: head.hash, signature, signerKeyId: keyId, createdAt,
      },
    });
    return this.ownerView(r);
  }

  private ownerView(r: { id: number; token: string; periodStart: Date; periodEnd: Date; fromSeq: number; toSeq: number; headHash: string; createdAt: Date; revokedAt: Date | null }) {
    return {
      id: r.id, token: r.token, periodStart: r.periodStart.toISOString(), periodEnd: r.periodEnd.toISOString(),
      events: r.toSeq - r.fromSeq + 1, headHash: r.headHash, createdAt: r.createdAt.toISOString(),
      revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
    };
  }

  async listReports(vehicleId: number, userId: number) {
    const v = await this.db.vehicle.findFirst({ where: { id: vehicleId, userId }, select: { id: true } });
    if (!v) throw new ReportNotFoundError();
    const rows = await this.db.occurrenceReport.findMany({ where: { vehicleId }, orderBy: { id: "desc" }, take: 50 });
    return rows.map((r) => this.ownerView(r));
  }

  async revokeReport(vehicleId: number, userId: number, reportId: number) {
    const { count } = await this.db.occurrenceReport.updateMany({
      where: { id: reportId, vehicleId, userId, revokedAt: null }, data: { revokedAt: this.now() },
    });
    if (count === 0) {
      const exists = await this.db.occurrenceReport.findFirst({ where: { id: reportId, vehicleId, userId }, select: { id: true } });
      if (!exists) throw new ReportNotFoundError();
    }
  }

  /** Dados públicos de um relatório (quem tem o link ou o QR). null = não existe; "REVOKED" = retirado pelo dono. */
  async publicReport(token: string) {
    if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
    const r = await this.db.occurrenceReport.findUnique({
      where: { token },
      include: { vehicle: { select: { plate: true, brand: true, model: true } } },
    });
    if (!r) return null;
    if (r.revokedAt) return "REVOKED" as const;
    const seals = await this.db.eventSeal.findMany({
      where: { vehicleId: r.vehicleId, seq: { gte: r.fromSeq, lte: r.toSeq } }, orderBy: { seq: "asc" },
    });
    const events = await this.db.vehicleEvent.findMany({ where: { id: { in: seals.map((s) => s.eventId) } }, select: EVENT_SELECT });
    const byId = new Map(events.map((e) => [e.id, e]));
    const key = reportPublicKey();
    return {
      report: {
        token: r.token, vehicleId: r.vehicleId, plate: r.vehicle.plate, brand: r.vehicle.brand, model: r.vehicle.model,
        periodStart: r.periodStart.toISOString(), periodEnd: r.periodEnd.toISOString(),
        fromSeq: r.fromSeq, toSeq: r.toSeq, prevHash: r.prevHash, headHash: r.headHash,
        createdAt: r.createdAt.toISOString(), signature: r.signature, signerKeyId: r.signerKeyId,
        publicKey: key.keyId === r.signerKeyId ? key.publicKey : null,
      },
      events: seals.map((s) => {
        const e = byId.get(s.eventId);
        if (!e) return { seq: s.seq, eventId: s.eventId, sealHash: s.hash, missing: true };
        return { seq: s.seq, sealHash: s.hash, ...toChainEvent(e as EventRow) };
      }),
    };
  }
}

export const eventLedgerService = new EventLedgerService();
