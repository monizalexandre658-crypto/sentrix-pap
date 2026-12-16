import { prisma } from "../../lib/prisma";
import { Prisma } from "../../generated/prisma/client";
import { SERIAL_REGEX } from "../../lib/claim-code";
import { writeAudit } from "../audit.service";
import { AdminError, PAGE_SIZE } from "./admin.service";
import { diagnosticsService } from "./diagnostics.service";
import { renderInstallationCertificate } from "../../lib/installation-certificate-pdf";
import { OPEN_STATUSES } from "./installation-tasks.service";
import { publicAppOrigin } from "../report/theft-share.service";
import { createHash } from "node:crypto";
import { bookingOrders } from "./booking-orders.service";

// Instalações (F6): o instalador abre a instalação (dispositivo + carro), faz a lista de verificação, corre o
// teste final (contacto real do dispositivo) e conclui com o PIN; depois há certificado em PDF.
// O instalador só vê as suas; o administrador vê todas.

export const CHECKLIST_ITEMS = ["power", "gnssAntenna", "lteAntenna", "tamper", "fixing"] as const;
export type ChecklistItem = (typeof CHECKLIST_ITEMS)[number];
export const CHECKLIST_LABEL: Record<ChecklistItem, string> = {
  power: "Alimentação ligada (12/24 V e massa)",
  gnssAntenna: "Antena GNSS com vista para o céu",
  lteAntenna: "Antena LTE ligada",
  tamper: "Interruptor de abertura da caixa montado",
  fixing: "Dispositivo fixo e escondido",
};

const TEST_CONTACT_MS = 10 * 60_000;     // contacto real do dispositivo nos últimos 10 min
const TEST_VALID_MS = 30 * 60_000;       // o teste aprovado vale 30 min para concluir
const REQUIRED_OK = ["supply", "registered", "signal"] as const; // não podem estar em Falha

interface Actor { userId: number; role: "ADMIN" | "INSTALLER" }

function text(raw: unknown, field: string, min: number, max: number, required = true): string | null {
  const t = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!t) {
    if (required) throw new AdminError(400, "FIELD_REQUIRED", `${field} é obrigatório.`);
    return null;
  }
  if (t.length < min || t.length > max) throw new AdminError(400, "FIELD_INVALID", `${field}: entre ${min} e ${max} caracteres.`);
  return t;
}

// Assinatura do cliente (desenhada no telemóvel do técnico): PNG em data URL, confirmado pelos primeiros bytes.
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SIGNATURE_MAX_BYTES = 60_000;
export function signaturePng(raw: unknown): Buffer {
  const m = typeof raw === "string" ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(raw) : null;
  if (!m) throw new AdminError(400, "SIGNATURE_REQUIRED", "Falta a assinatura do cliente.");
  const png = Buffer.from(m[1], "base64");
  if (png.length < 60 || png.length > SIGNATURE_MAX_BYTES || !png.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new AdminError(400, "SIGNATURE_INVALID", "A assinatura não é válida. Peça ao cliente para assinar de novo.");
  }
  return png;
}
export function signatureHash(png: Buffer): string {
  return createHash("sha256").update(png).digest("hex");
}

function numberFor(id: number, at: Date): string {
  return `INST-${at.getUTCFullYear()}-${String(id).padStart(6, "0")}`;
}

// O instalador só mexe nas suas; o administrador em todas.
async function loadFor(actor: Actor, id: number, tx: Prisma.TransactionClient | typeof prisma = prisma) {
  const inst = await tx.installation.findUnique({ where: { id } });
  if (!inst || (actor.role === "INSTALLER" && inst.installerId !== actor.userId)) {
    throw new AdminError(404, "INSTALLATION_NOT_FOUND", "Instalação não encontrada.");
  }
  return inst;
}

// vehicleId do dispositivo: só para saber se o cliente já o associou a um veículo (o id não sai daqui).
const DEVICE_SELECT = { id: true, serial: true, vehicleId: true } as const;

