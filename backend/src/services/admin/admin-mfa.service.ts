// Dois fatores na administração: depois da palavra-passe, um código de 6 dígitos da app autenticadora (ou um
// código de recuperação). Um administrador sem dois fatores ativos é obrigado a ativá-los antes de fazer o que
// quer que seja. Perdeu o telemóvel e os códigos? No servidor: create-staff.ts --reset desliga-os.
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../../lib/prisma";
import { getRedis } from "../../lib/redis";
import { redisNamespace } from "../../lib/redis-namespace";
import { openSecret, sealSecret } from "../../lib/secret-box";
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from "../../lib/totp";
import { writeAuditSafely } from "../audit.service";
import { AdminError } from "./admin.service";

const CHALLENGE_TTL_S = 5 * 60;
const SETUP_TTL_S = 10 * 60;
const MAX_ATTEMPTS = 5;
const RECOVERY_CODES = 8;

/** Obrigatório por omissão. Só os testes antigos o desligam (ADMIN_MFA_REQUIRED=false). */
export const adminMfaRequired = () => process.env.ADMIN_MFA_REQUIRED !== "false";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const challengeKey = (token: string) => `${redisNamespace()}:admin_mfa:${sha256(token)}`;
const setupKey = (userId: number) => `${redisNamespace()}:admin_mfa_setup:${userId}`;

function unavailable(): never {
  throw new AdminError(503, "MFA_UNAVAILABLE", "Serviço temporariamente indisponível. Tente novamente mais tarde.");
}

// Códigos de recuperação: 10 caracteres sem letras parecidas (ex.: K7MD-Q2XP-HN), comparados sem traços.
const normalizeRecovery = (raw: string) => raw.toUpperCase().replace(/[^A-Z2-7]/g, "");
function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODES }, () => {
    const c = base32Encode(randomBytes(7)).slice(0, 10);
    return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
  });
}

// Verifica um código (TOTP ou de recuperação) e regista-o como usado. true se for válido.
async function consumeCode(userId: number, rawCode: unknown, nowMs: number): Promise<"TOTP" | "RECOVERY" | null> {
  const code = typeof rawCode === "string" ? rawCode.trim() : "";
  if (!code || code.length > 40) return null;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { totpSecret: true, totpEnabledAt: true, totpLastStep: true, totpRecoveryHashes: true } });
  if (!user?.totpSecret || !user.totpEnabledAt) return null;
  const digits = code.replace(/\s/g, "");
  if (/^\d{6}$/.test(digits)) {
    const step = verifyTotp(openSecret(user.totpSecret), digits, nowMs, user.totpLastStep);
    if (step === null) return null;
    // Só um pedido ganha: o mesmo código (o mesmo passo de 30 s) nunca serve duas vezes.
    const won = await prisma.user.updateMany({
      where: { id: userId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] }, data: { totpLastStep: step },
    });
    return won.count === 1 ? "TOTP" : null;
  }
  const hash = sha256(normalizeRecovery(code));
  if (!user.totpRecoveryHashes.includes(hash)) return null;
  const left = user.totpRecoveryHashes.filter((h) => h !== hash);
  const won = await prisma.user.updateMany({ where: { id: userId, totpRecoveryHashes: { has: hash } }, data: { totpRecoveryHashes: left } });
  return won.count === 1 ? "RECOVERY" : null;
}

export const adminMfa = {
  /** Palavra-passe certa e dois fatores ativos: devolve o bilhete do segundo passo (5 min, 5 tentativas). */
  async startChallenge(userId: number): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    try {
      await getRedis().set(challengeKey(token), JSON.stringify({ userId, attempts: 0 }), "EX", CHALLENGE_TTL_S);
    } catch { unavailable(); }
    return token;
  },

  /** Segundo passo da entrada. Devolve o userId; o bilhete deixa de servir. */
  async completeChallenge(rawToken: unknown, code: unknown, nowMs = Date.now()): Promise<{ userId: number; method: "TOTP" | "RECOVERY" }> {
    const token = typeof rawToken === "string" && rawToken.length <= 100 ? rawToken : "";
    const expired = () => new AdminError(401, "MFA_EXPIRED", "A entrada expirou. Volte a escrever o email e a palavra-passe.");
    if (!token) throw expired();
    const key = challengeKey(token);
    let state: { userId: number; attempts: number } | null = null;
    try {
      const raw = await getRedis().get(key);
      state = raw ? JSON.parse(raw) : null;
      if (state) {
        state.attempts += 1;
        await getRedis().set(key, JSON.stringify(state), "KEEPTTL");
      }
    } catch { unavailable(); }
    if (!state) throw expired();
    if (state.attempts > MAX_ATTEMPTS) {
      await getRedis().del(key).catch(() => undefined);
      await writeAuditSafely({ action: "ADMIN_LOGIN", outcome: "MFA_LOCKED", userId: state.userId });
      throw new AdminError(429, "MFA_LOCKED", "Demasiadas tentativas. Volte a escrever o email e a palavra-passe.");
    }
    const method = await consumeCode(state.userId, code, nowMs);
    if (!method) {
      await writeAuditSafely({ action: "ADMIN_LOGIN", outcome: "MFA_BAD_CODE", userId: state.userId });
      throw new AdminError(401, "MFA_BAD_CODE", `Código incorreto. ${Math.max(0, MAX_ATTEMPTS - state.attempts)} tentativa(s) restante(s).`);
    }
    await getRedis().del(key).catch(() => undefined);
    return { userId: state.userId, method };
  },

  /** Ativar: gera o segredo (fica 10 min à espera da confirmação) e devolve o QR e a chave para escrever à mão. */
  async setup(userId: number) {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, totpEnabledAt: true } });
    if (user.totpEnabledAt) throw new AdminError(409, "MFA_ALREADY_ENABLED", "Os dois fatores já estão ativos.");
    const secret = newTotpSecret();
    try {
      await getRedis().set(setupKey(userId), sealSecret(secret), "EX", SETUP_TTL_S);
    } catch { unavailable(); }
    return { otpauthUri: otpauthUri(secret, user.email), secret: base32Encode(secret).replace(/(.{4})/g, "$1 ").trim() };
  },

  /** Confirmar com o primeiro código (o PIN é verificado por quem chama). Devolve os códigos de recuperação, uma vez. */
  async enable(userId: number, rawCode: unknown, nowMs = Date.now()): Promise<string[]> {
    let sealed: string | null = null;
    try { sealed = await getRedis().get(setupKey(userId)); } catch { unavailable(); }
    if (!sealed) throw new AdminError(409, "MFA_SETUP_EXPIRED", "O código QR expirou. Comece de novo.");
    const code = typeof rawCode === "string" ? rawCode.replace(/\s/g, "") : "";
    const step = verifyTotp(openSecret(sealed), code, nowMs);
    if (step === null) throw new AdminError(400, "MFA_BAD_CODE", "Código incorreto. Confirme a hora do telemóvel e escreva o código atual da app.");
    const codes = newRecoveryCodes();
    const done = await prisma.user.updateMany({
      where: { id: userId, totpEnabledAt: null },
      data: { totpSecret: sealed, totpEnabledAt: new Date(nowMs), totpLastStep: step, totpRecoveryHashes: codes.map((c) => sha256(normalizeRecovery(c))) },
    });
    if (done.count !== 1) throw new AdminError(409, "MFA_ALREADY_ENABLED", "Os dois fatores já estão ativos.");
    await getRedis().del(setupKey(userId)).catch(() => undefined);
    await writeAuditSafely({ action: "ADMIN_MFA_ENABLED", outcome: "OK", userId });
    return codes;
  },
};
