// F7 — encomenda e marcação online, com pagamento na instalação.
//
// O cliente (com conta) escolhe uma vaga — dia útil e intervalo de 2 horas — e indica o carro e a morada. O pedido
// fica "Pedido" até a administração o confirmar (escolhe o dispositivo do stock e o técnico: cria a tarefa de
// instalação da Fase 0, que avisa o técnico e o cliente por email) ou o recusar com motivo. O pagamento é feito ao
// técnico no dia; o comprovativo segue o fluxo das encomendas (Fase C).
//
// Vagas: um intervalo tem vaga enquanto houver técnicos ativos sem tarefa nesse intervalo, descontando os pedidos
// ainda por confirmar para o mesmo intervalo. Não há preços nem vagas inventadas: sem técnicos, não há vagas.
import { prisma } from "../../lib/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { writeAudit } from "../audit.service";
import { OutboxService } from "../outbox.service";
import { publicAppOrigin } from "../report/theft-share.service";
import { staffPhotos } from "../admin/staff-photo.service";
import { bookingOrders } from "../admin/booking-orders.service";
import { createInstallationTasks, describeWindow, OPEN_STATUSES } from "../admin/installation-tasks.service";

export class BookingError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const TZ = "Europe/Lisbon";
// Intervalos de trabalho (hora de Lisboa), de segunda a sexta.
export const SLOT_HOURS: ReadonlyArray<readonly [number, number]> = [[9, 11], [11, 13], [14, 16], [16, 18]];
const FIRST_DAY_OFFSET = 2;      // a primeira vaga é daqui a 2 dias (tempo para preparar o dispositivo)
const DAYS_AHEAD = 21;           // marca-se até 3 semanas à frente
const MAX_OPEN_PER_USER = 3;     // pedidos ainda por confirmar, por cliente
const DEFAULT_TASK_MS = 2 * 3_600_000;

interface Actor { userId: number; role: "ADMIN" | "INSTALLER" }

// ── Datas em hora de Lisboa ───────────────────────────────────────────────────
const PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function lisbonParts(d: Date) {
  const p = Object.fromEntries(PARTS.formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), min: Number(p.minute) };
}

/** Instante UTC de "dia y-m-d às h:00" em Lisboa (trata a mudança de hora). */
export function lisbonTime(y: number, m: number, d: number, h: number): Date {
  const wanted = Date.UTC(y, m - 1, d, h);
  let t = wanted;
  for (let i = 0; i < 2; i++) {
    const p = lisbonParts(new Date(t));
    t += wanted - Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
  }
  return new Date(t);
}

function isoDay(y: number, m: number, d: number) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Os intervalos possíveis (sem ver ocupação), a partir de "agora". */
export function candidateSlots(now: Date) {
  const today = lisbonParts(now);
  const out: Array<{ day: string; start: Date; end: Date }> = [];
  for (let offset = FIRST_DAY_OFFSET; offset <= DAYS_AHEAD; offset++) {
    const base = new Date(Date.UTC(today.y, today.m - 1, today.d + offset));
    const weekday = base.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const [y, m, d] = [base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate()];
    for (const [h1, h2] of SLOT_HOURS) out.push({ day: isoDay(y, m, d), start: lisbonTime(y, m, d, h1), end: lisbonTime(y, m, d, h2) });
  }
  return out;
}

/**
 * Vagas: técnicos ativos menos os ocupados (tarefas de instalação abertas e visitas de assistência confirmadas que se
 * sobrepõem) e os pedidos ainda por confirmar nesse intervalo (marcações de instalação e visitas).
 */
