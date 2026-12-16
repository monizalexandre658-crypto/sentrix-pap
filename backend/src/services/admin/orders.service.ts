// Encomendas (Fase C do circuito sem papel).
//
// A administração regista a venda (cliente, artigos, pagamento, séries dos dispositivos). O SentriX emite logo um
// COMPROVATIVO DE ENCOMENDA assinado e verificável, com a menção "não serve de fatura", e envia-o ao cliente.
// A FATURA é emitida fora, num programa certificado pela Autoridade Tributária (ou no Portal das Finanças): o SentriX
// só guarda a sua referência. Assim o SentriX nunca se apresenta como programa de faturação.
import { prisma } from "../../lib/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { SERIAL_REGEX } from "../../lib/claim-code";
import { writeAudit } from "../audit.service";
import { OutboxService } from "../outbox.service";
import { customerDocuments } from "../documents/customer-documents.service";
import { issueDocument } from "../documents/signed-documents.service";
import { AdminError, PAGE_SIZE } from "./admin.service";

interface Actor { userId: number }

export const PAYMENT_METHODS = ["MB WAY", "Multibanco", "Transferência bancária"] as const;
const MAX_ITEMS = 10;
const MAX_UNIT_CENTS = 10_000_000;

export interface OrderItem { description: string; quantity: number; unitCents: number }

function text(raw: unknown, field: string, min: number, max: number, required = true): string | null {
  const t = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!t) {
    if (required) throw new AdminError(400, "FIELD_REQUIRED", `${field} é obrigatório.`);
    return null;
  }
  if (t.length < min || t.length > max) throw new AdminError(400, "FIELD_INVALID", `${field}: entre ${min} e ${max} caracteres.`);
  return t;
}

export function parseItems(raw: unknown): { items: OrderItem[]; totalCents: number } {
  if (!Array.isArray(raw) || raw.length === 0) throw new AdminError(400, "FIELD_REQUIRED", "Acrescente pelo menos um artigo.");
  if (raw.length > MAX_ITEMS) throw new AdminError(400, "FIELD_INVALID", `No máximo ${MAX_ITEMS} artigos.`);
  const items = raw.map((entry, index) => {
    const e = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const description = text(e.description, `Artigo ${index + 1}`, 2, 120)!;
    const quantity = Number(e.quantity);
    const unitCents = Number(e.unitCents);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) throw new AdminError(400, "FIELD_INVALID", `Artigo ${index + 1}: quantidade entre 1 e 99.`);
    if (!Number.isInteger(unitCents) || unitCents < 0 || unitCents > MAX_UNIT_CENTS) throw new AdminError(400, "FIELD_INVALID", `Artigo ${index + 1}: preço inválido.`);
    return { description, quantity, unitCents };
  });
  return { items, totalCents: items.reduce((sum, i) => sum + i.quantity * i.unitCents, 0) };
}

function view(o: Prisma.OrderGetPayload<object>, receipt?: { number: string; token: string } | null) {
  return {
    id: o.id, number: o.number, customerName: o.customerName, customerEmail: o.customerEmail, customerPhone: o.customerPhone,
    hasAccount: o.customerUserId !== null, items: o.items as unknown as OrderItem[], totalCents: o.totalCents,
    deviceSerials: o.deviceSerials, paymentMethod: o.paymentMethod, paidAt: o.paidAt,
    invoiceReference: o.invoiceReference, invoiceIssuedAt: o.invoiceIssuedAt, notes: o.notes,
    createdByName: o.createdByName, createdAt: o.createdAt,
    installationId: o.installationId, paymentRecordedAt: o.paymentRecordedAt, paymentRecordedByName: o.paymentRecordedByName,
    cancelledAt: o.cancelledAt, cancelReason: o.cancelReason, cancelledByName: o.cancelledByName,
    receipt: receipt ?? null,
  };
}