// O instalador só vê a morada exata e os contactos do cliente enquanto a tarefa está aberta (RGPD: o mínimo
// necessário, pelo tempo necessário). A administração vê sempre.
function view(i: Prisma.InstallationGetPayload<{ include: { device: { select: typeof DEVICE_SELECT } } }>, actor?: Actor) {
  const showContacts = !actor || actor.role === "ADMIN" || (OPEN_STATUSES as readonly string[]).includes(i.status);
  return {
    id: i.id, number: i.number, status: i.status,
    // associated: o cliente já leu o QR do cartão na app. Sem isso o dispositivo não pode comunicar com o
    // servidor (a telemetria recusa dispositivos sem veículo) e o teste final nunca passa.
    device: { id: i.device.id, serial: i.device.serial, associated: i.device.vehicleId !== null },
    vehicleId: i.vehicleId,
    plate: i.plate, brand: i.brand, model: i.model, mountLocation: i.mountLocation, notes: i.notes,
    installerId: i.installerId, installerName: i.installerName,
    checklist: (i.checklist ?? {}) as Partial<Record<ChecklistItem, boolean>>,
    testAt: i.testAt, testPassed: i.testPassed, testResult: i.testResult,
    startedAt: i.startedAt, completedAt: i.completedAt, cancelledAt: i.cancelledAt,
    task: i.assignedAt
      ? {
          assignedAt: i.assignedAt, assignedByName: i.assignedByName,
          scheduledStart: i.scheduledStart, scheduledEnd: i.scheduledEnd,
          locality: i.locality, taskNotes: i.taskNotes,
          respondedAt: i.respondedAt, declineReason: i.declineReason, installerNotifiedAt: i.installerNotifiedAt,
          declined: i.status === "ASSIGNED" && i.installerId === null,
          customerName: i.customerName,
          hasAccount: i.customerUserId !== null,
          customerPhone: showContacts ? i.customerPhone : null,
          customerEmail: showContacts ? i.customerEmail : null,
          address: showContacts ? i.address : null,
          postalCode: showContacts ? i.postalCode : null,
          latitude: showContacts ? i.latitude : null,
          longitude: showContacts ? i.longitude : null,
          contactsHidden: !showContacts,
        }
      : null,
  };
}

// Certificado assinado (emitido quando o cliente confirmou na app), para o QR de verificação e as confirmações.
export async function signedCertificate(installationId: number) {
  const signed = await prisma.signedDocument.findFirst({
    where: { installationId, kind: "INSTALLATION_CERTIFICATE", revokedAt: null },
    orderBy: { id: "desc" },
  });
  if (!signed) return null;
  const p = signed.payload as { customerAcceptedAt?: string; acceptancePosition?: { latitude: number; longitude: number; at: string } | null };
  return {
    number: signed.number,
    verifyUrl: `${publicAppOrigin()}/documento/${signed.token}`,
    payloadHash: signed.payloadHash,
    acceptedAt: new Date(p.customerAcceptedAt ?? signed.createdAt),
    position: p.acceptancePosition ?? null,
  };
}

// PDF do certificado de uma instalação concluída (instalador, administração e cliente usam o mesmo).
export async function renderCertificateFor(installationId: number) {
  const inst = await prisma.installation.findUniqueOrThrow({ where: { id: installationId } });
  if (inst.status !== "COMPLETED" || !inst.completedAt || !inst.testAt) {
    throw new AdminError(409, "NOT_COMPLETED", "O certificado só existe para instalações concluídas.");
  }
  const device = await prisma.device.findUniqueOrThrow({ where: { id: inst.deviceId }, select: { serial: true } });
  const checklist = (inst.checklist ?? {}) as Partial<Record<ChecklistItem, boolean>>;
  const result = (inst.testResult ?? {}) as { checks?: Array<{ id: string; label: string; status: string; value: string | null }> };
  const keyChecks = (result.checks ?? []).filter((c) => ["contact", "supply", "registered", "signal", "gnss", "storage"].includes(c.id));
  const signature = await prisma.installationSignature.findUnique({ where: { installationId } });
  return renderInstallationCertificate({
    number: inst.number, completedAt: inst.completedAt, installerName: inst.installerName,
    device: { serial: device.serial }, vehicle: { plate: inst.plate, brand: inst.brand, model: inst.model },
    mountLocation: inst.mountLocation, notes: inst.notes,
    installationAddress: [inst.address, inst.postalCode, inst.locality].filter(Boolean).join(", ") || null,
    checklist: CHECKLIST_ITEMS.map((k) => ({ label: CHECKLIST_LABEL[k], done: checklist[k] === true })),
    test: { at: inst.testAt, passed: inst.testPassed === true, checks: keyChecks },
    signed: await signedCertificate(inst.id),
    customerSignature: signature ? { png: Buffer.from(signature.data), signerName: signature.signerName, signedAt: signature.signedAt } : null,
  });
}

