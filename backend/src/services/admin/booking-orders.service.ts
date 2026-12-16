// Encomendas das marcações online.
//
//  1. A administração define os preços (dispositivo e instalação). Sem preços definidos não se confirmam marcações:
//     o SentriX não inventa valores.
//  2. Ao confirmar a marcação cria-se a encomenda, por pagar, com o preço que o cliente viu quando pediu.
//  3. No dia, o técnico regista o meio de pagamento ao concluir (ou que ficou por pagar).
//  4. O cliente envia o comprovativo na app (imagem ou PDF).
//  5. A administração confirma que o dinheiro chegou: só então a encomenda fica paga e sai o comprovativo assinado
//     ("não serve de fatura"). Nem o técnico nem o cliente a podem dar como paga.
import { prisma } from "../../lib/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { writeAudit } from "../audit.service";
import { customerDocuments } from "../documents/customer-documents.service";
import { issueDocument } from "../documents/signed-documents.service";
import { AdminError } from "./admin.service";
import { PAYMENT_METHODS } from "./orders.service";
import { detectImageMime } from "./staff-photo.service";
import { subscriptions } from "../subscription/subscription.service";

type Tx = Prisma.TransactionClient;

export const MAX_PROOF_BYTES = 5 * 1024 * 1024;
const MAX_PRICE_CENTS = 1_000_000;

function price(raw: unknown, field: string): number {
  const cents = Number(raw);
  if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_PRICE_CENTS) throw new AdminError(400, "FIELD_INVALID", `${field}: preço inválido.`);
  return cents;
}

export function proofMime(data: Buffer): string | null {
  return detectImageMime(data) ?? (data.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : null);
}

/** IBAN sem espaços, com os dígitos de controlo certos (ISO 13616, módulo 97); null se não for válido. */
export function normalizeIban(raw: string): string | null {
  const iban = raw.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban) || (iban.startsWith("PT") && !/^PT\d{23}$/.test(iban))) return null;
  let rest = 0;
  for (const ch of iban.slice(4) + iban.slice(0, 4)) {
    for (const digit of parseInt(ch, 36).toString()) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1 ? iban : null;
}

const optional = (raw: unknown) => (typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "");

const isMethod = (raw: unknown): raw is string => typeof raw === "string" && (PAYMENT_METHODS as readonly string[]).includes(raw);

