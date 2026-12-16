import bcrypt from "bcrypt";
import { prisma } from "../../lib/prisma";
import { signStaffToken, type StaffArea } from "../../lib/jwt";
import { writeAuditSafely } from "../audit.service";
import { AdminError } from "./admin.service";
import { adminSession, ADMIN_SESSION_IDLE_S } from "./admin-session.service";
import { adminMfa, adminMfaRequired } from "./admin-mfa.service";

// Entrada da equipa, separada da app de cliente e uma por área:
//  - /admin      → só contas ADMIN
//  - /instalador → só contas INSTALLER
// Email e palavra-passe. O token emitido só serve na sua área (scope); o PIN continua a ser pedido nas ações
// sensíveis (concluir instalações, resolver ocorrências, …).
const INVALID = "Email ou palavra-passe incorretos.";
const ROLE_OF: Record<StaffArea, "ADMIN" | "INSTALLER"> = { admin: "ADMIN", installer: "INSTALLER" };
const LOGIN_ACTION = { admin: "ADMIN_LOGIN", installer: "INSTALLER_LOGIN" } as const;

// Hash para comparar quando a conta não é desta área: a resposta demora o mesmo e não revela que emails existem.
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= bcrypt.hash("sentrix-sem-conta", 12));

export interface StaffLoginResult {
  token: string;
  expiresInSeconds: number;
  // setupRequired: palavra-passe gerada pela administração, a trocar já.
  // mfaSetupRequired: administrador sem dois fatores, a ativar já.
  user: { id: number; name: string; email: string; role: "ADMIN" | "INSTALLER"; setupRequired: boolean; hasPin: boolean; mfaSetupRequired: boolean };
}

/** Administrador com dois fatores: a palavra-passe estava certa, falta o código (segundo passo). */
export interface StaffMfaChallenge { mfaRequired: true; mfaToken: string }

export async function staffLogin(area: StaffArea, input: { email?: unknown; password?: unknown }): Promise<StaffLoginResult | StaffMfaChallenge> {
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase().slice(0, 254) : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!email || !password) throw new AdminError(401, "INVALID_CREDENTIALS", INVALID);

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true, role: true, passwordHash: true, suspendedAt: true, mustChangePassword: true, pinHash: true, totpEnabledAt: true },
  });
  // Contas de cliente, da outra área ou sem palavra-passe: a mesma resposta que uma palavra-passe errada.
  const member = user && user.role === ROLE_OF[area] && user.passwordHash ? user : null;

  const passwordOk = await bcrypt.compare(password, member?.passwordHash ?? (await getDummyHash()));
  if (!member || !passwordOk) {
    await writeAuditSafely({ action: LOGIN_ACTION[area], outcome: !member ? "NOT_ALLOWED" : "BAD_PASSWORD", userId: user?.id });
    throw new AdminError(401, "INVALID_CREDENTIALS", INVALID);
  }
  if (member.suspendedAt) {
    await writeAuditSafely({ action: LOGIN_ACTION[area], outcome: "SUSPENDED", userId: member.id });
    throw new AdminError(403, "ACCOUNT_SUSPENDED", "Esta conta está suspensa.");
  }

  if (area === "admin" && adminMfaRequired() && member.totpEnabledAt) {
    await writeAuditSafely({ action: LOGIN_ACTION[area], outcome: "PASSWORD_OK_MFA_PENDING", userId: member.id });
    return { mfaRequired: true, mfaToken: await adminMfa.startChallenge(member.id) };
  }
  return openStaffSession(area, member);
}

/** Segundo passo da entrada do /admin: o código da app autenticadora (ou de recuperação). */
export async function staffLoginMfa(input: { mfaToken?: unknown; code?: unknown }): Promise<StaffLoginResult> {
  const { userId, method } = await adminMfa.completeChallenge(input.mfaToken, input.code);
  const member = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, role: true, suspendedAt: true, mustChangePassword: true, pinHash: true, totpEnabledAt: true },
  });
  if (!member || member.role !== "ADMIN") throw new AdminError(401, "INVALID_CREDENTIALS", INVALID);
  if (member.suspendedAt) throw new AdminError(403, "ACCOUNT_SUSPENDED", "Esta conta está suspensa.");
  return openStaffSession("admin", member, method === "RECOVERY" ? "OK_RECOVERY_CODE" : "OK");
}

async function openStaffSession(
  area: StaffArea,
  member: { id: number; name: string; email: string; mustChangePassword: boolean; pinHash: string | null; totpEnabledAt: Date | null },
  outcome = "OK",
): Promise<StaffLoginResult> {
  const token = signStaffToken(member.id, area);
  try {
    await adminSession.open(member.id, token);
  } catch {
    throw new AdminError(503, "SESSION_UNAVAILABLE", "Serviço temporariamente indisponível. Tente novamente mais tarde.");
  }
  await writeAuditSafely({ action: LOGIN_ACTION[area], outcome, userId: member.id });

  return {
    token,
    expiresInSeconds: ADMIN_SESSION_IDLE_S,
    user: {
      id: member.id, name: member.name, email: member.email, role: ROLE_OF[area],
      setupRequired: member.mustChangePassword, hasPin: member.pinHash !== null,
      mfaSetupRequired: area === "admin" && adminMfaRequired() && !member.totpEnabledAt,
    },
  };
}
