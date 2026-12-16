// Visitas de assistência (fase B): o dono pede, com dia e hora, a visita de um técnico por uma anomalia física no
// dispositivo. As vagas são as mesmas das instalações (os técnicos são os mesmos). A administração confirma com um
// técnico livre ou recusa; o técnico (ou a administração) dá a visita como feita. Não há encomenda nem preço.
import { prisma } from "../../lib/prisma";
import type { Prisma, ServiceVisitStatus } from "../../generated/prisma/client";
import { writeAudit } from "../audit.service";
import { OutboxService } from "../outbox.service";
import { publicAppOrigin } from "../report/theft-share.service";
import { AdminError } from "../admin/admin.service";
import { describeWindow } from "../admin/installation-tasks.service";
import { slotAvailability } from "../bookings/bookings.service";
import { ANOMALY_RULES, isAnomalyCode } from "./device-anomaly";

const ACTIVE: ServiceVisitStatus[] = ["REQUESTED", "CONFIRMED"];
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const first = (name: string) => name.split(" ")[0] || name;

function text(raw: unknown, field: string, min: number, max: number, required = true): string | null {
  const t = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!t) {
    if (required) throw new AdminError(400, "FIELD_REQUIRED", `${field} é obrigatório.`);
    return null;
  }
  if (t.length < min || t.length > max) throw new AdminError(400, "FIELD_INVALID", `${field}: entre ${min} e ${max} caracteres.`);
  return t;
}

const titles = (codes: string[]) => codes.filter(isAnomalyCode).map((c) => ANOMALY_RULES[c].title);

function mail(title: string, name: string, body: string) {
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">${esc(title)}</h2>
  <p>Olá ${esc(first(name))}.</p>
  ${body}
  <p style="font-size:13px;color:#6b7280">Acompanhe na app: <a href="${esc(publicAppOrigin())}">${esc(publicAppOrigin())}</a></p>
</div>`;
}

export function buildVisitRequestedEmail(v: { name: string; number: string; slotStart: Date; slotEnd: Date; plate: string; problems: string[] }) {
  return {
    subject: `Pedido de visita do técnico recebido (${v.number})`,
    html: mail("Recebemos o seu pedido de visita", v.name,
      `<p>O pedido <strong>${esc(v.number)}</strong> para o veículo <strong>${esc(v.plate)}</strong> ficou registado para <strong>${esc(describeWindow(v.slotStart, v.slotEnd))}</strong>.</p>
  <p>Motivo: ${esc(v.problems.join("; ") || "anomalia no dispositivo")}.</p>
  <p>A equipa SentriX vai confirmar a visita e o técnico. Quando estiver confirmada recebe outro email.</p>`),
  };
}

export function buildVisitConfirmedEmail(v: { name: string; number: string; slotStart: Date; slotEnd: Date; plate: string; technician: string }) {
  return {
    subject: `Visita do técnico confirmada: ${describeWindow(v.slotStart, v.slotEnd)}`,
    html: mail("Visita do técnico confirmada", v.name,
      `<p>A visita <strong>${esc(v.number)}</strong> ao veículo <strong>${esc(v.plate)}</strong> está confirmada para <strong>${esc(describeWindow(v.slotStart, v.slotEnd))}</strong>.</p>
  <p>Técnico: <strong>${esc(first(v.technician))}</strong>. Se precisar de mudar, contacte a SentriX.</p>`),
  };
}

export function buildVisitDeclinedEmail(v: { name: string; number: string; reason: string }) {
  return {
    subject: `Pedido de visita ${v.number} não confirmado`,
    html: mail("Não foi possível confirmar a visita", v.name,
      `<p>O pedido <strong>${esc(v.number)}</strong> não foi confirmado. Motivo: ${esc(v.reason)}</p>
  <p>Pode pedir outro dia na app, enquanto a anomalia estiver aberta.</p>`),
  };
}

/** Email ao técnico: sem morada exata nem contactos do cliente (ficam no painel), como nas instalações. */
export function buildVisitTaskEmail(v: { technician: string; number: string; slotStart: Date; slotEnd: Date; locality: string; vehicle: string; problems: string[] }) {
  return {
    subject: `Nova visita de assistência ${v.number} — ${v.locality}`,
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Nova visita de assistência</h2>
  <p>Olá ${esc(first(v.technician))}. A administração SentriX atribuiu-lhe a visita <strong>${esc(v.number)}</strong>.</p>
  <table style="border-collapse:collapse;font-size:14px">
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Quando</td><td><strong>${esc(describeWindow(v.slotStart, v.slotEnd))}</strong></td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Onde</td><td>${esc(v.locality)}</td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Veículo</td><td>${esc(v.vehicle)}</td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Problema</td><td>${esc(v.problems.join("; "))}</td></tr>
  </table>
  <p><a href="${esc(publicAppOrigin())}/instalador">Abrir o painel do instalador</a></p>
  <p style="font-size:13px;color:#6b7280">A morada exata e o telefone do cliente estão no painel (com sessão iniciada). Por privacidade, não seguem por email.</p>
</div>`,
  };
}