export async function slotAvailability(at: Date) {
  const slots = candidateSlots(at);
  if (!slots.length) return [];
  const from = slots[0].start;
  const to = slots[slots.length - 1].end;
  const [installers, tasksInRange, pending, visits, pendingVisits] = await Promise.all([
    prisma.user.count({ where: { role: "INSTALLER", suspendedAt: null } }),
    prisma.installation.findMany({
      where: {
        status: { in: [...OPEN_STATUSES] }, installerId: { not: null },
        scheduledStart: { gte: new Date(from.getTime() - 12 * 3_600_000), lt: to },
      },
      select: { installerId: true, scheduledStart: true, scheduledEnd: true },
    }),
    prisma.installationBooking.findMany({ where: { status: "REQUESTED", slotStart: { gte: from, lt: to } }, select: { slotStart: true } }),
    prisma.serviceVisit.findMany({
      where: { status: "CONFIRMED", installerId: { not: null }, slotStart: { gte: new Date(from.getTime() - 12 * 3_600_000), lt: to } },
      select: { installerId: true, slotStart: true, slotEnd: true },
    }),
    prisma.serviceVisit.findMany({ where: { status: "REQUESTED", slotStart: { gte: from, lt: to } }, select: { slotStart: true } }),
  ]);
  const busyRanges = [
    ...tasksInRange.map((t) => ({ who: t.installerId!, start: t.scheduledStart!.getTime(), end: t.scheduledEnd?.getTime() ?? t.scheduledStart!.getTime() + DEFAULT_TASK_MS })),
    ...visits.map((v) => ({ who: v.installerId!, start: v.slotStart.getTime(), end: v.slotEnd.getTime() })),
  ];
  return slots.map((s) => {
    const busy = new Set<number>();
    for (const r of busyRanges) if (r.start < s.end.getTime() && r.end > s.start.getTime()) busy.add(r.who);
    const waiting = [...pending, ...pendingVisits].filter((p) => p.slotStart.getTime() === s.start.getTime()).length;
    return { ...s, free: Math.max(0, installers - busy.size - waiting) };
  });
}

// ── Validação ─────────────────────────────────────────────────────────────────
function text(raw: unknown, field: string, min: number, max: number, required = true): string | null {
  const t = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!t) {
    if (required) throw new BookingError(400, "FIELD_REQUIRED", `${field} é obrigatório.`);
    return null;
  }
  if (t.length < min || t.length > max) throw new BookingError(400, "FIELD_INVALID", `${field}: entre ${min} e ${max} caracteres.`);
  return t;
}

function coord(raw: unknown, min: number, max: number): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min || raw > max) throw new BookingError(400, "FIELD_INVALID", "Coordenadas inválidas.");
  return Math.round(raw * 1e6) / 1e6;
}

function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// ── Emails ao cliente ─────────────────────────────────────────────────────────
export function buildBookingReceivedEmail(b: { name: string; number: string; slotStart: Date; slotEnd: Date; plate: string; locality: string; totalCents?: number | null; annualCents?: number | null }) {
  const e = escapeHtml;
  const when = describeWindow(b.slotStart, b.slotEnd);
  const eur = (cents: number) => new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(cents / 100);
  const row = (label: string, value: string) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7280">${label}</td><td>${e(value)}</td></tr>`;
  const prices = `${b.totalCents ? row("Preço", `${eur(b.totalCents)}, IVA incluído`) : ""}${b.annualCents ? row("Anuidade", `1.º ano incluído; depois ${eur(b.annualCents)} por ano, sem débito automático`) : ""}`;
  return {
    subject: `Pedido de instalação recebido (${b.number})`,
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Recebemos o seu pedido</h2>
  <p>Olá ${e(b.name.split(" ")[0] || b.name)}. O pedido de instalação <strong>${e(b.number)}</strong> foi registado:</p>
  <table style="border-collapse:collapse;font-size:14px">
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Quando</td><td><strong>${e(when)}</strong></td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Onde</td><td>${e(b.locality)} (a morada que indicou)</td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Veículo</td><td>${e(b.plate)}</td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Pagamento</td><td>No dia, por MB WAY, Multibanco ou transferência bancária</td></tr>
    ${prices}
  </table>
  <p>A equipa SentriX vai confirmar a marcação e o técnico. Quando estiver confirmada recebe outro email, e na app vê quem vai fazer a instalação.</p>
  <p style="font-size:13px;color:#6b7280">Pode acompanhar ou cancelar o pedido na app: <a href="${e(publicAppOrigin())}">${e(publicAppOrigin())}</a></p>
</div>`,
  };
}

export function buildBookingDeclinedEmail(b: { name: string; number: string; reason: string }) {
  const e = escapeHtml;
  return {
    subject: `Pedido de instalação ${b.number}: não foi possível marcar`,
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Não foi possível marcar a instalação</h2>
  <p>Olá ${e(b.name.split(" ")[0] || b.name)}. Infelizmente não conseguimos confirmar o pedido <strong>${e(b.number)}</strong>.</p>
  <p><strong>Motivo:</strong> ${e(b.reason)}</p>
  <p>Pode fazer um novo pedido na app, com outro dia ou hora.</p>
</div>`,
  };
}

