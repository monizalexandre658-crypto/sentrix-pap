import bcrypt from "bcrypt";
import { prisma } from "../../lib/prisma";
import { Prisma } from "../../generated/prisma/client";
import { writeAudit, writeAuditSafely } from "../audit.service";
import { AdminError, PAGE_SIZE } from "./admin.service";
import { adminSession } from "./admin-session.service";
import { validateNewPassword } from "../user.service";
import { ValidationError } from "../../errors/validation-error";
import {
  INSTALLER_EMAIL_DOMAIN, emailLocalPart, generateInstallerPassword, validInstallerLocalPart,
} from "../../lib/installer-email";

// Contas de instalador (F6.1). Só a administração as cria: nome, apelido, telefone e morada; o sistema sugere um
// email do domínio dos instaladores (só para entrar) e gera a palavra-passe, mostrada uma única vez. Na primeira
// entrada o instalador troca-a por uma sua (sem PIN: a área do instalador é só email e palavra-passe).
const PASSWORD_ROUNDS = 12;
const PHONE_REGEX = /^\+\d{7,15}$/;
const POSTAL_REGEX = /^\d{4}-\d{3}$/;

export interface InstallerInput {
  firstName?: unknown; lastName?: unknown; phone?: unknown;
  address?: unknown; postalCode?: unknown; locality?: unknown; emailLocal?: unknown;
}

function text(v: unknown, label: string, min: number, max: number): string {
  const t = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!t) throw new AdminError(400, "FIELD_REQUIRED", `${label} é obrigatório.`);
  if (t.length < min || t.length > max) throw new AdminError(400, "FIELD_INVALID", `${label}: entre ${min} e ${max} caracteres.`);
  return t;
}

// Aceita "912 345 678" (assume Portugal) ou o formato internacional.
function phoneOf(v: unknown): string {
  let p = typeof v === "string" ? v.replace(/[\s()-]/g, "") : "";
  if (/^\d{9}$/.test(p)) p = `+351${p}`;
  if (p.startsWith("00")) p = `+${p.slice(2)}`;
  if (!PHONE_REGEX.test(p)) throw new AdminError(400, "FIELD_INVALID", "Telefone inválido (ex.: 912 345 678 ou +351912345678).");
  return p;
}

function postalOf(v: unknown): string {
  const p = typeof v === "string" ? v.trim() : "";
  if (!POSTAL_REGEX.test(p)) throw new AdminError(400, "FIELD_INVALID", "Código postal inválido (ex.: 1000-001).");
  return p;
}

function validate(input: InstallerInput) {
  return {
    firstName: text(input.firstName, "O nome", 2, 60),
    lastName: text(input.lastName, "O apelido", 2, 60),
    phone: phoneOf(input.phone),
    address: text(input.address, "A morada", 5, 200),
    postalCode: postalOf(input.postalCode),
    locality: text(input.locality, "A localidade", 2, 80),
  };
}

const emailOf = (local: string) => `${local}@${INSTALLER_EMAIL_DOMAIN}`;