export const bookingOrders = {
  async prices(tx: Tx | typeof prisma = prisma) {
    return tx.priceTable.findUnique({ where: { id: 1 }, select: { deviceCents: true, installationCents: true, annualCents: true, updatedByName: true, updatedAt: true } });
  },

  async setPrices(actor: { userId: number }, input: Record<string, unknown>) {
    const deviceCents = price(input.deviceCents, "Dispositivo");
    const installationCents = price(input.installationCents, "Instalação");
    const annualCents = input.annualCents === undefined || input.annualCents === null ? null : price(input.annualCents, "Anuidade");
    return prisma.$transaction(async (tx) => {
      const admin = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } });
      const before = await this.prices(tx);
      const data = { deviceCents, installationCents, annualCents, updatedByName: admin.name };
      await tx.priceTable.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
      await writeAudit({
        action: "PRICES_UPDATED", outcome: "OK", userId: actor.userId,
        metadata: { deviceCents, installationCents, annualCents, previousAnnualCents: before?.annualCents ?? null, previousDeviceCents: before?.deviceCents ?? null, previousInstallationCents: before?.installationCents ?? null },
      }, tx);
      return this.prices(tx);
    });
  },

  /** Para onde o cliente paga (null se nada estiver definido). */
  async paymentDetails() {
    const t = await prisma.priceTable.findUnique({ where: { id: 1 }, select: { iban: true, ibanHolder: true, mbwayPhone: true } });
    return t && (t.iban || t.mbwayPhone) ? t : null;
  },

  // Quem chama já confirmou o PIN. Na auditoria só ficam os últimos 4 dígitos.
  async setPaymentDetails(actor: { userId: number }, input: Record<string, unknown>) {
    const rawIban = optional(input.iban);
    const iban = rawIban ? normalizeIban(rawIban) : null;
    if (rawIban && !iban) throw new AdminError(400, "IBAN_INVALID", "O IBAN não está certo. Confira os dígitos.");
    const ibanHolder = optional(input.ibanHolder) || null;
    if (iban && (!ibanHolder || ibanHolder.length < 2 || ibanHolder.length > 80)) throw new AdminError(400, "FIELD_REQUIRED", "Indique o nome do titular da conta (2 a 80 caracteres).");
    const mbwayPhone = optional(input.mbwayPhone).replace(/\s/g, "").replace(/^\+351/, "") || null;
    if (mbwayPhone && !/^9\d{8}$/.test(mbwayPhone)) throw new AdminError(400, "FIELD_INVALID", "Número MB WAY: 9 dígitos, a começar por 9.");
    const before = await prisma.priceTable.findUnique({ where: { id: 1 } });
    if (!before) throw new AdminError(409, "PRICES_MISSING", "Defina primeiro os preços.");
    const tail = (v: string | null) => (v ? `…${v.slice(-4)}` : null);
    await prisma.$transaction(async (tx) => {
      await tx.priceTable.update({ where: { id: 1 }, data: { iban, ibanHolder: iban ? ibanHolder : null, mbwayPhone } });
      await writeAudit({
        action: "PAYMENT_DETAILS_UPDATED", outcome: "OK", userId: actor.userId,
        metadata: { iban: tail(iban), previousIban: tail(before.iban), mbwayPhone: tail(mbwayPhone), previousMbwayPhone: tail(before.mbwayPhone) },
      }, tx);
    });
    return this.paymentDetails();
  },

  // Dentro da transação que confirma a marcação: ou ficam a tarefa e a encomenda, ou nenhuma.
  async createForBooking(tx: Tx, actor: { userId: number }, b: {
    number: string; userId: number; phone: string; quotedDeviceCents: number | null; quotedInstallationCents: number | null;
    user: { name: string; email: string };
  }, installationId: number, at: Date) {
    const table = await this.prices(tx);
    const deviceCents = b.quotedDeviceCents ?? table?.deviceCents;
    const installationCents = b.quotedInstallationCents ?? table?.installationCents;
    if (!deviceCents || !installationCents) {
      throw new AdminError(409, "PRICES_MISSING", "Defina primeiro os preços do dispositivo e da instalação, em Encomendas.");
    }
    const inst = await tx.installation.findUniqueOrThrow({ where: { id: installationId }, select: { device: { select: { serial: true } } } });
    const admin = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } });
    const items = [
      { description: "Dispositivo SentriX", quantity: 1, unitCents: deviceCents },
      { description: "Instalação", quantity: 1, unitCents: installationCents },
    ];
    const created = await tx.order.create({
      data: {
        number: `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        customerUserId: b.userId, customerName: b.user.name, customerEmail: b.user.email, customerPhone: b.phone,
        items, totalCents: deviceCents + installationCents, deviceSerials: [inst.device.serial],
        notes: `Marcação ${b.number}`, installationId, createdById: actor.userId, createdByName: admin.name,
      },
    });
    const number = `ENC-${at.getUTCFullYear()}-${String(created.id).padStart(6, "0")}`;
    await tx.order.update({ where: { id: created.id }, data: { number } });
    await writeAudit({ action: "ORDER_CREATED", outcome: "OK", userId: actor.userId, metadata: { orderId: created.id, number, installationId, totalCents: created.totalCents } }, tx);
    return { id: created.id, number };
  },

  /** O que o técnico e a administração veem na instalação. */
  async forInstallation(installationId: number) {
    const o = await prisma.order.findUnique({
      where: { installationId },
      select: { number: true, totalCents: true, paymentMethod: true, paymentRecordedAt: true, paidAt: true, cancelledAt: true },
    });
    return o ?? null;
  },

  // Ao concluir: o técnico diz como o cliente pagou, ou que ficou por pagar ("NONE"). Não a marca como paga.
  async recordAtCompletion(tx: Tx, actor: { userId: number }, installationId: number, raw: unknown, at: Date) {
    const order = await tx.order.findUnique({ where: { installationId } });
    if (!order || order.paidAt || order.cancelledAt) return;
    if (raw !== "NONE" && !isMethod(raw)) throw new AdminError(400, "PAYMENT_REQUIRED", "Indique como o cliente pagou, ou que ficou por pagar.");
    if (raw === "NONE") return;
    const user = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } });
    await tx.order.update({ where: { id: order.id }, data: { paymentMethod: raw, paymentRecordedAt: at, paymentRecordedByName: user.name } });
    await writeAudit({ action: "ORDER_PAYMENT_RECORDED", outcome: "OK", userId: actor.userId, metadata: { orderId: order.id, number: order.number, paymentMethod: raw } }, tx);
  },

  // Instalação cancelada: a encomenda por pagar também. Uma já paga fica como está (a administração trata da devolução).
  async cancelWithInstallation(tx: Tx, installationId: number, at: Date) {
    await tx.order.updateMany({ where: { installationId, paidAt: null, cancelledAt: null }, data: { cancelledAt: at } });
  },
  async reactivateWithInstallation(tx: Tx, installationId: number) {
    // Só a que foi cancelada com a instalação (sem motivo próprio); se entretanto foi eliminada da lista, volta.
    await tx.order.updateMany({ where: { installationId, paidAt: null, cancelReason: null }, data: { cancelledAt: null, deletedAt: null } });
  },

  // Cliente: envia (ou substitui) o comprovativo enquanto a encomenda não está paga.
  async uploadProof(userId: number, orderId: number, body: unknown, method: unknown, at = new Date()) {
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AdminError(400, "PROOF_REQUIRED", "Envie uma imagem (JPEG, PNG ou WebP) ou um PDF.");
    if (body.length > MAX_PROOF_BYTES) throw new AdminError(413, "PROOF_TOO_LARGE", "O ficheiro é demasiado grande (máximo 5 MB).");
    const mime = proofMime(body);
    if (!mime) throw new AdminError(400, "PROOF_INVALID", "O ficheiro não é uma imagem JPEG, PNG ou WebP nem um PDF.");
    await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id: orderId } });
      if (!order || order.customerUserId !== userId) throw new AdminError(404, "ORDER_NOT_FOUND", "Encomenda não encontrada.");
      const paymentMethod = order.paymentMethod ?? (isMethod(method) ? method : null);
      if (!paymentMethod) throw new AdminError(400, "PAYMENT_REQUIRED", "Indique o meio de pagamento.");
      // A condição no update impede trocar o ficheiro no momento em que a administração confirma.
      const open = await tx.order.updateMany({ where: { id: orderId, paidAt: null, cancelledAt: null }, data: { paymentMethod } });
      if (open.count !== 1) throw new AdminError(409, "ORDER_CLOSED", "Esta encomenda já está paga ou foi cancelada.");
      const data = { data: new Uint8Array(body), mime, uploadedAt: at };
      await tx.paymentProof.upsert({ where: { orderId }, create: { orderId, ...data }, update: data });
      await writeAudit({ action: "PAYMENT_PROOF_UPLOADED", outcome: "OK", userId, metadata: { orderId, number: order.number, bytes: body.length, mime } }, tx);
    });
  },

  async proof(orderId: number) {
    const p = await prisma.paymentProof.findUnique({ where: { orderId } });
    return p ? { data: Buffer.from(p.data), mime: p.mime } : null;
  },

  // Administração: o dinheiro chegou. Fica paga, emite o comprovativo assinado e envia-o ao cliente com conta.
  async confirmPayment(actor: { userId: number }, orderId: number, rawMethod: unknown, at = new Date()) {
    const { order, receipt } = await prisma.$transaction(async (tx) => {
      const current = await tx.order.findUnique({ where: { id: orderId } });
      if (!current) throw new AdminError(404, "ORDER_NOT_FOUND", "Encomenda não encontrada.");
      const paymentMethod = isMethod(rawMethod) ? rawMethod : current.paymentMethod;
      if (!paymentMethod) throw new AdminError(400, "PAYMENT_REQUIRED", "Indique o meio de pagamento.");
      const done = await tx.order.updateMany({ where: { id: orderId, paidAt: null, cancelledAt: null }, data: { paidAt: at, paymentMethod } });
      if (done.count !== 1) throw new AdminError(409, "ORDER_CLOSED", "Esta encomenda já está paga ou foi cancelada.");
      if (current.subscriptionId) await subscriptions.renewPaid(tx, current.subscriptionId, at);
      const device = current.deviceSerials[0]
        ? await tx.device.findUnique({ where: { serial: current.deviceSerials[0] }, select: { id: true, serial: true } }) : null;
      const issued = await issueDocument(tx, {
        kind: "ORDER_RECEIPT", deviceId: device?.id ?? null, userId: current.customerUserId, orderId, now: at,
        payload: {
          orderNumber: current.number, customerName: current.customerName, items: current.items, totalCents: current.totalCents, currency: "EUR",
          deviceSerials: current.deviceSerials, deviceSerial: device?.serial ?? null,
          paymentMethod, paidAt: at.toISOString(), invoiceReference: current.invoiceReference,
          notAnInvoice: "Este documento não serve de fatura.",
        },
      });
      await writeAudit({ action: "ORDER_PAID", outcome: "OK", userId: actor.userId, metadata: { orderId, number: current.number, paymentMethod, receipt: issued.number } }, tx);
      return { order: current, receipt: issued };
    });
    // O pagamento já está gravado: uma falha do email não o desfaz.
    let email: "QUEUED" | "NO_ACCOUNT" | "FAILED" = "NO_ACCOUNT";
    if (order.customerUserId) {
      try {
        const r = await customerDocuments.emailDocuments(order.customerUserId, [receipt.id], "Pagamento confirmado pela SentriX",
          "Recebemos o seu pagamento. Segue o comprovativo (não serve de fatura: a fatura é emitida em separado).");
        email = r === "QUEUED" ? "QUEUED" : "NO_ACCOUNT";
      } catch (error) {
        console.error("[SentriX Encomendas] email do pagamento:", error instanceof Error ? error.message : "desconhecido");
        email = "FAILED";
      }
    }
    return { receipt: { number: receipt.number, token: receipt.token }, email };
  },
};