// ── Serviço ───────────────────────────────────────────────────────────────────
type BookingRow = Prisma.InstallationBookingGetPayload<{
  include: { installation: typeof INSTALLATION_SELECT };
}>;

// O cliente pode eliminar da sua lista um pedido terminado: cancelado, recusado ou cuja instalação já fechou
// (concluída ou cancelada). Em curso não: ainda há um técnico a caminho.
// Com a encomenda por pagar também não: é na marcação que se envia o comprovativo.
export function bookingRemovable(b: {
  status: string; installation: { status: string; order?: { paidAt: Date | null; cancelledAt: Date | null } | null } | null;
}): boolean {
  if (b.status === "CANCELLED" || b.status === "DECLINED") return true;
  const order = b.installation?.order;
  if (order && !order.paidAt && !order.cancelledAt) return false;
  return b.status === "CONFIRMED" && (b.installation?.status === "COMPLETED" || b.installation?.status === "CANCELLED");
}

async function customerView(b: BookingRow) {
  const inst = b.installation;
  return {
    id: b.id, number: b.number, status: b.status, canRemove: bookingRemovable(b),
    slotStart: b.slotStart, slotEnd: b.slotEnd,
    plate: b.plate, brand: b.brand, model: b.model,
    address: b.address, postalCode: b.postalCode, locality: b.locality, phone: b.phone, notes: b.notes,
    paymentMethod: b.paymentMethod,
    quotedCents: b.quotedDeviceCents && b.quotedInstallationCents ? b.quotedDeviceCents + b.quotedInstallationCents : null,
    quotedAnnualCents: b.quotedAnnualCents,
    order: inst?.order
      ? {
          number: inst.order.number, totalCents: inst.order.totalCents, paymentMethod: inst.order.paymentMethod,
          paidAt: inst.order.paidAt, cancelledAt: inst.order.cancelledAt, proofUploadedAt: inst.order.paymentProof?.uploadedAt ?? null,
        }
      : null,
    createdAt: b.createdAt, decidedAt: b.decidedAt, declineReason: b.declineReason, cancelledAt: b.cancelledAt,
    installation: inst
      ? {
          number: inst.number, status: inst.status, scheduledStart: inst.scheduledStart, scheduledEnd: inst.scheduledEnd,
          completedAt: inst.completedAt,
          // Ao cliente só o primeiro nome do técnico (e a foto, por um pedido à parte).
          technicianFirstName: inst.installerId ? inst.installerName.split(" ")[0] || null : null,
          technicianHasPhoto: await staffPhotos.has(inst.installerId),
        }
      : null,
  };
}

const INSTALLATION_SELECT = {
  select: {
    number: true, status: true, installerId: true, installerName: true, scheduledStart: true, scheduledEnd: true, completedAt: true,
    order: { select: { id: true, number: true, totalCents: true, paymentMethod: true, paidAt: true, cancelledAt: true, paymentProof: { select: { uploadedAt: true } } } },
  },
} as const;

function numberFor(id: number, at: Date) {
  return `MAR-${at.getUTCFullYear()}-${String(id).padStart(6, "0")}`;
}

