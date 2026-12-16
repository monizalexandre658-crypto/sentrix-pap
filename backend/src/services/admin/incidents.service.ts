import { prisma } from "../../lib/prisma";
import type { Prisma, TrustState } from "../../generated/prisma/client";
import { writeAudit } from "../audit.service";
import { AdminError, PAGE_SIZE } from "./admin.service";

// Ocorrências (F4).
// - Abrem-se sozinhas: cada veículo fora do estado NORMAL tem uma ocorrência ativa (sincronização feita
//   aqui, sem mexer no motor de estado). Se o estado piorar, a ocorrência é agravada.
// - Só fecham por uma pessoa da equipa, com conclusão (e PIN no controlador). O estado do veículo nunca é
//   alterado a partir daqui.

type Severity = "WARNING" | "CRITICAL" | "THEFT";
const SEVERITY_OF: Partial<Record<TrustState, Severity>> = { SUSPEITO: "WARNING", CRITICO: "CRITICAL", ROUBO_PROVAVEL: "THEFT" };
const RANK: Record<Severity, number> = { WARNING: 1, CRITICAL: 2, THEFT: 3 };
const TRUST_TEXT: Record<string, string> = { NORMAL: "Normal", SUSPEITO: "Suspeito", CRITICO: "Crítico", ROUBO_PROVAVEL: "Roubo provável" };
const ACTIVE = ["OPEN", "IN_PROGRESS"] as const;
const TIMELINE_BEFORE_MS = 60 * 60_000;
const MAX_TIMELINE = 300;
const TEXT_MAX = 2000;
// Um só processo de sincronização de cada vez (vários administradores com o painel aberto).
const SYNC_LOCK = 4_204_242;

function pageOf(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
}

function textOf(raw: unknown, field: string, required = true): string {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (required && t.length < 3) throw new AdminError(400, "TEXT_REQUIRED", `${field}: escreva pelo menos 3 caracteres.`);
  if (t.length > TEXT_MAX) throw new AdminError(400, "TEXT_TOO_LONG", `${field}: no máximo ${TEXT_MAX} caracteres.`);
  return t;
}