const SELECT = {
  id: true, name: true, email: true, firstName: true, lastName: true, phone: true,
  address: true, postalCode: true, locality: true, createdAt: true, suspendedAt: true,
  mustChangePassword: true, passwordChangedAt: true, pinHash: true,
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.UserSelect;

type Row = Prisma.UserGetPayload<{ select: typeof SELECT }>;

function present(u: Row) {
  const { pinHash, ...rest } = u;
  return { ...rest, hasPin: pinHash !== null, setupPending: u.mustChangePassword };
}

async function countsFor(ids: number[]) {
  const rows = ids.length
    ? await prisma.installation.groupBy({ by: ["installerId", "status"], where: { installerId: { in: ids } }, _count: { _all: true } })
    : [];
  const logins = ids.length
    ? await prisma.auditLog.groupBy({ by: ["userId"], where: { userId: { in: ids }, action: "INSTALLER_LOGIN", outcome: "OK" }, _max: { createdAt: true } })
    : [];
  const out = new Map<number, { completed: number; inProgress: number; cancelled: number; lastLoginAt: Date | null }>();
  for (const id of ids) out.set(id, { completed: 0, inProgress: 0, cancelled: 0, lastLoginAt: null });
  for (const r of rows) {
    const c = out.get(r.installerId!);
    if (!c) continue;
    if (r.status === "COMPLETED") c.completed = r._count._all;
    else if (r.status === "IN_PROGRESS") c.inProgress = r._count._all;
    else c.cancelled = r._count._all;
  }
  for (const l of logins) { const c = l.userId !== null ? out.get(l.userId) : undefined; if (c) c.lastLoginAt = l._max.createdAt; }
  return out;
}

async function findInstaller(id: number): Promise<Row> {
  const u = await prisma.user.findFirst({ where: { id, role: "INSTALLER" }, select: SELECT });
  if (!u) throw new AdminError(404, "INSTALLER_NOT_FOUND", "Instalador não encontrado.");
  return u;
}

export const installerAccounts = {
  // Primeiro email livre a partir do nome e apelido: tiago.silva, tiago.silva2, …
  async suggestEmail(firstName: unknown, lastName: unknown): Promise<string> {
    const base = emailLocalPart(typeof firstName === "string" ? firstName : "", typeof lastName === "string" ? lastName : "");
    const taken = new Set((await prisma.user.findMany({
      where: { email: { startsWith: base, mode: "insensitive" }, AND: { email: { endsWith: `@${INSTALLER_EMAIL_DOMAIN}` } } },
      select: { email: true },
    })).map((u) => u.email.toLowerCase()));
    for (let n = 1; n < 1000; n++) {
      const candidate = emailOf(n === 1 ? base : `${base}${n}`);
      if (!taken.has(candidate)) return candidate;
    }
    throw new AdminError(409, "EMAIL_TAKEN", "Não foi possível sugerir um email livre. Escreva outro.");
  },

  async create(adminId: number, input: InstallerInput) {
    const data = validate(input);
    let local = typeof input.emailLocal === "string" ? input.emailLocal.trim().toLowerCase() : "";
    if (local.endsWith(`@${INSTALLER_EMAIL_DOMAIN}`)) local = local.slice(0, -(INSTALLER_EMAIL_DOMAIN.length + 1));
    const email = local
      ? (validInstallerLocalPart(local) ? emailOf(local) : (() => { throw new AdminError(400, "FIELD_INVALID", "Email inválido: só letras minúsculas, números, pontos e hífenes."); })())
      : await this.suggestEmail(data.firstName, data.lastName);

    const password = generateInstallerPassword();
    const passwordHash = await bcrypt.hash(password, PASSWORD_ROUNDS);
    try {
      const id = await prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            ...data, email, name: `${data.firstName} ${data.lastName}`, passwordHash,
            role: "INSTALLER", emailVerified: true, authProvider: "email",
            mustChangePassword: true, createdById: adminId,
          },
          select: { id: true },
        });
        await writeAudit({ action: "ADMIN_INSTALLER_CREATED", outcome: "OK", userId: adminId, metadata: { targetUserId: created.id, email } }, tx);
        return created.id;
      });
      return { installer: await this.detail(id), password };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new AdminError(409, "EMAIL_TAKEN", "Esse email já está a ser usado. Escolha outro.");
      }
      throw error;
    }
  },

  async list(query: { q?: unknown; status?: unknown; page?: unknown }) {
    const n = Number(query.page);
    const page = Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
    const q = typeof query.q === "string" ? query.q.trim().slice(0, 80) : "";
    const filters: Prisma.UserWhereInput[] = [{ role: "INSTALLER" }];
    if (q) {
      filters.push({ OR: [
        { name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } },
        { phone: { contains: q } }, { locality: { contains: q, mode: "insensitive" } },
      ] });
    }
    if (query.status === "active") filters.push({ suspendedAt: null, mustChangePassword: false });
    else if (query.status === "pending") filters.push({ suspendedAt: null, mustChangePassword: true });
    else if (query.status === "suspended") filters.push({ suspendedAt: { not: null } });
    const where: Prisma.UserWhereInput = { AND: filters };

    const total = await prisma.user.count({ where });
    const rows = await prisma.user.findMany({ where, select: SELECT, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE });
    const counts = await countsFor(rows.map((r) => r.id));
    return { page, pageSize: PAGE_SIZE, total, items: rows.map((r) => ({ ...present(r), ...counts.get(r.id)! })) };
  },

  async detail(id: number) {
    const u = await findInstaller(id);
    const counts = (await countsFor([id])).get(id)!;
    const recent = await prisma.installation.findMany({
      where: { installerId: id },
      orderBy: { startedAt: "desc" },
      take: 10,
      select: { id: true, number: true, status: true, plate: true, brand: true, model: true, startedAt: true, completedAt: true, device: { select: { serial: true } } },
    });
    const hasPhoto = (await prisma.staffPhoto.count({ where: { userId: id } })) > 0;
    return { ...present(u), ...counts, hasPhoto, recentInstallations: recent };
  },

  // O email não muda (é o identificador de entrada); o resto da ficha sim.
  async update(adminId: number, id: number, input: InstallerInput) {
    const before = await findInstaller(id);
    const data = validate(input);
    const changed = (Object.keys(data) as (keyof typeof data)[]).filter((k) => before[k] !== data[k]);
    if (!changed.length) return this.detail(id);
    await prisma.user.update({ where: { id }, data: { ...data, name: `${data.firstName} ${data.lastName}` } });
    await writeAuditSafely({ action: "ADMIN_INSTALLER_UPDATED", outcome: "OK", userId: adminId, metadata: { targetUserId: id, fields: changed } });
    return this.detail(id);
  },

  // Esqueceu a palavra-passe: nova palavra-passe gerada, sessões abertas fechadas, troca obrigatória.
  async resetCredentials(adminId: number, id: number) {
    await findInstaller(id);
    const password = generateInstallerPassword();
    const passwordHash = await bcrypt.hash(password, PASSWORD_ROUNDS);
    await prisma.user.update({
      where: { id },
      data: { passwordHash, mustChangePassword: true },
    });
    await adminSession.closeAll(id).catch(() => { /* as sessões expiram em 15 min */ });
    await writeAuditSafely({ action: "ADMIN_INSTALLER_CREDENTIALS_RESET", outcome: "OK", userId: adminId, metadata: { targetUserId: id } });
    return { password };
  },

  // Primeira entrada (ou depois de uma reposição): o instalador escolhe a sua palavra-passe.
  async completeSetup(userId: number, input: { newPassword?: unknown }) {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, passwordHash: true, mustChangePassword: true } });
    if (!u || u.role !== "INSTALLER") throw new AdminError(403, "NOT_INSTALLER", "Só para contas de instalador.");
    if (!u.mustChangePassword) throw new AdminError(409, "SETUP_DONE", "A conta já está configurada.");

    let password: string;
    try {
      password = validateNewPassword(input.newPassword);
    } catch (error) {
      if (error instanceof ValidationError) throw new AdminError(400, "FIELD_INVALID", error.message);
      throw error;
    }
    if (u.passwordHash && (await bcrypt.compare(password, u.passwordHash))) {
      throw new AdminError(400, "SAME_PASSWORD", "Escolha uma palavra-passe diferente da que recebeu.");
    }
    const passwordHash = await bcrypt.hash(password, PASSWORD_ROUNDS);
    const done = await prisma.user.updateMany({
      where: { id: userId, mustChangePassword: true },
      data: { passwordHash, mustChangePassword: false, passwordChangedAt: new Date() },
    });
    if (done.count !== 1) throw new AdminError(409, "SETUP_DONE", "A conta já está configurada.");
    await writeAuditSafely({ action: "INSTALLER_ACCOUNT_SETUP", outcome: "OK", userId });
  },
};