export function createBookings(deps: { outbox?: Pick<OutboxService, "enqueue">; now?: () => Date } = {}) {
  const outbox = deps.outbox ?? new OutboxService();
  const now = deps.now ?? (() => new Date());
  const tasks = createInstallationTasks({ outbox, now });

  // Vagas partilhadas com as visitas de assistência (os técnicos são os mesmos): ver slotAvailability.
  const availability = slotAvailability;

  async function ownBooking(userId: number, id: number) {
    const b = await prisma.installationBooking.findUnique({ where: { id }, include: { installation: INSTALLATION_SELECT } });
    if (!b || b.userId !== userId) throw new BookingError(404, "BOOKING_NOT_FOUND", "Pedido não encontrado.");
    return b;
  }

  return {
    // Cliente: dias com vagas (só se mostram os intervalos com vaga).
    async slots() {
      const all = await availability(now());
      const days = new Map<string, Array<{ start: Date; end: Date }>>();
      for (const s of all) {
        if (s.free <= 0) continue;
        const list = days.get(s.day) ?? [];
        list.push({ start: s.start, end: s.end });
        days.set(s.day, list);
      }
      const table = await bookingOrders.prices();
      return {
        days: [...days.entries()].map(([date, slots]) => ({ date, slots })), paymentMethod: "ON_INSTALLATION",
        prices: table ? { deviceCents: table.deviceCents, installationCents: table.installationCents, annualCents: table.annualCents } : null,
      };
    },

    async create(userId: number, input: Record<string, unknown>) {
      const startRaw = typeof input.slotStart === "string" ? new Date(input.slotStart) : null;
      if (!startRaw || Number.isNaN(startRaw.getTime())) throw new BookingError(400, "FIELD_REQUIRED", "Escolha o dia e a hora.");
      const plate = text(input.plate, "Matrícula", 4, 16)!.toUpperCase();
      const brand = text(input.brand, "Marca", 2, 40)!;
      const model = text(input.model, "Modelo", 1, 60)!;
      const address = text(input.address, "Morada", 5, 160)!;
      const postalCode = text(input.postalCode, "Código postal", 8, 8)!;
      if (!/^\d{4}-\d{3}$/.test(postalCode)) throw new BookingError(400, "FIELD_INVALID", "Código postal: 0000-000.");
      const locality = text(input.locality, "Localidade", 2, 60)!;
      const phone = text(input.phone, "Telefone", 9, 20)!;
      if (!/^\+?[0-9 ]{9,20}$/.test(phone)) throw new BookingError(400, "FIELD_INVALID", "Telefone inválido.");
      const notes = text(input.notes, "Notas", 0, 500, false);
      const latitude = coord(input.latitude, -90, 90);
      const longitude = coord(input.longitude, -180, 180);
      if ((latitude === null) !== (longitude === null)) throw new BookingError(400, "FIELD_INVALID", "Coordenadas incompletas.");

      const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, role: true } });
      if (!user || user.role !== "USER") throw new BookingError(403, "CUSTOMERS_ONLY", "Só as contas de cliente marcam instalações.");
      const open = await prisma.installationBooking.count({ where: { userId, status: "REQUESTED" } });
      if (open >= MAX_OPEN_PER_USER) {
        throw new BookingError(409, "TOO_MANY_OPEN", `Já tem ${open} pedidos por confirmar. Aguarde a confirmação ou cancele um deles.`);
      }
      const slot = (await availability(now())).find((s) => s.start.getTime() === startRaw.getTime());
      if (!slot) throw new BookingError(400, "SLOT_INVALID", "Esse dia e hora não estão disponíveis para marcação.");
      if (slot.free <= 0) throw new BookingError(409, "SLOT_FULL", "Esse horário acabou de ficar sem vaga. Escolha outro.");

      return prisma.$transaction(async (tx) => {
        const table = await bookingOrders.prices(tx);
        // O cliente aceitou o preço que viu: se a tabela mudou entretanto, mostra-se o novo antes de pedir.
        const shown = input.totalCents === undefined || input.totalCents === null ? null : Number(input.totalCents);
        const total = table ? table.deviceCents + table.installationCents : null;
        // A anuidade só se aplica se o cliente a viu: uma app antiga, que não a mostra, não a aceita por ele.
        const annualCents = input.annualCents === undefined || input.annualCents === null ? null : Number(input.annualCents);
        if ((shown !== null && shown !== total) || (annualCents !== null && annualCents !== (table?.annualCents ?? null))) throw new BookingError(409, "PRICE_CHANGED", "O preço mudou entretanto. Confira o novo valor e volte a pedir.");
        const created = await tx.installationBooking.create({
          data: {
            number: `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            userId, slotStart: slot.start, slotEnd: slot.end, plate, brand, model,
            address, postalCode, locality, latitude, longitude, phone, notes,
            quotedDeviceCents: table?.deviceCents ?? null, quotedInstallationCents: table?.installationCents ?? null, quotedAnnualCents: annualCents,
          },
        });
        const number = numberFor(created.id, created.createdAt);
        await tx.installationBooking.update({ where: { id: created.id }, data: { number } });
        await writeAudit({ action: "BOOKING_REQUESTED", outcome: "OK", userId, metadata: { bookingId: created.id, number } }, tx);
        const mail = buildBookingReceivedEmail({ name: user.name, number, slotStart: slot.start, slotEnd: slot.end, plate, locality, totalCents: shown, annualCents });
        await outbox.enqueue(user.id, null, user.email, mail.subject, mail.html);
        return { id: created.id, number };
      });
    },

    async list(userId: number) {
      const rows = await prisma.installationBooking.findMany({
        where: { userId, hiddenByCustomerAt: null }, orderBy: { createdAt: "desc" }, take: 20, include: { installation: INSTALLATION_SELECT },
      });
      return Promise.all(rows.map(customerView));
    },

    // Cliente: só cancela enquanto o pedido não foi confirmado (depois, contacta a SentriX).
    async cancel(userId: number, id: number) {
      const b = await ownBooking(userId, id);
      if (b.status !== "REQUESTED") throw new BookingError(409, "BOOKING_CLOSED", "Este pedido já foi tratado; para alterar, contacte a SentriX.");
      const done = await prisma.installationBooking.updateMany({ where: { id, status: "REQUESTED" }, data: { status: "CANCELLED", cancelledAt: now() } });
      if (done.count !== 1) throw new BookingError(409, "BOOKING_CLOSED", "O pedido mudou entretanto.");
      await writeAudit({ action: "BOOKING_CANCELLED", outcome: "OK", userId, metadata: { bookingId: id, number: b.number } });
    },

    // Cliente: eliminar da sua lista um pedido terminado. Fica guardado para a administração (e na auditoria).
    async remove(userId: number, id: number) {
      const b = await ownBooking(userId, id);
      if (b.hiddenByCustomerAt) return;
      if (!bookingRemovable(b)) {
        throw new BookingError(409, "BOOKING_ACTIVE", "Este pedido ainda está em curso: cancele-o primeiro ou contacte a SentriX.");
      }
      await prisma.installationBooking.update({ where: { id }, data: { hiddenByCustomerAt: now() } });
      await writeAudit({ action: "BOOKING_REMOVED_BY_CUSTOMER", outcome: "OK", userId, metadata: { bookingId: id, number: b.number } });
    },

    // Cliente: comprovativo do pagamento da encomenda desta marcação.
    async uploadProof(userId: number, id: number, body: unknown, method: unknown) {
      const b = await ownBooking(userId, id);
      const orderId = b.installation?.order?.id;
      if (!orderId) throw new BookingError(409, "NO_ORDER", "Esta marcação ainda não tem encomenda.");
      await bookingOrders.uploadProof(userId, orderId, body, method, now());
    },

    async technicianPhoto(userId: number, id: number) {
      const b = await ownBooking(userId, id);
      const installerId = b.status === "CONFIRMED" ? b.installation?.installerId ?? null : null;
      return installerId ? staffPhotos.get(installerId) : null;
    },

    // ── Administração ──
    async adminList(query: { status?: unknown }) {
      const status = typeof query.status === "string" && ["REQUESTED", "CONFIRMED", "DECLINED", "CANCELLED"].includes(query.status)
        ? (query.status as "REQUESTED" | "CONFIRMED" | "DECLINED" | "CANCELLED") : "REQUESTED";
      const rows = await prisma.installationBooking.findMany({
        where: { status }, orderBy: status === "REQUESTED" ? { slotStart: "asc" } : { updatedAt: "desc" }, take: 100,
        include: { user: { select: { name: true, email: true } }, installation: { select: { id: true, number: true, status: true, installerName: true } } },
      });
      const pending = status === "REQUESTED" ? rows.length : await prisma.installationBooking.count({ where: { status: "REQUESTED" } });
      return {
        pending,
        items: rows.map((b) => ({
          id: b.id, number: b.number, status: b.status, slotStart: b.slotStart, slotEnd: b.slotEnd,
          customerName: b.user.name, customerEmail: b.user.email, phone: b.phone,
          plate: b.plate, brand: b.brand, model: b.model,
          address: b.address, postalCode: b.postalCode, locality: b.locality, latitude: b.latitude, longitude: b.longitude,
          notes: b.notes, paymentMethod: b.paymentMethod, createdAt: b.createdAt,
          decidedAt: b.decidedAt, declineReason: b.declineReason, cancelledAt: b.cancelledAt,
          installation: b.installation,
        })),
      };
    },

    // Confirmar = criar a tarefa de instalação (dispositivo + técnico) com os dados do pedido, tudo ou nada.
    async confirm(actor: Actor, id: number, input: Record<string, unknown>) {
      const adminNotes = text(input.taskNotes, "Notas", 0, 500, false);
      return prisma.$transaction(async (tx) => {
        const b = await tx.installationBooking.findUnique({ where: { id }, include: { user: { select: { name: true, email: true } } } });
        if (!b) throw new BookingError(404, "BOOKING_NOT_FOUND", "Pedido não encontrado.");
        if (b.status !== "REQUESTED") throw new BookingError(409, "BOOKING_CLOSED", "Este pedido já foi tratado.");
        const task = await tasks.assignIn(tx, actor, {
          serial: input.serial, installerId: input.installerId,
          plate: b.plate, brand: b.brand, model: b.model,
          address: b.address, postalCode: b.postalCode, locality: b.locality, latitude: b.latitude ?? undefined, longitude: b.longitude ?? undefined,
          scheduledStart: b.slotStart.toISOString(), scheduledEnd: b.slotEnd.toISOString(),
          taskNotes: [b.notes ? `Cliente: ${b.notes}` : null, adminNotes, `Pedido online ${b.number} · pagamento na instalação`].filter(Boolean).join("\n"),
          customerEmail: b.user.email, customerName: b.user.name, customerPhone: b.phone,
        });
        const done = await tx.installationBooking.updateMany({
          where: { id, status: "REQUESTED" },
          data: { status: "CONFIRMED", installationId: task.id, decidedById: actor.userId, decidedAt: now() },
        });
        if (done.count !== 1) throw new BookingError(409, "BOOKING_CLOSED", "O pedido mudou entretanto.");
        const order = await bookingOrders.createForBooking(tx, actor, b, task.id, now());
        await writeAudit({ action: "BOOKING_CONFIRMED", outcome: "OK", userId: actor.userId, metadata: { bookingId: id, number: b.number, installationId: task.id, orderId: order.id } }, tx);
        return { installationId: task.id, installationNumber: task.number, orderId: order.id, orderNumber: order.number };
      });
    },

    async decline(actor: Actor, id: number, reasonRaw: unknown) {
      const reason = text(reasonRaw, "Motivo", 3, 300)!;
      return prisma.$transaction(async (tx) => {
        const b = await tx.installationBooking.findUnique({ where: { id }, include: { user: { select: { id: true, name: true, email: true } } } });
        if (!b) throw new BookingError(404, "BOOKING_NOT_FOUND", "Pedido não encontrado.");
        const done = await tx.installationBooking.updateMany({
          where: { id, status: "REQUESTED" },
          data: { status: "DECLINED", declineReason: reason, decidedById: actor.userId, decidedAt: now() },
        });
        if (done.count !== 1) throw new BookingError(409, "BOOKING_CLOSED", "Este pedido já foi tratado.");
        await writeAudit({ action: "BOOKING_DECLINED", outcome: "OK", userId: actor.userId, metadata: { bookingId: id, number: b.number, reason } }, tx);
        const mail = buildBookingDeclinedEmail({ name: b.user.name, number: b.number, reason });
        await outbox.enqueue(b.user.id, null, b.user.email, mail.subject, mail.html);
      });
    },
  };
}

export const bookings = createBookings();