// Reativar (só o instalador, por precaução): a instalação que ele próprio cancelou, até 7 dias depois, e se o
// dispositivo não seguiu entretanto noutra instalação. A administração não reativa: abre uma tarefa nova.
const REACTIVATE_MS = 7 * 24 * 3_600_000;

async function lastCancelAudit(installationId: number) {
  return prisma.auditLog.findFirst({
    where: { action: "INSTALLATION_CANCELLED", metadata: { path: ["installationId"], equals: installationId } },
    orderBy: { id: "desc" },
  });
}

// Porque não se pode reativar (null = pode).
async function reactivateBlock(
  inst: { id: number; deviceId: number; installerId: number | null; cancelledAt: Date | null; startedAt: Date },
  cancelledBy: number | null, actor: Actor, now: Date, tx: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<string | null> {
  if (actor.role !== "INSTALLER" || inst.installerId !== actor.userId) return "Só o instalador da instalação a pode reativar.";
  if (cancelledBy !== actor.userId) return "Esta instalação foi cancelada pela administração: só ela a pode retomar (com uma tarefa nova).";
  if (!inst.cancelledAt || now.getTime() - inst.cancelledAt.getTime() > REACTIVATE_MS) return "Só se reativa até 7 dias depois do cancelamento.";
  const other = await tx.installation.findFirst({
    where: {
      deviceId: inst.deviceId, id: { not: inst.id },
      OR: [{ status: { in: [...OPEN_STATUSES] } }, { status: "COMPLETED", startedAt: { gt: inst.startedAt } }],
    },
    select: { number: true },
  });
  return other ? `O dispositivo já seguiu noutra instalação (${other.number}).` : null;
}

// Motivo, data e quem cancelou (do registo de auditoria; o motivo também ficou nas notas).
async function cancellationOf(
  i: { id: number; deviceId: number; installerId: number | null; cancelledAt: Date | null; startedAt: Date; notes: string | null },
  actor: Actor | undefined, now: Date,
) {
  const audit = await lastCancelAudit(i.id);
  const meta = (audit?.metadata ?? {}) as { reason?: unknown };
  const fromNotes = (i.notes ?? "").split("\n").reverse().find((l) => l.startsWith("Cancelada: "))?.slice("Cancelada: ".length) ?? null;
  const reason = typeof meta.reason === "string" ? meta.reason : fromNotes;
  const by = audit?.userId ? await prisma.user.findUnique({ where: { id: audit.userId }, select: { name: true, role: true } }) : null;
  const block = actor ? await reactivateBlock(i, audit?.userId ?? null, actor, now) : "—";
  return {
    reason, at: i.cancelledAt,
    byName: by?.name ?? null,
    byRole: by ? (by.role === "INSTALLER" ? "INSTALLER" : "ADMIN") : null,
    canReactivate: block === null,
  };
}

export const installationsService = {
  async list(actor: Actor, query: { status?: unknown; page?: unknown; q?: unknown }) {
    const n = Number(query.page);
    const page = Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
    const where: Prisma.InstallationWhereInput = {};
    if (actor.role === "INSTALLER") where.installerId = actor.userId;
    if (query.status === "IN_PROGRESS" || query.status === "COMPLETED" || query.status === "CANCELLED") where.status = query.status;
    // Tarefas por começar (atribuídas ou aceites); "Recusadas": atribuídas que ficaram sem instalador.
    if (query.status === "TASKS") where.status = { in: ["ASSIGNED", "ACCEPTED"] };
    if (query.status === "DECLINED") { where.status = "ASSIGNED"; where.installerId = null; }
    const q = typeof query.q === "string" ? query.q.trim().slice(0, 60) : "";
    if (q) where.OR = [{ number: { contains: q, mode: "insensitive" } }, { plate: { contains: q, mode: "insensitive" } }, { device: { serial: { contains: q, mode: "insensitive" } } }];
    const [total, rows] = await Promise.all([
      prisma.installation.count({ where }),
      prisma.installation.findMany({
        where, orderBy: { startedAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
        include: { device: { select: DEVICE_SELECT } },
      }),
    ]);
    return { page, pageSize: PAGE_SIZE, total, items: rows.map((row) => view(row, actor)) };
  },

  async detail(actor: Actor, id: number, now = new Date()) {
    await loadFor(actor, id);
    const i = await prisma.installation.findUniqueOrThrow({ where: { id }, include: { device: { select: DEVICE_SELECT } } });
    const signature = await prisma.installationSignature.findUnique({ where: { installationId: id }, select: { signerName: true, signedAt: true } });
    return {
      ...view(i, actor),
      cancellation: i.status === "CANCELLED" ? await cancellationOf(i, actor, now) : null,
      customerSignature: signature,
      payment: await bookingOrders.forInstallation(id),
    };
  },

  // 1) Abrir: dispositivo pela série + dados do carro e do local de montagem.
  async start(actor: Actor, input: Record<string, unknown>) {
    const serial = typeof input.serial === "string" ? input.serial.trim().toUpperCase() : "";
    if (!SERIAL_REGEX.test(serial)) throw new AdminError(400, "INVALID_SERIAL", "Número de série inválido.");
    const plate = text(input.plate, "Matrícula", 4, 16)!.toUpperCase();
    const brand = text(input.brand, "Marca", 2, 40)!;
    const model = text(input.model, "Modelo", 1, 60)!;
    const mountLocation = text(input.mountLocation, "Local de montagem", 3, 120)!;
    const notes = text(input.notes, "Notas", 0, 1000, false);

    return prisma.$transaction(async (tx) => {
      const device = await tx.device.findUnique({ where: { serial }, select: { id: true, serial: true, vehicleId: true } });
      if (!device) throw new AdminError(404, "DEVICE_NOT_FOUND", "Não existe nenhum dispositivo com essa série.");
      const open = await tx.installation.findFirst({
        where: { deviceId: device.id, status: { in: [...OPEN_STATUSES] } }, select: { number: true, status: true, installerId: true },
      });
      if (open) {
        // Há uma tarefa da administração para este dispositivo: segue-se por ela (já tem o cliente e a morada).
        if (open.status !== "IN_PROGRESS" && open.installerId === actor.userId) {
          throw new AdminError(409, "TASK_EXISTS", `Este dispositivo tem a tarefa ${open.number} atribuída a si: abra-a em "Atribuídas".`);
        }
        throw new AdminError(409, "INSTALLATION_OPEN", `Este dispositivo já tem uma instalação aberta (${open.number}).`);
      }
      const installer = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } });

      const created = await tx.installation.create({
        data: {
          number: `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          deviceId: device.id, vehicleId: device.vehicleId, plate, brand, model, mountLocation, notes,
          installerId: actor.userId, installerName: installer.name,
        },
      });
      const number = numberFor(created.id, created.startedAt);
      await tx.installation.update({ where: { id: created.id }, data: { number } });
      await writeAudit({ action: "INSTALLATION_STARTED", outcome: "OK", userId: actor.userId, deviceId: device.id, metadata: { installationId: created.id, number, plate } }, tx);
      return { id: created.id, number };
    });
  },

  // 2) Lista de verificação da montagem.
  async checklist(actor: Actor, id: number, raw: unknown) {
    const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const checklist: Partial<Record<ChecklistItem, boolean>> = {};
    for (const k of CHECKLIST_ITEMS) if (typeof src[k] === "boolean") checklist[k] = src[k] as boolean;
    const inst = await loadFor(actor, id);
    if (inst.status !== "IN_PROGRESS") throw new AdminError(409, "INSTALLATION_CLOSED", "A instalação já não está em curso.");
    await prisma.installation.update({ where: { id }, data: { checklist } });
    return { checklist };
  },

  // 3) Teste final: contacto real do dispositivo nos últimos 10 min e sem falhas de alimentação, rede ou sinal.
  async test(actor: Actor, id: number, now = new Date()) {
    const inst = await loadFor(actor, id);
    if (inst.status !== "IN_PROGRESS") throw new AdminError(409, "INSTALLATION_CLOSED", "A instalação já não está em curso.");
    const device = await prisma.device.findUniqueOrThrow({ where: { id: inst.deviceId }, select: { lastContactAt: true, vehicleId: true } });
    const diag = await diagnosticsService.forDevice(inst.deviceId, now);

    const contactOk = Boolean(device.lastContactAt && now.getTime() - device.lastContactAt.getTime() <= TEST_CONTACT_MS);
    const failing = diag.checks.filter((c) => (REQUIRED_OK as readonly string[]).includes(c.id) && c.status === "FAIL");
    const checklist = (inst.checklist ?? {}) as Partial<Record<ChecklistItem, boolean>>;
    const checklistOk = CHECKLIST_ITEMS.every((k) => checklist[k] === true);
    const passed = contactOk && failing.length === 0 && checklistOk;

    const reasons: string[] = [];
    if (!checklistOk) reasons.push("Falta confirmar a lista de verificação da montagem.");
    if (!contactOk) {
      reasons.push(
        device.vehicleId === null
          // Causa mais comum e que o instalador não vê: o dispositivo tenta comunicar mas é recusado.
          ? "O dispositivo ainda não está associado a nenhum veículo, por isso o servidor não aceita a sua comunicação. Peça ao cliente para ler o QR do cartão na app SentriX e repita o teste."
          : device.lastContactAt ? "O dispositivo não comunicou nos últimos 10 minutos." : "O dispositivo ainda não comunicou com o servidor.",
      );
    }
    for (const f of failing) reasons.push(`${f.label}: ${f.detail}`);

    const result = { passed, reasons, overall: diag.overall, checks: diag.checks, lastContactAt: device.lastContactAt };
    await prisma.installation.update({
      where: { id },
      data: { testAt: now, testPassed: passed, testResult: JSON.parse(JSON.stringify(result)) },
    });
    await writeAudit({ action: "INSTALLATION_TESTED", outcome: passed ? "PASSED" : "FAILED", userId: actor.userId, deviceId: inst.deviceId, metadata: { installationId: id } });
    return result;
  },

  // 4) Concluir: só com o teste final aprovado há menos de 30 min e com a assinatura do cliente, feita com o dedo
  // no telemóvel do técnico (nome de quem assina + imagem PNG). Vai para o certificado.
  async complete(actor: Actor, id: number, input: Record<string, unknown> = {}, now = new Date()) {
    const signerName = text(input.signerName, "Nome de quem assina", 2, 120)!;
    const png = signaturePng(input.signature);
    return prisma.$transaction(async (tx) => {
      const inst = await loadFor(actor, id, tx);
      if (inst.status !== "IN_PROGRESS") throw new AdminError(409, "INSTALLATION_CLOSED", "A instalação já não está em curso.");
      if (!inst.testPassed || !inst.testAt || now.getTime() - inst.testAt.getTime() > TEST_VALID_MS) {
        throw new AdminError(409, "TEST_REQUIRED", "Faça o teste final (e aprove-o) antes de concluir. O teste vale 30 minutos.");
      }
      const done = await tx.installation.updateMany({ where: { id, status: "IN_PROGRESS" }, data: { status: "COMPLETED", completedAt: now } });
      if (done.count !== 1) throw new AdminError(409, "INSTALLATION_CLOSED", "A instalação mudou entretanto.");
      // Instalação de uma marcação online: como o cliente pagou (ou ficou por pagar).
      await bookingOrders.recordAtCompletion(tx, actor, id, input.paymentMethod, now);
      const signature = { data: new Uint8Array(png), signerName, signedAt: now };
      await tx.installationSignature.upsert({ where: { installationId: id }, create: { installationId: id, ...signature }, update: signature });
      await writeAudit({
        action: "INSTALLATION_COMPLETED", outcome: "OK", userId: actor.userId, deviceId: inst.deviceId,
        metadata: { installationId: id, number: inst.number, signedBy: signerName, signatureSha256: signatureHash(png) },
      }, tx);
      return { number: inst.number };
    });
  },

  // 5) Certificado em PDF (só de instalações concluídas).
  async certificate(actor: Actor, id: number) {
    const inst = await loadFor(actor, id);
    const pdf = await renderCertificateFor(inst.id);
    await writeAudit({ action: "INSTALLATION_CERTIFICATE", outcome: "OK", userId: actor.userId, deviceId: inst.deviceId, metadata: { installationId: id } });
    return { filename: `SentriX-certificado-${inst.number}.pdf`, pdf };
  },

  async cancel(actor: Actor, id: number, reasonRaw: unknown) {
    const reason = text(reasonRaw, "Motivo", 3, 300)!;
    return prisma.$transaction(async (tx) => {
      const inst = await loadFor(actor, id, tx);
      // A administração cancela também tarefas por começar; o instalador recusa-as (não as cancela).
      const cancellable = actor.role === "ADMIN" ? (OPEN_STATUSES as readonly string[]).includes(inst.status) : inst.status === "IN_PROGRESS";
      if (!cancellable) throw new AdminError(409, "INSTALLATION_CLOSED", "A instalação já não está em curso.");
      await tx.installation.update({
        where: { id },
        data: { status: "CANCELLED", cancelledAt: new Date(), notes: [inst.notes, `Cancelada: ${reason}`].filter(Boolean).join("\n") },
      });
      await bookingOrders.cancelWithInstallation(tx, id, new Date());
      await writeAudit({ action: "INSTALLATION_CANCELLED", outcome: "OK", userId: actor.userId, deviceId: inst.deviceId, metadata: { installationId: id, reason } }, tx);
    });
  },

  // Volta a "Em curso". A lista de verificação mantém-se; o teste final tem de ser repetido.
  async reactivate(actor: Actor, id: number, now = new Date()) {
    return prisma.$transaction(async (tx) => {
      const inst = await loadFor(actor, id, tx);
      if (inst.status !== "CANCELLED") throw new AdminError(409, "NOT_CANCELLED", "A instalação não está cancelada.");
      const audit = await tx.auditLog.findFirst({
        where: { action: "INSTALLATION_CANCELLED", metadata: { path: ["installationId"], equals: id } }, orderBy: { id: "desc" },
      });
      const block = await reactivateBlock(inst, audit?.userId ?? null, actor, now, tx);
      if (block) throw new AdminError(409, "CANNOT_REACTIVATE", block);
      const reason = (audit?.metadata as { reason?: unknown } | null)?.reason;
      // Tira das notas a linha que o cancelamento acrescentou (o histórico fica na auditoria), para não ir para o certificado.
      const lines = (inst.notes ?? "").split("\n");
      if (typeof reason === "string" && lines[lines.length - 1] === `Cancelada: ${reason}`) lines.pop();
      const done = await tx.installation.updateMany({
        where: { id, status: "CANCELLED" },
        data: {
          status: "IN_PROGRESS", cancelledAt: null, notes: lines.join("\n").trim() || null,
          testAt: null, testPassed: null, testResult: Prisma.DbNull,
        },
      });
      if (done.count !== 1) throw new AdminError(409, "INSTALLATION_CHANGED", "A instalação mudou entretanto.");
      await bookingOrders.reactivateWithInstallation(tx, id);
      await writeAudit({ action: "INSTALLATION_REACTIVATED", outcome: "OK", userId: actor.userId, deviceId: inst.deviceId, metadata: { installationId: id, number: inst.number } }, tx);
      return { number: inst.number };
    });
  },
};
