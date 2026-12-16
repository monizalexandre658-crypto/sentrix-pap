// Tarefas de instalação (Fase 0 do circuito sem papel): a administração cria a tarefa (dispositivo, cliente, morada,
// data) e atribui-a a um instalador, que recebe um email. O instalador aceita ou recusa (com motivo; volta à
// administração) e, no local, começa a instalação lendo o QR da caixa — prova de que tem o dispositivo certo.
// Daí em diante segue o fluxo normal (lista de verificação, teste final, concluir, certificado).
//
// Privacidade (RGPD): o email ao instalador leva só a data, a localidade, o carro e a série, mais o link do
// painel. A morada exata e os contactos do cliente só se veem no painel, com sessão iniciada, e só enquanto a
// tarefa está aberta.
import { prisma } from "../../lib/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { SERIAL_REGEX } from "../../lib/claim-code";
import { writeAudit } from "../audit.service";
import { OutboxService } from "../outbox.service";
import { publicAppOrigin } from "../report/theft-share.service";
import { AdminError } from "./admin.service";

interface Actor { userId: number; role: "ADMIN" | "INSTALLER" }

export const OPEN_STATUSES = ["ASSIGNED", "ACCEPTED", "IN_PROGRESS"] as const;
const MAX_WINDOW_MS = 12 * 3_600_000;
const PAST_TOLERANCE_MS = 24 * 3_600_000;

function text(raw: unknown, field: string, min: number, max: number, required = true): string | null {
  const t = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!t) {
    if (required) throw new AdminError(400, "FIELD_REQUIRED", `${field} é obrigatório.`);
    return null;
  }
  if (t.length < min || t.length > max) throw new AdminError(400, "FIELD_INVALID", `${field}: entre ${min} e ${max} caracteres.`);
  return t;
}

function optionalPhone(raw: unknown): string | null {
  const t = text(raw, "Telefone", 9, 20, false);
  if (t && !/^\+?[0-9 ]{9,20}$/.test(t)) throw new AdminError(400, "FIELD_INVALID", "Telefone inválido.");
  return t;
}

function optionalEmail(raw: unknown): string | null {
  const t = text(raw, "Email", 5, 120, false);
  if (t && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t)) throw new AdminError(400, "FIELD_INVALID", "Email inválido.");
  return t ? t.toLowerCase() : null;
}

function optionalCoord(raw: unknown, min: number, max: number): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new AdminError(400, "FIELD_INVALID", "Coordenadas da morada inválidas.");
  }
  return Math.round(raw * 1e6) / 1e6;
}

function date(raw: unknown, field: string, required: boolean): Date | null {
  if (raw === undefined || raw === null || raw === "") {
    if (required) throw new AdminError(400, "FIELD_REQUIRED", `${field} é obrigatório.`);
    return null;
  }
  const d = typeof raw === "string" ? new Date(raw) : null;
  if (!d || Number.isNaN(d.getTime())) throw new AdminError(400, "FIELD_INVALID", `${field} inválida.`);
  return d;
}