export const incidentsService = {
  // Garante uma ocorrência ativa por cada veículo fora do normal; agrava as que ficaram mais graves.
  async sync(now = new Date()): Promise<{ opened: number; escalated: number }> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SYNC_LOCK})`;
      const risky = await tx.vehicle.findMany({
        where: { trustState: { not: "NORMAL" } },
        select: { id: true, plate: true, trustState: true, updatedAt: true },
      });
      if (risky.length === 0) return { opened: 0, escalated: 0 };
      const active = await tx.incident.findMany({
        where: { vehicleId: { in: risky.map((v) => v.id) }, status: { in: [...ACTIVE] } },
        select: { id: true, vehicleId: true, severity: true, trustState: true },
      });
      const activeOf = new Map(active.map((i) => [i.vehicleId, i]));
      let opened = 0;
      let escalated = 0;

      for (const v of risky) {
        const severity = SEVERITY_OF[v.trustState];
        if (!severity) continue;
        const current = activeOf.get(v.id);
        if (!current) {
          // A hora é a do evento que levou o veículo a este estado (se existir).
          const source = await tx.vehicleEvent.findFirst({
            where: { vehicleId: v.id, type: "TRUST_STATE_CHANGED", newTrustState: v.trustState },
            orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
            select: { id: true, occurredAt: true },
          });
          // Dois passos (e não uma escrita aninhada): numa transação o Prisma enviaria as duas consultas em paralelo.
          const created = await tx.incident.create({
            data: {
              vehicleId: v.id, severity, trustState: v.trustState,
              openedAt: source?.occurredAt ?? v.updatedAt ?? now, sourceEventId: source?.id ?? null,
            },
          });
          await tx.incidentNote.create({
            data: { incidentId: created.id, kind: "SYSTEM", text: `Ocorrência aberta: ${v.plate} passou a ${TRUST_TEXT[v.trustState]}.` },
          });
          await writeAudit({ action: "INCIDENT_OPENED", outcome: "OK", vehicleId: v.id, metadata: { incidentId: created.id, severity } }, tx);
          opened++;
        } else if (RANK[severity] > RANK[current.severity as Severity]) {
          await tx.incident.update({ where: { id: current.id }, data: { severity, trustState: v.trustState } });
          await tx.incidentNote.create({
            data: { incidentId: current.id, kind: "SYSTEM", text: `Agravada: ${TRUST_TEXT[current.trustState]} → ${TRUST_TEXT[v.trustState]}.` },
          });
          await writeAudit({ action: "INCIDENT_ESCALATED", outcome: "OK", vehicleId: v.id, metadata: { incidentId: current.id, severity } }, tx);
          escalated++;
        }
      }
      return { opened, escalated };
    });
  },

  async list(query: { status?: unknown; page?: unknown; q?: unknown }) {
    await this.sync();
    const page = pageOf(query.page);
    const where: Prisma.IncidentWhereInput = {};
    switch (query.status) {
      case "open": where.status = "OPEN"; break;
      case "in_progress": where.status = "IN_PROGRESS"; break;
      case "resolved": where.status = "RESOLVED"; break;
      case "all": break;
      default: where.status = { in: [...ACTIVE] };
    }
    const q = typeof query.q === "string" ? query.q.trim().slice(0, 60) : "";
    if (q) where.vehicle = { OR: [{ plate: { contains: q, mode: "insensitive" } }, { user: { name: { contains: q, mode: "insensitive" } } }] };

    const [total, rows, counts] = await Promise.all([
      prisma.incident.count({ where }),
      prisma.incident.findMany({
        where,
        orderBy: [{ status: "asc" }, { severity: "desc" }, { openedAt: "desc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true, severity: true, status: true, trustState: true, openedAt: true, resolvedAt: true, updatedAt: true,
          assignee: { select: { id: true, name: true } },
          vehicle: { select: { id: true, plate: true, brand: true, model: true, trustState: true, user: { select: { name: true } }, device: { select: { id: true } } } },
          _count: { select: { notes: true } },
        },
      }),
      prisma.incident.groupBy({ by: ["status"], _count: { _all: true } }),
    ]);
    return {
      page, pageSize: PAGE_SIZE, total,
      counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
      items: rows.map(({ _count, vehicle, ...i }) => ({
        ...i,
        notes: _count.notes,
        vehicle: { id: vehicle.id, plate: vehicle.plate, brand: vehicle.brand, model: vehicle.model, trustState: vehicle.trustState, owner: vehicle.user.name, deviceId: vehicle.device?.id ?? null },
        backToNormal: i.status !== "RESOLVED" && vehicle.trustState === "NORMAL",
      })),
    };
  },

  async detail(id: number) {
    const inc = await prisma.incident.findUnique({
      where: { id },
      include: {
        assignee: { select: { id: true, name: true, email: true } },
        notes: { orderBy: { createdAt: "asc" }, include: { author: { select: { id: true, name: true } } } },
        vehicle: {
          select: {
            id: true, plate: true, brand: true, model: true, color: true, trustState: true, immobilizerState: true,
            user: { select: { id: true, name: true, email: true } },
            device: { select: { id: true, serial: true, lastContactAt: true } },
          },
        },
      },
    });
    if (!inc) throw new AdminError(404, "INCIDENT_NOT_FOUND", "Ocorrência não encontrada.");

    const from = new Date(inc.openedAt.getTime() - TIMELINE_BEFORE_MS);
    const to = inc.resolvedAt ?? undefined;
    const [events, reports, staff, resolver] = await Promise.all([
      prisma.vehicleEvent.findMany({
        where: { vehicleId: inc.vehicleId, occurredAt: { gte: from, ...(to ? { lte: to } : {}) } },
        orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
        take: MAX_TIMELINE,
        select: { id: true, type: true, source: true, occurredAt: true, speed: true, previousTrustState: true, newTrustState: true },
      }),
      // Relatórios assinados do período (prova verificável pelo QR).
      prisma.occurrenceReport.findMany({
        where: { vehicleId: inc.vehicleId, createdAt: { gte: from } },
        orderBy: { createdAt: "asc" },
        select: { id: true, token: true, periodStart: true, periodEnd: true, createdAt: true, revokedAt: true, fromSeq: true, toSeq: true },
      }),
      prisma.user.findMany({ where: { role: "ADMIN", suspendedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
      inc.resolvedById ? prisma.user.findUnique({ where: { id: inc.resolvedById }, select: { id: true, name: true } }) : null,
    ]);

    const { vehicle, ...rest } = inc;
    return {
      incident: { ...rest, resolvedBy: resolver },
      vehicle: {
        id: vehicle.id, plate: vehicle.plate, brand: vehicle.brand, model: vehicle.model, color: vehicle.color,
        trustState: vehicle.trustState, immobilizerState: vehicle.immobilizerState, owner: vehicle.user, device: vehicle.device,
      },
      events,
      reports: reports.map((r) => ({ ...r, verifyPath: `/verificar/${r.token}`, token: undefined })),
      staff,
    };
  },

  async addNote(adminId: number, id: number, input: { kind?: unknown; text?: unknown }) {
    const kind = input.kind === "INTERVENTION" ? "INTERVENTION" : "NOTE";
    const text = textOf(input.text, kind === "INTERVENTION" ? "Intervenção" : "Observação");
    return prisma.$transaction(async (tx) => {
      const inc = await tx.incident.findUnique({ where: { id }, select: { id: true, status: true, vehicleId: true } });
      if (!inc) throw new AdminError(404, "INCIDENT_NOT_FOUND", "Ocorrência não encontrada.");
      if (inc.status === "RESOLVED") throw new AdminError(409, "INCIDENT_RESOLVED", "A ocorrência está resolvida. Reabra-a para acrescentar notas.");
      const note = await tx.incidentNote.create({ data: { incidentId: id, authorId: adminId, kind, text } });
      // Uma intervenção põe a ocorrência em curso.
      if (kind === "INTERVENTION" && inc.status === "OPEN") await tx.incident.update({ where: { id }, data: { status: "IN_PROGRESS" } });
      else await tx.incident.update({ where: { id }, data: { updatedAt: new Date() } });
      await writeAudit({ action: "ADMIN_INCIDENT_NOTE", outcome: "OK", userId: adminId, vehicleId: inc.vehicleId, metadata: { incidentId: id, kind } }, tx);
      return note;
    });
  },

  async assign(adminId: number, id: number, rawAssignee: unknown) {
    const assigneeId = rawAssignee === null || rawAssignee === "" ? null : Number(rawAssignee);
    if (assigneeId !== null && (!Number.isInteger(assigneeId) || assigneeId <= 0)) throw new AdminError(400, "INVALID_ASSIGNEE", "Responsável inválido.");
    return prisma.$transaction(async (tx) => {
      const inc = await tx.incident.findUnique({ where: { id }, select: { id: true, status: true, vehicleId: true, assigneeId: true } });
      if (!inc) throw new AdminError(404, "INCIDENT_NOT_FOUND", "Ocorrência não encontrada.");
      if (inc.status === "RESOLVED") throw new AdminError(409, "INCIDENT_RESOLVED", "A ocorrência está resolvida.");
      let name = "ninguém";
      if (assigneeId !== null) {
        const staff = await tx.user.findUnique({ where: { id: assigneeId }, select: { name: true, role: true, suspendedAt: true } });
        if (!staff || staff.role !== "ADMIN" || staff.suspendedAt) throw new AdminError(400, "INVALID_ASSIGNEE", "O responsável tem de ser um administrador ativo.");
        name = staff.name;
      }
      await tx.incident.update({
        where: { id },
        data: { assigneeId, status: assigneeId !== null && inc.status === "OPEN" ? "IN_PROGRESS" : inc.status },
      });
      await tx.incidentNote.create({ data: { incidentId: id, authorId: adminId, kind: "SYSTEM", text: `Responsável: ${name}.` } });
      await writeAudit({ action: "ADMIN_INCIDENT_ASSIGNED", outcome: "OK", userId: adminId, vehicleId: inc.vehicleId, metadata: { incidentId: id, assigneeId } }, tx);
    });
  },

  async resolve(adminId: number, id: number, rawResolution: unknown) {
    const resolution = textOf(rawResolution, "Conclusão");
    return prisma.$transaction(async (tx) => {
      const inc = await tx.incident.findUnique({ where: { id }, select: { id: true, status: true, vehicleId: true } });
      if (!inc) throw new AdminError(404, "INCIDENT_NOT_FOUND", "Ocorrência não encontrada.");
      if (inc.status === "RESOLVED") throw new AdminError(409, "INCIDENT_RESOLVED", "A ocorrência já está resolvida.");
      const vehicle = await tx.vehicle.findUnique({ where: { id: inc.vehicleId }, select: { trustState: true } });
      const now = new Date();
      await tx.incident.update({ where: { id }, data: { status: "RESOLVED", resolvedAt: now, resolvedById: adminId, resolution } });
      const still = vehicle && vehicle.trustState !== "NORMAL"
        ? ` O veículo continua ${TRUST_TEXT[vehicle.trustState]}: se o estado se mantiver, abre-se uma nova ocorrência.`
        : "";
      await tx.incidentNote.create({ data: { incidentId: id, authorId: adminId, kind: "SYSTEM", text: `Resolvida.${still}` } });
      await writeAudit({ action: "ADMIN_INCIDENT_RESOLVED", outcome: "OK", userId: adminId, vehicleId: inc.vehicleId, metadata: { incidentId: id } }, tx);
    });
  },

  async reopen(adminId: number, id: number) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SYNC_LOCK})`;
      const inc = await tx.incident.findUnique({ where: { id }, select: { id: true, status: true, vehicleId: true } });
      if (!inc) throw new AdminError(404, "INCIDENT_NOT_FOUND", "Ocorrência não encontrada.");
      if (inc.status !== "RESOLVED") throw new AdminError(409, "INCIDENT_ACTIVE", "A ocorrência ainda está ativa.");
      const other = await tx.incident.findFirst({ where: { vehicleId: inc.vehicleId, status: { in: [...ACTIVE] }, id: { not: id } }, select: { id: true } });
      if (other) throw new AdminError(409, "OTHER_ACTIVE", `Este veículo já tem outra ocorrência ativa (#${other.id}).`);
      await tx.incident.update({ where: { id }, data: { status: "IN_PROGRESS", resolvedAt: null, resolvedById: null } });
      await tx.incidentNote.create({ data: { incidentId: id, authorId: adminId, kind: "SYSTEM", text: "Reaberta." } });
      await writeAudit({ action: "ADMIN_INCIDENT_REOPENED", outcome: "OK", userId: adminId, vehicleId: inc.vehicleId, metadata: { incidentId: id } }, tx);
    });
  },
};
