import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { readStaffToken, type StaffArea } from "../lib/jwt";
import { writeAuditSafely } from "../services/audit.service";
import { adminSession } from "../services/admin/admin-session.service";
import { adminMfaRequired } from "../services/admin/admin-mfa.service";

export type StaffRole = "INSTALLER" | "ADMIN";

export function bearerToken(req: Request): string | null {
  const [type, token] = (req.headers.authorization ?? "").split(" ");
  return type === "Bearer" && token ? token : null;
}

function loginRequired(res: Response, code: string, message: string) {
  return res.status(401).json({ success: false, code, message });
}

// Cada área da equipa só aceita o seu token (scope) e o seu perfil, verificados na base de dados em cada pedido:
//   /api/admin     → token "admin"     + conta ADMIN
//   /api/installer → token "installer" + conta INSTALLER
// O token da app de cliente nunca serve aqui. A sessão fecha após 15 min sem uso.
export function staffAuth(area: StaffArea) {
  const role = area === "admin" ? "ADMIN" : "INSTALLER";
  const code = area === "admin" ? "ADMIN_AUTH_REQUIRED" : "INSTALLER_AUTH_REQUIRED";
  const where = area === "admin" ? "na área de administração" : "na área do instalador";
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = bearerToken(req);
    const claims = token ? readStaffToken(token, area) : null;
    if (!token || !claims) return loginRequired(res, code, `Entre ${where}.`);

    const user = await prisma.user.findUnique({ where: { id: claims.userId }, select: { id: true, role: true, suspendedAt: true, mustChangePassword: true, totpEnabledAt: true } });
    if (!user || user.role !== role) return loginRequired(res, code, `Entre ${where}.`);
    if (user.suspendedAt) {
      await adminSession.close(user.id, token);
      return res.status(403).json({ success: false, code: "ACCOUNT_SUSPENDED", message: "Esta conta está suspensa." });
    }
    if (!(await adminSession.touch(user.id, token))) return loginRequired(res, code, "A sessão terminou. Entre de novo.");

    req.user = {
      userId: user.id, role: user.role, setupRequired: user.mustChangePassword,
      mfaSetupRequired: area === "admin" && adminMfaRequired() && !user.totpEnabledAt,
    };
    return next();
  };
}

// Enquanto o instalador não trocar a palavra-passe gerada, só pode configurar a conta.
export function requireSetupDone(req: Request, res: Response, next: NextFunction) {
  if (!req.user?.setupRequired) return next();
  return res.status(403).json({ success: false, code: "SETUP_REQUIRED", message: "Troque primeiro a palavra-passe que recebeu." });
}

// Administrador sem dois fatores: até os ativar, só pode ver quem é, ativá-los ou sair.
export function requireMfaDone(req: Request, res: Response, next: NextFunction) {
  if (!req.user?.mfaSetupRequired) return next();
  return res.status(403).json({ success: false, code: "MFA_SETUP_REQUIRED", message: "Ative primeiro a verificação em dois passos." });
}

export const adminAuthMiddleware = staffAuth("admin");
export const installerAuthMiddleware = staffAuth("installer");

function deniedMetadata(req: Request) {
  return { method: req.method, path: req.baseUrl + req.path, role: req.user?.role ?? null };
}

// Dentro da área da equipa: só os perfis indicados (o instalador só vê as instalações).
export function requireRole(...roles: StaffRole[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const role = req.user?.role;
    if (role && (roles as string[]).includes(role)) return next();

    if (req.user) {
      await writeAuditSafely({ action: "ADMIN_ACCESS_DENIED", outcome: "ROLE_NOT_ALLOWED", userId: req.user.userId, metadata: deniedMetadata(req) });
    }
    return res.status(403).json({ success: false, code: "ROLE_NOT_ALLOWED", message: "O seu perfil não tem acesso a esta função." });
  };
}