function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const DAY = new Intl.DateTimeFormat("pt-PT", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Lisbon" });
const HOUR = new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Lisbon" });

export function describeWindow(start: Date, end: Date | null): string {
  const day = DAY.format(start);
  return end ? `${day}, ${HOUR.format(start)}–${HOUR.format(end)}` : `${day}, ${HOUR.format(start)}`;
}

/** Email ao instalador: sem morada exata nem contactos do cliente (ficam no painel). */
export function buildTaskEmail(t: {
  installerName: string; number: string; scheduledStart: Date; scheduledEnd: Date | null; locality: string;
  brand: string; model: string; serial: string; link: string; reassigned?: boolean;
}): { subject: string; html: string } {
  const when = describeWindow(t.scheduledStart, t.scheduledEnd);
  const subject = `${t.reassigned ? "Tarefa reatribuída" : "Nova tarefa de instalação"} ${t.number} — ${t.locality}, ${DAY.format(t.scheduledStart)}`;
  const e = (v: string) => escapeHtml(v);
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">${t.reassigned ? "Tarefa reatribuída" : "Nova tarefa de instalação"}</h2>
  <p>Olá ${e(t.installerName.split(" ")[0] || t.installerName)}. A administração SentriX atribuiu-lhe a instalação <strong>${e(t.number)}</strong>.</p>
  <table style="border-collapse:collapse;font-size:14px">
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Quando</td><td><strong>${e(when)}</strong></td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Onde</td><td>${e(t.locality)}</td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Veículo</td><td>${e(`${t.brand} ${t.model}`)}</td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Dispositivo</td><td style="font-family:monospace">${e(t.serial)}</td></tr>
  </table>
  <p style="margin:18px 0"><a href="${e(t.link)}" style="background:#2f6fed;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Abrir a tarefa no painel</a></p>
  <p style="font-size:13px;color:#6b7280">A morada exata e os contactos do cliente estão no painel do instalador (com sessão iniciada). Por privacidade, não seguem por email.</p>
</div>`;
  return { subject, html };
}

async function notifyInstaller(
  tx: Prisma.TransactionClient,
  outbox: Pick<OutboxService, "enqueue">,
  installationId: number,
  reassigned = false,
) {
  const i = await tx.installation.findUniqueOrThrow({
    where: { id: installationId },
    include: { device: { select: { serial: true } }, installer: { select: { id: true, email: true, name: true } } },
  });
  if (!i.installer || !i.scheduledStart || !i.locality) return;
  const { subject, html } = buildTaskEmail({
    installerName: i.installer.name, number: i.number, scheduledStart: i.scheduledStart, scheduledEnd: i.scheduledEnd,
    locality: i.locality, brand: i.brand, model: i.model, serial: i.device.serial,
    link: `${publicAppOrigin()}/instalador/${i.id}`, reassigned,
  });
  await outbox.enqueue(i.installer.id, null, i.installer.email, subject, html);
  await tx.installation.update({ where: { id: installationId }, data: { installerNotifiedAt: new Date() } });
}

/** Email ao cliente: instalação marcada (dia, intervalo, localidade e o nome do técnico). */
export function buildCustomerScheduledEmail(t: {
  customerName: string; number: string; scheduledStart: Date; scheduledEnd: Date | null; locality: string;
  installerFirstName: string; plate: string; hasAccount: boolean;
}): { subject: string; html: string } {
  const when = describeWindow(t.scheduledStart, t.scheduledEnd);
  const e = (v: string) => escapeHtml(v);
  const subject = `Instalação SentriX marcada: ${DAY.format(t.scheduledStart)}`;
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Instalação marcada</h2>
  <p>Olá ${e(t.customerName.split(" ")[0] || t.customerName)}. A instalação do seu dispositivo SentriX no veículo <strong>${e(t.plate)}</strong> está marcada:</p>
  <table style="border-collapse:collapse;font-size:14px">
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Quando</td><td><strong>${e(when)}</strong></td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Onde</td><td>${e(t.locality)} (a morada que indicou)</td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Técnico</td><td>${e(t.installerFirstName)}</td></tr>
    <tr><td style="padding:4px 12px 4px 0;color:#6b7280">Referência</td><td>${e(t.number)}</td></tr>
  </table>
  <p>${t.hasAccount
    ? "Antes do teste final, abra a app SentriX e leia o QR do cartão que vem na caixa: é assim que o dispositivo fica associado ao seu veículo. No fim, confirme a instalação na app (com o PIN) e recebe o certificado e a garantia."
    : "Antes do teste final, crie a sua conta na app SentriX e leia o QR do cartão que vem na caixa: é assim que o dispositivo fica associado ao seu veículo."}</p>
</div>`;
  return { subject, html };
}

async function notifyCustomer(tx: Prisma.TransactionClient, outbox: Pick<OutboxService, "enqueue">, installationId: number, senderId: number) {
  const i = await tx.installation.findUniqueOrThrow({
    where: { id: installationId },
    include: { installer: { select: { name: true } }, customer: { select: { id: true, email: true } } },
  });
  const to = i.customer?.email ?? i.customerEmail;
  if (!to || !i.scheduledStart || !i.locality || !i.customerName) return;
  const { subject, html } = buildCustomerScheduledEmail({
    customerName: i.customerName, number: i.number, scheduledStart: i.scheduledStart, scheduledEnd: i.scheduledEnd,
    locality: i.locality, installerFirstName: (i.installer?.name ?? i.installerName).split(" ")[0], plate: i.plate,
    hasAccount: Boolean(i.customer),
  });
  // A fila de envio pede uma conta: a do cliente, se a tiver; senão a de quem marcou a instalação.
  await outbox.enqueue(i.customer?.id ?? senderId, null, to, subject, html);
}

async function activeInstaller(tx: Prisma.TransactionClient, raw: unknown) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new AdminError(400, "FIELD_REQUIRED", "Escolha o instalador.");
  const installer = await tx.user.findUnique({ where: { id }, select: { id: true, name: true, role: true, suspendedAt: true } });
  if (!installer || installer.role !== "INSTALLER") throw new AdminError(404, "INSTALLER_NOT_FOUND", "Instalador não encontrado.");
  if (installer.suspendedAt) throw new AdminError(409, "INSTALLER_SUSPENDED", "Este instalador está suspenso.");
  return installer;
}

