import { randomUUID } from "crypto";
import jwt from "jsonwebtoken";

const jwtSecret = process.env.JWT_SECRET;

if (typeof jwtSecret !== "string" || jwtSecret.length === 0) {
  throw new Error("JWT_SECRET não está definida.");
}

// Token sem sessão: usado só pelos testes, para chamar rotas protegidas.
// Os fluxos reais (login, Google e desbloqueio) emitem tokens de sessão (lib/session-tokens.ts).
export function generateToken(userId: number): string {
  return jwt.sign(
    { userId },
    jwtSecret!,
    { expiresIn: "1h" },
  );
}

// Tokens da equipa, separados da app de cliente e por área: "admin" (/admin) e "installer" (/instalador).
// Cada token só serve na sua área; a app recusa-os. O nonce torna cada entrada única (a sessão fica ligada a ele).
export type StaffArea = "admin" | "installer";
export const ADMIN_TOKEN_TTL_S = 8 * 60 * 60;

export function signStaffToken(userId: number, area: StaffArea): string {
  return jwt.sign({ userId, scope: area, nonce: randomUUID() }, jwtSecret!, { algorithm: "HS256", expiresIn: ADMIN_TOKEN_TTL_S });
}

export function readStaffToken(token: string, area: StaffArea): { userId: number } | null {
  try {
    const decoded = jwt.verify(token, jwtSecret!, { algorithms: ["HS256"] });
    if (typeof decoded === "string" || decoded.scope !== area) return null;
    const { userId } = decoded as Record<string, unknown>;
    return typeof userId === "number" && Number.isSafeInteger(userId) && userId > 0 ? { userId } : null;
  } catch {
    return null;
  }
}

// Campos de um token de sessão. iat, exp e authTime vêm da hora do Redis; sid identifica a sessão
// e jti este token em concreto.
export interface SessionClaims {
  userId: number;
  sid: string;
  jti: string;
  authTime: number; // milissegundos
  iat: number; // segundos
  exp: number; // segundos
}

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// iat e exp são definidos explicitamente (sem expiresIn), para coincidirem com a hora do Redis.
export function signSessionClaims(claims: SessionClaims): string {
  return jwt.sign(claims, jwtSecret!, { algorithm: "HS256" });
}

export class SessionUnlockUnavailableError extends Error {
  readonly reason: string;
  constructor(reason = "INVALID_TOKEN") {
    super("Não é possível continuar a sessão. Entre com o email e a palavra-passe.");
    this.name = "SessionUnlockUnavailableError";
    this.reason = reason;
  }
}

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

// Token apresentado no desbloqueio: assinatura válida (só HS256), JÁ expirado e com todos os campos de sessão.
// Um token ainda válido, ou sem sid/jti/authTime (formato antigo), não serve para desbloquear.
export function readTokenForUnlock(token: string, nowMs = Date.now()): SessionClaims {
  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, jwtSecret!, { ignoreExpiration: true, algorithms: ["HS256"] });
  } catch {
    throw new SessionUnlockUnavailableError("INVALID_SIGNATURE");
  }

  if (typeof decoded === "string") throw new SessionUnlockUnavailableError("INVALID_CLAIMS");

  const { userId, sid, jti, authTime, iat, exp } = decoded as Record<string, unknown>;
  if (
    !isPositiveInteger(userId) ||
    typeof sid !== "string" || !UUID_REGEX.test(sid) ||
    typeof jti !== "string" || !UUID_REGEX.test(jti) ||
    !isPositiveInteger(authTime) ||
    !isPositiveInteger(iat) ||
    !isPositiveInteger(exp)
  ) {
    throw new SessionUnlockUnavailableError("INVALID_CLAIMS");
  }

  if (exp * 1000 > nowMs) {
    throw new SessionUnlockUnavailableError("TOKEN_STILL_VALID");
  }

  return { userId, sid: sid.toLowerCase(), jti: jti.toLowerCase(), authTime, iat, exp };
}
