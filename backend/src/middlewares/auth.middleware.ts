import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../lib/prisma";

const jwtSecret = process.env.JWT_SECRET;

if (typeof jwtSecret !== "string" || jwtSecret.length === 0) {
  throw new Error("JWT_SECRET não está definida.");
}

// Routes that are accessible even when emailVerified=false or pinHash=null.
// These are the routes needed to COMPLETE the registration flow.
const REGISTRATION_FLOW_PATHS = new Set([
  "/api/auth/verify-email",
  "/api/auth/resend-verification",
  "/api/auth/set-pin",
  "/api/auth/complete-profile",
  "/api/auth/me",
]);

export async function authMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const authorization = req.headers.authorization;

  if (!authorization) {
    return res.status(401).json({
      success: false,
      message: "Token de autenticação não fornecido.",
    });
  }

  const [type, token] = authorization.split(" ");

  if (type !== "Bearer" || !token) {
    return res.status(401).json({
      success: false,
      message: "Formato do token inválido.",
    });
  }

  try {
    const decoded = jwt.verify(token, jwtSecret!);

    // Tokens da administração (scope "admin") não servem na app de cliente.
    if (typeof decoded === "string" || typeof decoded.userId !== "number" || decoded.scope !== undefined) {
      return res.status(401).json({ success: false, message: "Token inválido." });
    }

    const user = await prisma.user.findUnique({ where: { id: decoded.userId } });

    if (!user) {
      return res.status(401).json({ success: false, message: "Utilizador não encontrado." });
    }

    // Token emitido antes da última mudança de palavra-passe: deixa de valer (quem mudou pode ter sido roubado).
    // Hora da entrada ao milissegundo (authTime, nos tokens de sessão); nos tokens antigos só há o segundo (iat).
    const issuedAt = typeof decoded.authTime === "number" ? decoded.authTime : typeof decoded.iat === "number" ? decoded.iat * 1000 + 999 : 0;
    if (user.passwordChangedAt && issuedAt < user.passwordChangedAt.getTime()) {
      return res.status(401).json({ success: false, code: "SESSION_REVOKED", message: "A palavra-passe foi alterada. Inicie sessão novamente." });
    }
    // Uma conta suspensa perde o acesso já, mesmo com um token ainda válido.
    if (user.suspendedAt) {
      return res.status(403).json({
        success: false,
        code: "ACCOUNT_SUSPENDED",
        message: "Esta conta está suspensa. Contacte o suporte da SentriX.",
      });
    }

    // Contas da equipa não usam a app de cliente (entram em /admin com o token próprio).
    if (user.role !== "USER") {
      return res.status(403).json({
        success: false,
        code: "STAFF_ACCOUNT",
        message: "Esta é uma conta da equipa SentriX. Entre na área de administração (/admin).",
      });
    }

    req.user = { userId: user.id, role: user.role };

    // Allow registration-flow endpoints to pass regardless of account state
    const isRegistrationFlowPath = REGISTRATION_FLOW_PATHS.has(req.path) ||
      REGISTRATION_FLOW_PATHS.has(req.originalUrl.split("?")[0]);

    if (!isRegistrationFlowPath) {
      if (!user.emailVerified) {
        return res.status(403).json({
          success: false,
          code: "EMAIL_NOT_VERIFIED",
          message: "O email ainda não foi verificado.",
        });
      }

      if (!user.pinHash) {
        return res.status(403).json({
          success: false,
          code: "PIN_NOT_SET",
          message: "O PIN não foi definido.",
        });
      }
    }

    next();
  } catch {
    return res.status(401).json({ success: false, message: "Token inválido ou expirado." });
  }
}