const CUSTOMER_FIELDS = {
  id: true, number: true, status: true, slotStart: true, slotEnd: true, address: true, postalCode: true, locality: true,
  phone: true, notes: true, anomalyCodes: true, declineReason: true, createdAt: true, decidedAt: true, completedAt: true,
  installer: { select: { name: true } },
} satisfies Prisma.ServiceVisitSelect;

function customerView(v: Prisma.ServiceVisitGetPayload<{ select: typeof CUSTOMER_FIELDS }>) {
  return {
    id: v.id, number: v.number, status: v.status, slotStart: v.slotStart.toISOString(), slotEnd: v.slotEnd.toISOString(),
    address: v.address, postalCode: v.postalCode, locality: v.locality, phone: v.phone, notes: v.notes,
    problems: titles(v.anomalyCodes), declineReason: v.declineReason, createdAt: v.createdAt.toISOString(),
    // Só o primeiro nome do técnico, e só depois de confirmada.
    technicianFirstName: v.status === "CONFIRMED" || v.status === "DONE" ? (v.installer ? first(v.installer.name) : null) : null,
  };
}

function numberFor(id: number, at: Date) {
  return `ASS-${at.getUTCFullYear()}-${String(id).padStart(6, "0")}`;
}

async function ownVehicle(userId: number, vehicleId: number) {
  const v = await prisma.vehicle.findFirst({ where: { id: vehicleId, userId }, select: { id: true, plate: true, brand: true, model: true, device: { select: { id: true } } } });
  if (!v) throw new AdminError(404, "VEHICLE_NOT_FOUND", "Veículo não encontrado.");
  return v;
}