export function createOrdersService(deps: { outbox?: Pick<OutboxService, "enqueue"> } = {}) {
  return {
    async list(query: { q?: unknown; page?: unknown }) {
      const n = Number(query.page);
      const page = Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
      const q = typeof query.q === "string" ? query.q.trim().slice(0, 60) : "";
      const where: Prisma.OrderWhereInput = q
        ? { deletedAt: null, OR: [{ number: { contains: q, mode: "insensitive" } }, { customerName: { contains: q, mode: "insensitive" } }, { customerEmail: { contains: q, mode: "insensitive" } }, { invoiceReference: { contains: q, mode: "insensitive" } }] }
        : { deletedAt: null };
      const [total, rows] = await Promise.all([
        prisma.order.count({ where }),
        prisma.order.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
      ]);
      return { page, pageSize: PAGE_SIZE, total, items: rows.map((o) => view(o)) };
    },

    async detail(id: number) {
      const o = await prisma.order.findUnique({ where: { id } });
      if (!o || o.deletedAt) throw new AdminError(404, "ORDER_NOT_FOUND", "Encomenda não encontrada.");
      const receipt = await prisma.signedDocument.findFirst({ where: { orderId: id, kind: "ORDER_RECEIPT" }, orderBy: { id: "desc" }, select: { id: true, number: true, token: true } });
      const proof = await prisma.paymentProof.findUnique({ where: { orderId: id }, select: { mime: true, uploadedAt: true } });
      return { ...view(o, receipt), proof };
    },

    async create(actor: Actor, input: Record<string, unknown>) {
      const { items, totalCents } = parseItems(input.items);
      const customerEmail = text(input.customerEmail, "Email", 5, 120, false)?.toLowerCase() ?? null;
      if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customerEmail)) throw new AdminError(400, "FIELD_INVALID", "Email inválido.");
      let customerName = text(input.customerName, "Nome do cliente", 2, 80, false);
      const customerPhone = text(input.customerPhone, "Telefone", 9, 20, false);
      if (customerPhone && !/^\+?[0-9 ]{9,20}$/.test(customerPhone)) throw new AdminError(400, "FIELD_INVALID", "Telefone inválido.");
      const paymentMethod = input.paymentMethod === undefined || input.paymentMethod === null || input.paymentMethod === ""
        ? null : String(input.paymentMethod);
      if (paymentMethod && !(PAYMENT_METHODS as readonly string[]).includes(paymentMethod)) throw new AdminError(400, "FIELD_INVALID", "Meio de pagamento inválido.");
      const paid = input.paid === true;
      if (paid && !paymentMethod) throw new AdminError(400, "FIELD_REQUIRED", "Indique o meio de pagamento.");
      const notes = text(input.notes, "Notas", 0, 1000, false);
      const rawSerials = Array.isArray(input.deviceSerials) ? input.deviceSerials : [];
      const deviceSerials = [...new Set(rawSerials.map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
      if (deviceSerials.length > 20 || deviceSerials.some((s) => !SERIAL_REGEX.test(s))) throw new AdminError(400, "INVALID_SERIAL", "Série de dispositivo inválida.");
      if (!customerName && !customerEmail) throw new AdminError(400, "FIELD_REQUIRED", "Indique o cliente (email da conta ou nome).");

      const result = await prisma.$transaction(async (tx) => {
        const devices = deviceSerials.length
          ? await tx.device.findMany({ where: { serial: { in: deviceSerials } }, select: { id: true, serial: true } })
          : [];
        const missing = deviceSerials.filter((s) => !devices.some((d) => d.serial === s));
        if (missing.length) throw new AdminError(404, "DEVICE_NOT_FOUND", `Dispositivo inexistente: ${missing.join(", ")}.`);

        let customerUserId: number | null = null;
        if (customerEmail) {
          const account = await tx.user.findUnique({ where: { email: customerEmail }, select: { id: true, name: true, role: true } });
          if (account && account.role === "USER") {
            customerUserId = account.id;
            customerName = customerName ?? account.name;
          }
        }
        if (!customerName) throw new AdminError(400, "FIELD_REQUIRED", "Nome do cliente é obrigatório.");
        const admin = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } });
        const now = new Date();
        const created = await tx.order.create({
          data: {
            number: `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            customerUserId, customerName, customerEmail, customerPhone,
            items: items as unknown as Prisma.InputJsonValue, totalCents, deviceSerials,
            paymentMethod, paidAt: paid ? now : null, notes,
            createdById: actor.userId, createdByName: admin.name,
          },
        });
        const number = `ENC-${now.getUTCFullYear()}-${String(created.id).padStart(6, "0")}`;
        const order = await tx.order.update({ where: { id: created.id }, data: { number } });

        // Comprovativo assinado. Encadeado no processo digital do primeiro dispositivo (se houver).
        const receipt = await issueDocument(tx, {
          kind: "ORDER_RECEIPT", deviceId: devices[0]?.id ?? null, userId: customerUserId, orderId: order.id, now,
          payload: {
            orderNumber: number, customerName, items, totalCents, currency: "EUR",
            deviceSerials, deviceSerial: devices[0]?.serial ?? null,
            paymentMethod, paidAt: paid ? now.toISOString() : null,
            invoiceReference: null,
            notAnInvoice: "Este documento não serve de fatura.",
          },
        });
        await writeAudit({ action: "ORDER_CREATED", outcome: "OK", userId: actor.userId, metadata: { orderId: order.id, number, receipt: receipt.number, totalCents } }, tx);
        return { order, receipt };
      });

      // O comprovativo segue por email ao cliente com conta (fica também em Documentos na app).
      let email: "QUEUED" | "NO_ACCOUNT" | "FAILED" = "NO_ACCOUNT";
      if (result.order.customerUserId) {
        try {
          email = (await customerDocuments.emailDocuments(result.order.customerUserId, [result.receipt.id], "Comprovativo da sua encomenda SentriX",
            "Obrigado pela sua encomenda. Segue o comprovativo (não serve de fatura: a fatura é emitida em separado).", deps.outbox)) === "QUEUED" ? "QUEUED" : "NO_ACCOUNT";
        } catch (error) {
          console.error("[SentriX Encomendas] email do comprovativo:", error instanceof Error ? error.message : "desconhecido");
          email = "FAILED";
        }
      }
      return { id: result.order.id, number: result.order.number, receipt: { number: result.receipt.number, token: result.receipt.token }, email };
    },

    // Cancelar (só por pagar; uma paga implica devolução e nota de crédito, que se tratam fora). Com a instalação ainda
    // aberta cancela-se a instalação, que leva a encomenda: senão o técnico ia montar sem nada a cobrar.
    async cancel(actor: Actor, id: number, rawReason: unknown) {
      const reason = text(rawReason, "Motivo", 3, 300)!;
      await prisma.$transaction(async (tx) => {
        const order = await tx.order.findUnique({ where: { id }, include: { installation: { select: { number: true, status: true } } } });
        if (!order || order.deletedAt) throw new AdminError(404, "ORDER_NOT_FOUND", "Encomenda não encontrada.");
        if (order.paidAt) throw new AdminError(409, "ORDER_PAID", "Esta encomenda já está paga: a devolução trata-se fora do SentriX.");
        const inst = order.installation;
        if (inst && inst.status !== "COMPLETED" && inst.status !== "CANCELLED") {
          throw new AdminError(409, "INSTALLATION_OPEN", `Cancele a instalação ${inst.number}: a encomenda é cancelada com ela.`);
        }
        const admin = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } });
        const done = await tx.order.updateMany({
          where: { id, paidAt: null, cancelledAt: null }, data: { cancelledAt: new Date(), cancelReason: reason, cancelledByName: admin.name },
        });
        if (done.count !== 1) throw new AdminError(409, "ORDER_CLOSED", "Esta encomenda já está paga ou foi cancelada.");
        // Renovação cancelada: o cliente não quer renovar, acabam os avisos.
        if (order.subscriptionId) await tx.subscription.update({ where: { id: order.subscriptionId }, data: { cancelledAt: new Date() } });
        // O comprovativo já emitido deixa de valer: a página de verificação passa a dizê-lo.
        await tx.signedDocument.updateMany({ where: { orderId: id, kind: "ORDER_RECEIPT", revokedAt: null }, data: { revokedAt: new Date() } });
        await writeAudit({ action: "ORDER_CANCELLED", outcome: "OK", userId: actor.userId, metadata: { orderId: id, number: order.number, reason } }, tx);
      });
    },

    // Eliminar: sai da lista, mas o registo e a auditoria ficam. Só canceladas e sem fatura.
    async remove(actor: Actor, id: number) {
      await prisma.$transaction(async (tx) => {
        const order = await tx.order.findUnique({ where: { id } });
        if (!order || order.deletedAt) throw new AdminError(404, "ORDER_NOT_FOUND", "Encomenda não encontrada.");
        if (!order.cancelledAt || order.paidAt) throw new AdminError(409, "ORDER_ACTIVE", "Só se eliminam encomendas canceladas.");
        if (order.invoiceReference) throw new AdminError(409, "ORDER_INVOICED", "Esta encomenda tem fatura: tem de ficar no histórico.");
        await tx.order.update({ where: { id }, data: { deletedAt: new Date() } });
        await writeAudit({ action: "ORDER_DELETED", outcome: "OK", userId: actor.userId, metadata: { orderId: id, number: order.number } }, tx);
      });
    },

    // Referência da fatura emitida no programa certificado (ou no Portal das Finanças).
    async setInvoiceReference(actor: Actor, id: number, raw: unknown) {
      const reference = text(raw, "Referência da fatura", 3, 60)!;
      const order = await prisma.order.findUnique({ where: { id } });
      if (!order) throw new AdminError(404, "ORDER_NOT_FOUND", "Encomenda não encontrada.");
      await prisma.order.update({ where: { id }, data: { invoiceReference: reference, invoiceIssuedAt: new Date() } });
      await writeAudit({ action: "ORDER_INVOICE_REFERENCE", outcome: "OK", userId: actor.userId, metadata: { orderId: id, reference } });
    },
  };
}

export const ordersService = createOrdersService();
