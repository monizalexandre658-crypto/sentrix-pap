// Anuidade do serviço (1.º ano incluído na instalação).
//
// Só existe para quem a viu antes de marcar. Começa quando o cliente confirma a instalação. 30 dias antes do fim cria-se
// uma encomenda de renovação, por pagar, e avisa-se o cliente. Não há débito automático: quem dá o pagamento como
// recebido é a administração, e só então o serviço avança um ano. Depois de 30 dias de tolerância limitam-se apenas o
// histórico e os relatórios novos. A localização atual, o roubo, o SOS e os avisos nunca se desligam; e com o veículo
// fora do estado Normal (suspeita ou roubo) o histórico e os relatórios voltam a abrir.
import { prisma } from "../../lib/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { writeAudit } from "../audit.service";
import { OutboxService } from "../outbox.service";
import { publicAppOrigin } from "../report/theft-share.service";
import { AdminError } from "../admin/admin.service";

type Tx = Prisma.TransactionClient;
const DAY = 86_400_000;
export const RENEW_BEFORE_DAYS = 30;
export const GRACE_DAYS = 30;
// Dias em relação ao fim do período em que sai cada aviso.
const REMINDER_DAYS = [-RENEW_BEFORE_DAYS, -7, 0, 15, GRACE_DAYS] as const;

export type SubscriptionState = "ACTIVE" | "RENEWING" | "GRACE" | "LIMITED";

export function subscriptionState(s: { paidUntil: Date }, now: Date): SubscriptionState {
  const days = (now.getTime() - s.paidUntil.getTime()) / DAY;
  if (days >= GRACE_DAYS) return "LIMITED";
  if (days >= 0) return "GRACE";
  return days >= -RENEW_BEFORE_DAYS ? "RENEWING" : "ACTIVE";
}

function addYear(d: Date): Date {
  const r = new Date(d);
  r.setUTCFullYear(r.getUTCFullYear() + 1);
  return r;
}