export function createServiceVisits(deps: { outbox?: Pick<OutboxService, "enqueue">; now?: () => Date } = {}) {
  const outbox = deps.outbox ?? new OutboxService();
  const now = deps.now ?? (() => new Date());

  return {
    /** Visita em curso (por confirmar ou confirmada) deste veículo, para o aviso na app. */
    async activeFor(vehicleId: number) {
      const v = await prisma.serviceVisit.findFirst({ where: { vehicleId, status: { in: ACTIVE } }, orderBy: { id: "desc" }, select: CUSTOMER_FIELDS });
      return v ? customerView(v) : null;
    },

    /** Cliente: dias com vaga e os dados para preencher o formulário (morada da instalação e telefone). */
    async options(userId: number, vehicleId: number) {
      await ownVehicle(userId, vehicleId);
      const all = await slotAvailability(now());
      const days = new Map<string, Array<{ start: Date; end: Date }>>();
      for (const s of all) {
        if (s.free <= 0) continue;
        const list = days.get(s.day) ?? [];
        list.push({ start: s.start, end: s.end });
        days.set(s.day, list);
      }
      const [inst, user] = await Promise.all([
        prisma.installation.findFirst({
          where: { vehicleId, status: "COMPLETED" }, orderBy: { id: "desc" },
          select: { address: true, postalCode: true, locality: true, customerPhone: true },
        }),
        prisma.user.findUnique({ where: { id: userId }, select: { phone: true } }),
      ]);
      return {
        days: [...days.entries()].map(([date, slots]) => ({ date, slots })),
        defaults: {
          address: inst?.address ?? "", postalCode: inst?.postalCode ?? "", locality: inst?.locality ?? "",
          phone: inst?.customerPhone ?? user?.phone ?? "",
        },
      };
    },

    /** Cliente: pede a visita. Só com uma anomalia aberta e sem outra visita em curso para o veículo. */
    async request(userId: number, vehicleId: number, input: Record<string, unknown>, openCodes: string[]) {
      const vehicle = await ownVehicle(userId, vehicleId);
      if (openCodes.length === 0) throw new AdminError(409, "NO_ANOMALY", "Já não há nenhuma anomalia aberta neste veículo.");
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, role: true } });
      if (!user || user.role !== "USER") throw new AdminError(403, "CUSTOMERS_ONLY", "Só as contas de cliente pedem visitas.");

      const startRaw = typeof input.slotStart === "string" ? new Date(input.slotStart) : null;
      if (!startRaw || Number.isNaN(startRaw.getTime())) throw new AdminError(400, "FIELD_REQUIRED", "Escolha o dia e a hora.");
      const address = text(input.address, "Morada", 5, 160)!;
      const postalCode = text(input.postalCode, "Código postal", 8, 8)!;
      if (!/^\d{4}-\d{3}$/.test(postalCode)) throw new AdminError(400, "FIELD_INVALID", "Código postal: 0000-000.");
      const locality = text(input.locality, "Localidade", 2, 60)!;
      const phone = text(input.phone, "Telefone", 9, 20)!;
      if (!/^\+?[0-9 ]{9,20}$/.test(phone)) throw new AdminError(400, "FIELD_INVALID", "Telefone inválido.");
      const notes = text(input.notes, "Notas", 0, 500, false);

      if (await prisma.serviceVisit.count({ where: { vehicleId, status: { in: ACTIVE } } })) {
        throw new AdminError(409, "VISIT_ACTIVE", "Já há uma visita pedida para este veículo. Cancele-a primeiro para escolher outro dia.");
      }
      const slot = (await slotAvailability(now())).find((s) => s.start.getTime() === startRaw.getTime());
      if (!slot) throw new AdminError(400, "SLOT_INVALID", "Esse dia e hora não estão disponíveis.");
      if (slot.free <= 0) throw new AdminError(409, "SLOT_FULL", "Esse horário acabou de ficar sem vaga. Escolha outro.");

      return prisma.$transaction(async (tx) => {
        const created = await tx.serviceVisit.create({
          data: {
            number: `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            userId, vehicleId, deviceId: vehicle.device?.id ?? null, anomalyCodes: openCodes,
            slotStart: slot.start, slotEnd: slot.end, address, postalCode, locality, phone, notes,
          },
        });
        const number = numberFor(created.id, created.createdAt);
        await tx.serviceVisit.update({ where: { id: created.id }, data: { number } });
        await writeAudit({ action: "DEVICE_VISIT_REQUESTED", outcome: "OK", userId, vehicleId, deviceId: vehicle.device?.id, metadata: { visitId: created.id, number, codes: openCodes } }, tx);
        const m = buildVisitRequestedEmail({ name: user.name, number, slotStart: slot.start, slotEnd: slot.end, plate: vehicle.plate, problems: titles(openCodes) });
        await outbox.enqueue(user.id, null, user.email, m.subject, m.html);
        return { id: created.id, number };
      });
    },

    /** Cliente: cancela enquanto não foi confirmada (depois, contacta a SentriX). */
    async cancel(userId: number, id: number) {
      const v = await prisma.serviceVisit.findUnique({ where: { id }, select: { userId: true, status: true, number: true, vehicleId: true } });
      if (!v || v.userId !== userId) throw new AdminError(404, "VISIT_NOT_FOUND", "Pedido não encontrado.");
      const done = await prisma.serviceVisit.updateMany({ where: { id, status: "REQUESTED" }, data: { status: "CANCELLED", cancelledAt: now() } });
      if (done.count !== 1) throw new AdminError(409, "VISIT_CLOSED", "Esta visita já foi confirmada: para mudar, contacte a SentriX.");
      await writeAudit({ action: "DEVICE_VISIT_CANCELLED", outcome: "OK", userId, vehicleId: v.vehicleId, metadata: { visitId: id, number: v.number } });
    },

    // ── Administração ──
    async adminList(query: { status?: unknown }) {
      const all: ServiceVisitStatus[] = ["REQUESTED", "CONFIRMED", "DECLINED", "CANCELLED", "DONE"];
      const status = typeof query.status === "string" && (all as string[]).includes(query.status) ? (query.status as ServiceVisitStatus) : "REQUESTED";
      const [rows, pending, installers] = await Promise.all([
        prisma.serviceVisit.findMany({
          where: { status }, orderBy: status === "REQUESTED" || status === "CONFIRMED" ? { slotStart: "asc" } : { updatedAt: "desc" }, take: 100,
          include: {
            user: { select: { name: true, email: true } }, installer: { select: { id: true, name: true } },
            vehicle: { select: { id: true, plate: true, brand: true, model: true, device: { select: { id: true, serial: true } } } },
          },
        }),
        prisma.serviceVisit.count({ where: { status: "REQUESTED" } }),
        prisma.user.findMany({ where: { role: "INSTALLER", suspendedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      ]);
      // Para confirmar: que técnicos estão livres em cada intervalo pedido.
      const busy = status === "REQUESTED" ? await busyInstallers(rows.map((r) => ({ start: r.slotStart, end: r.slotEnd }))) : [];
      return {
        pending,
        items: rows.map((r, i) => ({
          id: r.id, number: r.number, status: r.status, slotStart: r.slotStart, slotEnd: r.slotEnd,
          customerName: r.user.name, customerEmail: r.user.email, phone: r.phone,
          address: r.address, postalCode: r.postalCode, locality: r.locality, notes: r.notes,
          vehicle: { id: r.vehicle.id, plate: r.vehicle.plate, brand: r.vehicle.brand, model: r.vehicle.model },
          device: r.vehicle.device, problems: titles(r.anomalyCodes),
          installer: r.installer, declineReason: r.declineReason, resultNotes: r.resultNotes,
          createdAt: r.createdAt, decidedAt: r.decidedAt, completedAt: r.completedAt,
          installers: status === "REQUESTED" ? installers.map((t) => ({ ...t, free: !busy[i].has(t.id) })) : undefined,
        })),
      };
    },

    async confirm(adminId: number, id: number, installerIdRaw: unknown) {
      const installerId = Number(installerIdRaw);
      if (!Number.isInteger(installerId) || installerId <= 0) throw new AdminError(400, "FIELD_REQUIRED", "Escolha o técnico.");
      const tech = await prisma.user.findFirst({ where: { id: installerId, role: "INSTALLER", suspendedAt: null }, select: { id: true, name: true, email: true } });
      if (!tech) throw new AdminError(400, "INSTALLER_INVALID", "Técnico inválido ou suspenso.");
      return prisma.$transaction(async (tx) => {
        const v = await tx.serviceVisit.findUnique({
          where: { id },
          include: { user: { select: { id: true, name: true, email: true } }, vehicle: { select: { plate: true, brand: true, model: true } } },
        });
        if (!v) throw new AdminError(404, "VISIT_NOT_FOUND", "Pedido não encontrado.");
        if (v.status !== "REQUESTED") throw new AdminError(409, "VISIT_CLOSED", "Este pedido já foi tratado.");
        if ((await busyInstallers([{ start: v.slotStart, end: v.slotEnd }], tx))[0].has(tech.id)) {
          throw new AdminError(409, "INSTALLER_BUSY", "Esse técnico já tem trabalho nesse intervalo. Escolha outro.");
        }
        const done = await tx.serviceVisit.updateMany({ where: { id, status: "REQUESTED" }, data: { status: "CONFIRMED", installerId: tech.id, decidedById: adminId, decidedAt: now() } });
        if (done.count !== 1) throw new AdminError(409, "VISIT_CLOSED", "O pedido mudou entretanto.");
        await writeAudit({ action: "DEVICE_VISIT_CONFIRMED", outcome: "OK", userId: adminId, vehicleId: v.vehicleId, metadata: { visitId: id, number: v.number, installerId: tech.id } }, tx);
        const c = buildVisitConfirmedEmail({ name: v.user.name, number: v.number, slotStart: v.slotStart, slotEnd: v.slotEnd, plate: v.vehicle.plate, technician: tech.name });
        await outbox.enqueue(v.user.id, null, v.user.email, c.subject, c.html);
        const t = buildVisitTaskEmail({ technician: tech.name, number: v.number, slotStart: v.slotStart, slotEnd: v.slotEnd, locality: v.locality, vehicle: `${v.vehicle.brand} ${v.vehicle.model}`, problems: titles(v.anomalyCodes) });
        await outbox.enqueue(tech.id, null, tech.email, t.subject, t.html);
      });
    },

    async decline(adminId: number, id: number, reasonRaw: unknown) {
      const reason = text(reasonRaw, "Motivo", 3, 300)!;
      return prisma.$transaction(async (tx) => {
        const v = await tx.serviceVisit.findUnique({ where: { id }, include: { user: { select: { id: true, name: true, email: true } } } });
        if (!v) throw new AdminError(404, "VISIT_NOT_FOUND", "Pedido não encontrado.");
        const done = await tx.serviceVisit.updateMany({ where: { id, status: "REQUESTED" }, data: { status: "DECLINED", declineReason: reason, decidedById: adminId, decidedAt: now() } });
        if (done.count !== 1) throw new AdminError(409, "VISIT_CLOSED", "Este pedido já foi tratado.");
        await writeAudit({ action: "DEVICE_VISIT_DECLINED", outcome: "OK", userId: adminId, vehicleId: v.vehicleId, metadata: { visitId: id, number: v.number, reason } }, tx);
        const m = buildVisitDeclinedEmail({ name: v.user.name, number: v.number, reason });
        await outbox.enqueue(v.user.id, null, v.user.email, m.subject, m.html);
      });
    },

    /** Visita feita: pela administração ou pelo técnico a quem foi atribuída. */
    async complete(actor: { userId: number; role: "ADMIN" | "INSTALLER" }, id: number, notesRaw: unknown) {
      const resultNotes = text(notesRaw, "O que foi feito", 3, 1000)!;
      const v = await prisma.serviceVisit.findUnique({ where: { id }, select: { status: true, installerId: true, number: true, vehicleId: true } });
      if (!v || (actor.role === "INSTALLER" && v.installerId !== actor.userId)) throw new AdminError(404, "VISIT_NOT_FOUND", "Visita não encontrada.");
      const done = await prisma.serviceVisit.updateMany({ where: { id, status: "CONFIRMED" }, data: { status: "DONE", completedAt: now(), resultNotes } });
      if (done.count !== 1) throw new AdminError(409, "VISIT_CLOSED", "Só uma visita confirmada pode ser dada como feita.");
      await writeAudit({ action: "DEVICE_VISIT_DONE", outcome: "OK", userId: actor.userId, vehicleId: v.vehicleId, metadata: { visitId: id, number: v.number } });
    },

    /** Técnico: as suas visitas confirmadas e as últimas feitas (com morada e telefone, como nas instalações). */
    async forInstaller(installerId: number) {
      const rows = await prisma.serviceVisit.findMany({
        where: { installerId, status: { in: ["CONFIRMED", "DONE"] } }, orderBy: { slotStart: "desc" }, take: 30,
        include: { user: { select: { name: true } }, vehicle: { select: { plate: true, brand: true, model: true, device: { select: { id: true, serial: true } } } } },
      });
      return rows.map((r) => ({
        id: r.id, number: r.number, status: r.status, slotStart: r.slotStart, slotEnd: r.slotEnd,
        customerName: r.user.name, phone: r.phone, address: r.address, postalCode: r.postalCode, locality: r.locality, notes: r.notes,
        vehicle: { plate: r.vehicle.plate, brand: r.vehicle.brand, model: r.vehicle.model }, device: r.vehicle.device,
        problems: titles(r.anomalyCodes), completedAt: r.completedAt, resultNotes: r.resultNotes,
      }));
    },
  };
}

/** Para cada intervalo, os técnicos já ocupados (instalações abertas e visitas confirmadas que se sobrepõem). */
async function busyInstallers(ranges: Array<{ start: Date; end: Date }>, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<Set<number>[]> {
  if (ranges.length === 0) return [];
  const from = new Date(Math.min(...ranges.map((r) => r.start.getTime())) - 12 * 3_600_000);
  const to = new Date(Math.max(...ranges.map((r) => r.end.getTime())));
  const [tasks, visits] = await Promise.all([
    db.installation.findMany({
      where: { status: { in: ["ASSIGNED", "ACCEPTED", "IN_PROGRESS"] }, installerId: { not: null }, scheduledStart: { gte: from, lt: to } },
      select: { installerId: true, scheduledStart: true, scheduledEnd: true },
    }),
    db.serviceVisit.findMany({ where: { status: "CONFIRMED", installerId: { not: null }, slotStart: { gte: from, lt: to } }, select: { installerId: true, slotStart: true, slotEnd: true } }),
  ]);
  const spans = [
    ...tasks.map((t) => ({ who: t.installerId!, start: t.scheduledStart!.getTime(), end: t.scheduledEnd?.getTime() ?? t.scheduledStart!.getTime() + 2 * 3_600_000 })),
    ...visits.map((v) => ({ who: v.installerId!, start: v.slotStart.getTime(), end: v.slotEnd.getTime() })),
  ];
  return ranges.map((r) => new Set(spans.filter((s) => s.start < r.end.getTime() && s.end > r.start.getTime()).map((s) => s.who)));
}

export const serviceVisits = createServiceVisits();
