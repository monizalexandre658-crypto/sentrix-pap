// Guardiões: até 3 pessoas de confiança por dono. Recebem os alertas que o dono não confirma a tempo e os
// alertas silenciosos do PIN de coação (ver alert-escalation.service.ts). Só nome e email.

import type { PrismaClient } from "../../generated/prisma/client";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { writeAuditSafely } from "../audit.service";

export const MAX_GUARDIANS = 3;
const EMAIL_RE = /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[^\s@<>]{2,24}$/;

export class GuardianValidationError extends Error {
  constructor(message: string) { super(message); this.name = "GuardianValidationError"; }
}
export class GuardianNotFoundError extends Error {
  constructor() { super("Guardião não encontrado."); this.name = "GuardianNotFoundError"; }
}

export interface GuardianView { id: number; name: string; email: string; createdAt: string }

export function validateGuardian(body: unknown): { name: string; email: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new GuardianValidationError("Pedido inválido.");
  const b = body as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  if (name.length < 1 || name.length > 60 || /[\u0000-\u001f<>]/.test(name)) {
    throw new GuardianValidationError("O nome tem de ter entre 1 e 60 caracteres, sem < nem >.");
  }
  if (!EMAIL_RE.test(email)) throw new GuardianValidationError("Email inválido.");
  return { name, email };
}

export class GuardianService {
  constructor(private readonly db: PrismaClient = defaultPrisma) {}

  async list(userId: number): Promise<GuardianView[]> {
    const rows = await this.db.guardian.findMany({ where: { userId }, orderBy: { id: "asc" } });
    return rows.map((g) => ({ id: g.id, name: g.name, email: g.email, createdAt: g.createdAt.toISOString() }));
  }

  async add(userId: number, input: { name: string; email: string }): Promise<GuardianView> {
    const owner = await this.db.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (owner?.email.toLowerCase() === input.email) throw new GuardianValidationError("O guardião tem de ser outra pessoa.");
    const g = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      if ((await tx.guardian.count({ where: { userId } })) >= MAX_GUARDIANS) {
        throw new GuardianValidationError(`Pode ter no máximo ${MAX_GUARDIANS} guardiões.`);
      }
      if (await tx.guardian.findFirst({ where: { userId, email: input.email }, select: { id: true } })) {
        throw new GuardianValidationError("Esse email já é seu guardião.");
      }
      return tx.guardian.create({ data: { userId, name: input.name, email: input.email } });
    });
    await writeAuditSafely({ action: "GUARDIAN_ADDED", outcome: "OK", userId, metadata: { guardianId: g.id } });
    return { id: g.id, name: g.name, email: g.email, createdAt: g.createdAt.toISOString() };
  }

  async remove(userId: number, guardianId: number): Promise<void> {
    const { count } = await this.db.guardian.deleteMany({ where: { id: guardianId, userId } });
    if (count === 0) throw new GuardianNotFoundError();
    await writeAuditSafely({ action: "GUARDIAN_REMOVED", outcome: "OK", userId, metadata: { guardianId } });
  }
}

export const guardianService = new GuardianService();