const DATE = new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeZone: "Europe/Lisbon" });
const EUR = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function buildRenewalEmail(b: { name: string; plate: string; cents: number; paidUntil: Date; order: string; state: SubscriptionState }) {
  const end = DATE.format(b.paidUntil);
  const limit = DATE.format(new Date(b.paidUntil.getTime() + GRACE_DAYS * DAY));
  const status = b.state === "LIMITED"
    ? `A anuidade terminou em ${end}. O histórico e os relatórios ficam limitados até renovar.`
    : b.state === "GRACE"
      ? `A anuidade terminou em ${end}. Pode renovar até ${limit} sem perder nada.`
      : `O serviço está pago até ${end}.`;
  return {
    subject: `Renovação da anuidade SentriX (${b.plate})`,
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Renovação da anuidade SentriX</h2>
  <p>Olá ${esc(b.name.split(" ")[0] || b.name)}. ${esc(status)}</p>
  <p>Para renovar por mais um ano o veículo <strong>${esc(b.plate)}</strong>: <strong>${esc(EUR.format(b.cents / 100))}</strong>, IVA incluído (encomenda ${esc(b.order)}). Pague e envie o comprovativo na app, em Documentos.</p>
  <p>Não há débito automático: se não quiser renovar, não precisa de fazer nada. A localização atual, o alerta de roubo e o SOS continuam a funcionar.</p>
  <p><a href="${esc(publicAppOrigin())}">Abrir a app SentriX</a></p>
</div>`,
  };
}

const OPEN_ORDER = { paidAt: null, cancelledAt: null } as const;

export const subscriptions = {
  // Dentro da transação em que o cliente confirma a instalação.
  async startWithInstallation(tx: Tx, vehicleId: number, installationId: number, at: Date) {
    const booking = await tx.installationBooking.findUnique({ where: { installationId }, select: { quotedAnnualCents: true } });
    if (!booking?.quotedAnnualCents) return null;
    const annualCents = booking.quotedAnnualCents;
    const current = await tx.subscription.findUnique({ where: { vehicleId } });
    if (!current) {
      const created = await tx.subscription.create({ data: { vehicleId, annualCents, startedAt: at, paidUntil: addYear(at) } });
      await writeAudit({ action: "SUBSCRIPTION_STARTED", outcome: "OK", vehicleId, metadata: { subscriptionId: created.id, annualCents } }, tx);
      return created;
    }
    // Nova instalação no mesmo carro: inclui outro ano e deixa cair uma renovação por pagar.
    await tx.order.updateMany({ where: { subscriptionId: current.id, ...OPEN_ORDER }, data: { cancelledAt: at } });
    const from = current.paidUntil > at ? current.paidUntil : at;
    return tx.subscription.update({ where: { id: current.id }, data: { annualCents, paidUntil: addYear(from), reminderStage: 0, cancelledAt: null } });
  },

  // Encomenda de renovação em aberto, ou uma nova. A linha da subscrição fica bloqueada: nunca há duas em aberto.
  async openRenewalOrder(tx: Tx, subscriptionId: number, by: { id: number; name: string }, at: Date) {
    await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "id" = ${subscriptionId} FOR UPDATE`;
    const open = await tx.order.findFirst({ where: { subscriptionId, ...OPEN_ORDER } });
    if (open) return open;
    const s = await tx.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      include: { vehicle: { select: { plate: true, device: { select: { serial: true } }, user: { select: { id: true, name: true, email: true, phone: true } } } } },
    });
    const { user, device, plate } = s.vehicle;
    const created = await tx.order.create({
      data: {
        number: `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        customerUserId: user.id, customerName: user.name, customerEmail: user.email, customerPhone: user.phone,
        items: [{ description: `Anuidade SentriX (${plate})`, quantity: 1, unitCents: s.annualCents }], totalCents: s.annualCents,
        deviceSerials: device ? [device.serial] : [], notes: `Renovação do período que termina em ${DATE.format(s.paidUntil)}`,
        subscriptionId, createdById: by.id, createdByName: by.name,
      },
    });
    const order = await tx.order.update({ where: { id: created.id }, data: { number: `ENC-${at.getUTCFullYear()}-${String(created.id).padStart(6, "0")}` } });
    await writeAudit({ action: "ORDER_CREATED", outcome: "OK", userId: by.id || undefined, metadata: { orderId: order.id, number: order.number, subscriptionId, totalCents: order.totalCents } }, tx);
    return order;
  },

  // Pagamento confirmado pela administração: mais um ano. Dentro da tolerância continua do fim do período; depois
  // dela conta a partir de agora (não se cobra o tempo em que esteve limitado).
  async renewPaid(tx: Tx, subscriptionId: number, at: Date) {
    const s = await tx.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    const from = subscriptionState(s, at) === "LIMITED" ? at : s.paidUntil;
    const paidUntil = addYear(from);
    await tx.subscription.update({ where: { id: s.id }, data: { paidUntil, reminderStage: 0, cancelledAt: null } });
    await writeAudit({ action: "SUBSCRIPTION_RENEWED", outcome: "OK", vehicleId: s.vehicleId, metadata: { subscriptionId, paidUntil: paidUntil.toISOString() } }, tx);
  },

  // Tarefa periódica: cria a renovação e envia o aviso do momento (um só, mesmo que o servidor tenha estado parado).
  async processDue(at = new Date(), outbox: Pick<OutboxService, "enqueue"> = new OutboxService()) {
    const due = await prisma.subscription.findMany({
      where: { cancelledAt: null, reminderStage: { lt: REMINDER_DAYS.length }, paidUntil: { lte: new Date(at.getTime() + RENEW_BEFORE_DAYS * DAY) } },
      include: { vehicle: { select: { plate: true, user: { select: { id: true, name: true, email: true } } } } }, take: 200,
    });
    let sent = 0;
    for (const s of due) {
      const days = (at.getTime() - s.paidUntil.getTime()) / DAY;
      const stage = REMINDER_DAYS.filter((d) => days >= d).length;
      if (stage <= s.reminderStage) continue;
      try {
        await prisma.$transaction(async (tx) => {
          // Se a renovação foi paga entretanto, ou outro processo já avisou, não faz nada.
          const mine = await tx.subscription.updateMany({
            where: { id: s.id, reminderStage: s.reminderStage, paidUntil: s.paidUntil, cancelledAt: null }, data: { reminderStage: stage },
          });
          if (mine.count !== 1) return;
          const order = await this.openRenewalOrder(tx, s.id, { id: 0, name: "SentriX (automático)" }, at);
          const { user, plate } = s.vehicle;
          const mail = buildRenewalEmail({ name: user.name, plate, cents: order.totalCents, paidUntil: s.paidUntil, order: order.number, state: subscriptionState(s, at) });
          await outbox.enqueue(user.id, null, user.email, mail.subject, mail.html);
          sent += 1;
        });
      } catch (error) {
        console.error(`[SentriX Anuidades] subscrição ${s.id}:`, error instanceof Error ? error.message : "desconhecido");
      }
    }
    return sent;
  },

  /** O histórico e os relatórios novos estão limitados? Sem subscrição, ou com o veículo fora do Normal, nunca. */
  async isLimited(vehicleId: number, at = new Date()): Promise<boolean> {
    const s = await prisma.subscription.findUnique({ where: { vehicleId }, select: { paidUntil: true, vehicle: { select: { trustState: true } } } });
    return s !== null && s.vehicle.trustState === "NORMAL" && subscriptionState(s, at) === "LIMITED";
  },

  async forOwner(userId: number, vehicleId: number, at = new Date()) {
    const s = await prisma.subscription.findFirst({
      where: { vehicleId, vehicle: { userId } },
      include: { orders: { where: OPEN_ORDER, orderBy: { id: "desc" }, take: 1, include: { paymentProof: { select: { uploadedAt: true } } } } },
    });
    if (!s) return null;
    const o = s.orders[0];
    return {
      state: subscriptionState(s, at), annualCents: s.annualCents, startedAt: s.startedAt, paidUntil: s.paidUntil,
      limitedFrom: new Date(s.paidUntil.getTime() + GRACE_DAYS * DAY), cancelled: s.cancelledAt !== null,
      order: o ? { id: o.id, number: o.number, totalCents: o.totalCents, paymentMethod: o.paymentMethod, paidAt: null, cancelledAt: null, proofUploadedAt: o.paymentProof?.uploadedAt ?? null } : null,
    };
  },

  async adminList(at = new Date()) {
    const rows = await prisma.subscription.findMany({
      orderBy: { paidUntil: "asc" }, take: 200,
      include: {
        vehicle: { select: { plate: true, brand: true, model: true, user: { select: { name: true, email: true } } } },
        orders: { where: OPEN_ORDER, orderBy: { id: "desc" }, take: 1, select: { id: true, number: true, paymentProof: { select: { uploadedAt: true } } } },
      },
    });
    return rows.map((s) => ({
      id: s.id, plate: s.vehicle.plate, vehicle: `${s.vehicle.brand} ${s.vehicle.model}`, customerName: s.vehicle.user.name, customerEmail: s.vehicle.user.email,
      state: subscriptionState(s, at), cancelled: s.cancelledAt !== null, annualCents: s.annualCents, paidUntil: s.paidUntil,
      order: s.orders[0] ? { id: s.orders[0].id, number: s.orders[0].number, hasProof: s.orders[0].paymentProof !== null } : null,
    }));
  },

  // Administração: abrir a renovação já (por exemplo, o cliente que não quis e mudou de ideias).
  async renewNow(actor: { userId: number }, id: number, at = new Date()) {
    return prisma.$transaction(async (tx) => {
      if (!(await tx.subscription.findUnique({ where: { id }, select: { id: true } }))) throw new AdminError(404, "SUBSCRIPTION_NOT_FOUND", "Subscrição não encontrada.");
      const admin = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } });
      const order = await this.openRenewalOrder(tx, id, { id: actor.userId, name: admin.name }, at);
      await tx.subscription.update({ where: { id }, data: { cancelledAt: null } });
      return { orderId: order.id, orderNumber: order.number };
    });
  },
};