function numberFor(id: number, at: Date): string {
  return `INST-${at.getUTCFullYear()}-${String(id).padStart(6, "0")}`;
}

export function createInstallationTasks(deps: { outbox?: Pick<OutboxService, "enqueue">; now?: () => Date } = {}) {
  const outbox = deps.outbox ?? new OutboxService();
  const now = deps.now ?? (() => new Date());

  // Criar e atribuir dentro de uma transação (também usado ao confirmar um pedido de marcação do cliente, F7).
  async function assignIn(tx: Prisma.TransactionClient, actor: Actor, input: Record<string, unknown>) {
      const serial = typeof input.serial === "string" ? input.serial.trim().toUpperCase() : "";
      if (!SERIAL_REGEX.test(serial)) throw new AdminError(400, "INVALID_SERIAL", "Número de série inválido.");
      const plate = text(input.plate, "Matrícula", 4, 16)!.toUpperCase();
      const brand = text(input.brand, "Marca", 2, 40)!;
      const model = text(input.model, "Modelo", 1, 60)!;
      const address = text(input.address, "Morada", 5, 160)!;
      const postalCode = text(input.postalCode, "Código postal", 8, 8, false);
      if (postalCode && !/^\d{4}-\d{3}$/.test(postalCode)) throw new AdminError(400, "FIELD_INVALID", "Código postal: 0000-000.");
      const locality = text(input.locality, "Localidade", 2, 60)!;
      const latitude = optionalCoord(input.latitude, -90, 90);
      const longitude = optionalCoord(input.longitude, -180, 180);
      if ((latitude === null) !== (longitude === null)) throw new AdminError(400, "FIELD_INVALID", "Coordenadas da morada incompletas.");
      const scheduledStart = date(input.scheduledStart, "Data da instalação", true)!;
      const scheduledEnd = date(input.scheduledEnd, "Hora de fim", false);
      if (scheduledStart.getTime() < now().getTime() - PAST_TOLERANCE_MS) throw new AdminError(400, "FIELD_INVALID", "A data da instalação já passou.");
      if (scheduledEnd && (scheduledEnd <= scheduledStart || scheduledEnd.getTime() - scheduledStart.getTime() > MAX_WINDOW_MS)) {
        throw new AdminError(400, "FIELD_INVALID", "O intervalo tem de terminar depois do início e durar no máximo 12 horas.");
      }
      const taskNotes = text(input.taskNotes, "Notas", 0, 1000, false);
      const customerEmail = optionalEmail(input.customerEmail);
      let customerName = text(input.customerName, "Nome do cliente", 2, 80, false);
      let customerPhone = optionalPhone(input.customerPhone);
      // Pedido incompleto dá sempre 400, antes de qualquer verificação na base de dados.
      const installerIdRaw = Number(input.installerId);
      if (!Number.isInteger(installerIdRaw) || installerIdRaw <= 0) throw new AdminError(400, "FIELD_REQUIRED", "Escolha o instalador.");
      if (!customerName && !customerEmail) throw new AdminError(400, "FIELD_REQUIRED", "Indique o cliente (email da conta ou nome).");

      {
        const device = await tx.device.findUnique({ where: { serial }, select: { id: true, vehicleId: true } });
        if (!device) throw new AdminError(404, "DEVICE_NOT_FOUND", "Não existe nenhum dispositivo com essa série.");
        const installer = await activeInstaller(tx, input.installerId);
        const open = await tx.installation.findFirst({
          where: { deviceId: device.id, status: { in: [...OPEN_STATUSES] } }, select: { number: true },
        });
        if (open) throw new AdminError(409, "INSTALLATION_OPEN", `Este dispositivo já tem uma instalação aberta (${open.number}).`);
        const admin = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } });

        // Cliente com conta: os dados vêm da conta (só clientes, nunca contas da equipa).
        let customerUserId: number | null = null;
        if (customerEmail) {
          const account = await tx.user.findUnique({ where: { email: customerEmail }, select: { id: true, name: true, phone: true, role: true } });
          if (account && account.role === "USER") {
            customerUserId = account.id;
            customerName = customerName ?? account.name;
            customerPhone = customerPhone ?? account.phone ?? null;
          }
        }
        if (!customerName) throw new AdminError(400, "FIELD_REQUIRED", "Nome do cliente é obrigatório.");

        const at = now();
        const created = await tx.installation.create({
          data: {
            number: `TMP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            status: "ASSIGNED", deviceId: device.id, vehicleId: device.vehicleId,
            plate, brand, model, mountLocation: "",
            installerId: installer.id, installerName: installer.name,
            customerUserId, customerName, customerPhone, customerEmail,
            address, postalCode, locality, latitude, longitude, scheduledStart, scheduledEnd, taskNotes,
            assignedById: actor.userId, assignedByName: admin.name, assignedAt: at,
          },
        });
        const number = numberFor(created.id, created.startedAt);
        await tx.installation.update({ where: { id: created.id }, data: { number } });
        await writeAudit({
          action: "INSTALLATION_ASSIGNED", outcome: "OK", userId: actor.userId, deviceId: device.id,
          metadata: { installationId: created.id, number, installerId: installer.id },
        }, tx);
        await notifyInstaller(tx, outbox, created.id);
        await notifyCustomer(tx, outbox, created.id, actor.userId);
        return { id: created.id, number };
      }
  }

  return {
    assignIn,
    // Administração: criar e atribuir.
    async assign(actor: Actor, input: Record<string, unknown>) {
      return prisma.$transaction((tx) => assignIn(tx, actor, input));
    },

    // Administração: passar a tarefa a outro instalador (por exemplo, depois de uma recusa).
    async reassign(actor: Actor, id: number, rawInstallerId: unknown) {
      return prisma.$transaction(async (tx) => {
        const inst = await tx.installation.findUnique({ where: { id } });
        if (!inst) throw new AdminError(404, "INSTALLATION_NOT_FOUND", "Instalação não encontrada.");
        if (inst.status !== "ASSIGNED" && inst.status !== "ACCEPTED") {
          throw new AdminError(409, "TASK_NOT_OPEN", "Só se reatribuem tarefas ainda por começar.");
        }
        const installer = await activeInstaller(tx, rawInstallerId);
        await tx.installation.update({
          where: { id },
          data: { status: "ASSIGNED", installerId: installer.id, installerName: installer.name, respondedAt: null, declineReason: null },
        });
        await writeAudit({
          action: "INSTALLATION_REASSIGNED", outcome: "OK", userId: actor.userId, deviceId: inst.deviceId,
          metadata: { installationId: id, from: inst.installerId, to: installer.id },
        }, tx);
        await notifyInstaller(tx, outbox, id, true);
      });
    },

    // Instalador: aceitar ou recusar (com motivo; a tarefa volta à administração sem instalador).
    async respond(actor: Actor, id: number, input: Record<string, unknown>) {
      const accept = input.accept === true;
      if (input.accept !== true && input.accept !== false) throw new AdminError(400, "FIELD_REQUIRED", "Indique se aceita a tarefa.");
      const reason = accept ? null : text(input.reason, "Motivo", 3, 300)!;
      return prisma.$transaction(async (tx) => {
        const inst = await tx.installation.findUnique({ where: { id } });
        if (!inst || inst.installerId !== actor.userId) throw new AdminError(404, "INSTALLATION_NOT_FOUND", "Instalação não encontrada.");
        if (inst.status !== "ASSIGNED") throw new AdminError(409, "TASK_NOT_OPEN", "Esta tarefa já foi respondida.");
        await tx.installation.update({
          where: { id },
          data: accept
            ? { status: "ACCEPTED", respondedAt: now() }
            : { status: "ASSIGNED", installerId: null, installerName: "", respondedAt: now(), declineReason: reason },
        });
        await writeAudit({
          action: accept ? "INSTALLATION_TASK_ACCEPTED" : "INSTALLATION_TASK_DECLINED", outcome: "OK",
          userId: actor.userId, deviceId: inst.deviceId, metadata: { installationId: id, ...(reason ? { reason } : {}) },
        }, tx);
      });
    },

    // Instalador, no local: ler o QR da caixa prova que tem o dispositivo certo; daí segue a montagem.
    async begin(actor: Actor, id: number, input: Record<string, unknown>) {
      const serial = typeof input.serial === "string" ? input.serial.trim().toUpperCase() : "";
      if (!SERIAL_REGEX.test(serial)) throw new AdminError(400, "INVALID_SERIAL", "Leia o QR da caixa ou escreva a série.");
      const mountLocation = text(input.mountLocation, "Local de montagem", 3, 120)!;
      return prisma.$transaction(async (tx) => {
        const inst = await tx.installation.findUnique({ where: { id }, include: { device: { select: { serial: true } } } });
        if (!inst || inst.installerId !== actor.userId) throw new AdminError(404, "INSTALLATION_NOT_FOUND", "Instalação não encontrada.");
        if (inst.status !== "ASSIGNED" && inst.status !== "ACCEPTED") throw new AdminError(409, "TASK_NOT_OPEN", "Esta tarefa já começou ou foi fechada.");
        if (inst.device.serial !== serial) {
          throw new AdminError(409, "WRONG_DEVICE", `Este não é o dispositivo da tarefa (esperado ${inst.device.serial}).`);
        }
        const at = now();
        await tx.installation.update({
          where: { id },
          data: { status: "IN_PROGRESS", startedAt: at, mountLocation, respondedAt: inst.respondedAt ?? at },
        });
        await writeAudit({
          action: "INSTALLATION_STARTED", outcome: "OK", userId: actor.userId, deviceId: inst.deviceId,
          metadata: { installationId: id, number: inst.number, fromTask: true },
        }, tx);
        return { id, number: inst.number };
      });
    },

    // Administração: dispositivos livres para uma tarefa — em stock (sem veículo e não enviados) e sem nenhuma
    // instalação aberta. O mais antigo primeiro, para sair primeiro. "provisioned": já tem credencial para falar
    // com o servidor (sem ela o teste final nunca passa).
    async availableDevices() {
      const devices = await prisma.device.findMany({
        where: {
          vehicleId: null, shippedAt: null,
          installations: { none: { status: { in: [...OPEN_STATUSES] } } },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 200,
        select: { id: true, serial: true, createdAt: true, tokenHash: true },
      });
      return devices.map((d) => ({ id: d.id, serial: d.serial, createdAt: d.createdAt, provisioned: d.tokenHash !== null }));
    },

    // Administração: sugestão de instaladores para uma morada e um dia (mesma localidade ou zona postal primeiro,
    // depois quem tem menos tarefas nesse dia).
    async suggestInstallers(query: { locality?: unknown; postalCode?: unknown; date?: unknown }) {
      const locality = typeof query.locality === "string" ? query.locality.trim().toLowerCase() : "";
      const zone = typeof query.postalCode === "string" ? query.postalCode.trim().slice(0, 2) : "";
      const day = typeof query.date === "string" && !Number.isNaN(new Date(query.date).getTime()) ? new Date(query.date) : now();
      const from = new Date(day); from.setHours(0, 0, 0, 0);
      const to = new Date(from.getTime() + 86_400_000);
      const installers = await prisma.user.findMany({
        where: { role: "INSTALLER", suspendedAt: null },
        select: { id: true, name: true, locality: true, postalCode: true },
        orderBy: { name: "asc" },
      });
      const counts = await prisma.installation.groupBy({
        by: ["installerId"],
        where: { installerId: { in: installers.map((i) => i.id) }, status: { in: [...OPEN_STATUSES] }, scheduledStart: { gte: from, lt: to } },
        _count: { _all: true },
      });
      const busy = new Map(counts.map((c) => [c.installerId, c._count._all]));
      return installers
        .map((i) => {
          const sameLocality = Boolean(locality && i.locality && i.locality.trim().toLowerCase() === locality);
          const sameZone = Boolean(zone.length === 2 && i.postalCode?.startsWith(zone));
          return {
            id: i.id, name: i.name, locality: i.locality, tasksThatDay: busy.get(i.id) ?? 0,
            match: sameLocality ? "LOCALITY" as const : sameZone ? "ZONE" as const : "OTHER" as const,
          };
        })
        .sort((a, b) => {
          const rank = { LOCALITY: 0, ZONE: 1, OTHER: 2 };
          return rank[a.match] - rank[b.match] || a.tasksThatDay - b.tasksThatDay || a.name.localeCompare(b.name, "pt");
        });
    },
  };
}

export const installationTasks = createInstallationTasks();
