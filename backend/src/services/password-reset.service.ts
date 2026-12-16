import { isInstallerEmail } from "../lib/installer-email";
import crypto from "crypto";
import bcrypt from "bcrypt";
import { getRedis } from "../lib/redis";
import { redisNamespace } from "../lib/redis-namespace";
import { prisma } from "../lib/prisma";
import { ValidationError } from "../errors/validation-error";
import { TransientError } from "../errors/transient-error";
import { validateNewPassword } from "./user.service";

// Recuperação de conta por email (palavra-passe esquecida).
//
// - O código (6 dígitos) é guardado só como SHA-256, no Redis, com expiração de 15 minutos. Não usa a tabela
//   EmailVerification (os códigos de verificação de email e de recuperação nunca se confundem) e não exige
//   nenhuma alteração ao esquema da base de dados.
// - No máximo RESET_MAX_SENDS_PER_HOUR códigos por conta e por hora; RESET_MAX_ATTEMPTS tentativas por código.
// - Verificação atómica (script Lua): dois pedidos com o código certo nunca o usam os dois.
// - Resposta igual para emails sem conta, contas só Google e limite atingido: não revela que contas existem.
// - Depois da alteração: o email fica verificado (o código provou que o utilizador o recebe) e todas as
//   sessões da conta no Redis são apagadas (o desbloqueio por PIN deixa de as prolongar).

export const RESET_CODE_TTL_SECONDS = 15 * 60;
export const RESET_MAX_ATTEMPTS = 5;
export const RESET_MAX_SENDS_PER_HOUR = 5;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class PasswordResetUnavailableError extends TransientError {
  constructor() {
    super("Serviço temporariamente indisponível. Tente novamente mais tarde.");
  }
}

function codeKey(userId: number) { return `${redisNamespace()}:auth_pwreset:code:${userId}`; }
function sendsKey(userId: number) { return `${redisNamespace()}:auth_pwreset:sends:${userId}`; }
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

function generateSixDigitCode(): string {
  const max = Math.floor(0xffffff / 1_000_000) * 1_000_000;
  let n: number;
  do { n = crypto.randomBytes(3).readUIntBE(0, 3); } while (n >= max);
  return String(n % 1_000_000).padStart(6, "0");
}

export function normalizeEmail(email: unknown): string {
  if (typeof email !== "string" || email.trim().length === 0) throw new ValidationError("O email é obrigatório.");
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalized) || normalized.length > 254) throw new ValidationError("O formato do email é inválido.");
  return normalized;
}

// KEYS[1] = código, KEYS[2] = contador de envios; ARGV = hash, ttlSeg, máximo de envios por hora
const ISSUE_LUA = `
local sends = redis.call('INCR', KEYS[2])
if sends == 1 then redis.call('EXPIRE', KEYS[2], 3600) end
if sends > tonumber(ARGV[3]) then return 'LIMIT' end
redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1], 'hash', ARGV[1], 'attempts', '0')
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
return 'OK'
`;

// KEYS[1] = código; ARGV = hash apresentado, máximo de tentativas. Consome o código se estiver certo.
const VERIFY_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then return {'EXPIRED', 0} end
local attempts = tonumber(redis.call('HGET', KEYS[1], 'attempts') or '0')
local max = tonumber(ARGV[2])
if attempts >= max then redis.call('DEL', KEYS[1]); return {'MAX_ATTEMPTS', 0} end
attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if redis.call('HGET', KEYS[1], 'hash') == ARGV[1] then redis.call('DEL', KEYS[1]); return {'OK', 0} end
if attempts >= max then redis.call('DEL', KEYS[1]); return {'MAX_ATTEMPTS', 0} end
return {'WRONG', max - attempts}
`;

async function redisCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    console.error("[password-reset] Redis indisponível:", error instanceof Error ? error.message : String(error));
    throw new PasswordResetUnavailableError();
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Aviso ao dono da conta sempre que a palavra-passe muda. Sem links: quem não fez a alteração recupera a conta pela
// app (o endereço vem da configuração do servidor, nunca do pedido).
export function buildPasswordChangedEmail(name: string, at: Date, appUrl: string) {
  const when = new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(at);
  return {
    subject: "A palavra-passe da sua conta SentriX foi alterada",
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Palavra-passe alterada</h2>
  <p>Olá ${esc(name.split(" ")[0] || name)}. A palavra-passe da sua conta SentriX foi alterada em <strong>${esc(when)}</strong>. Todas as sessões abertas foram terminadas.</p>
  <p><strong>Não foi você?</strong> Abra a app SentriX (${esc(appUrl)}), escolha "Esqueci-me da palavra-passe" e defina uma nova. Depois, contacte a SentriX.</p>
  <p style="font-size:13px;color:#6b7280">A SentriX nunca lhe pede a palavra-passe nem o PIN por email ou telefone.</p>
</div>`,
  };
}

export class PasswordResetService {
  // Devolve o destinatário e o código a enviar, ou null quando não há nada a enviar (sem revelar porquê).
  async issue(emailInput: unknown): Promise<{ userId: number; email: string; name: string; code: string } | null> {
    const email = normalizeEmail(emailInput);
    const user = await prisma.user.findUnique({ where: { email } });
    // Contas só Google não têm palavra-passe: recuperam-se com "Continuar com a Google".
    if (!user || !user.passwordHash) return null;
    // Instaladores: o domínio não tem caixa de correio; quem repõe a palavra-passe é a administração.
    if (isInstallerEmail(email)) return null;
    const code = generateSixDigitCode();
    const status = await redisCall(() =>
      getRedis().eval(ISSUE_LUA, 2, codeKey(user.id), sendsKey(user.id), sha256(code),
        String(RESET_CODE_TTL_SECONDS), String(RESET_MAX_SENDS_PER_HOUR)));
    if (status === "LIMIT") return null;
    return { userId: user.id, email: user.email, name: user.name, code };
  }

  // Envio definitivamente falhado: o código não chegou a sair, por isso deixa de valer.
  async discard(userId: number): Promise<void> {
    await getRedis().del(codeKey(userId)).catch(() => undefined);
  }

  async confirm(emailInput: unknown, codeInput: unknown, newPassword: unknown): Promise<{ userId: number; email: string; name: string; sessionsRevoked: number }> {
    const email = normalizeEmail(emailInput);
    if (typeof codeInput !== "string" || !/^\d{6}$/.test(codeInput)) throw new ValidationError("Código inválido.");
    const password = validateNewPassword(newPassword, email);
    const user = await prisma.user.findUnique({ where: { email } });
    // Mesma mensagem que um código expirado: não revela se a conta existe.
    if (!user || !user.passwordHash) throw new ValidationError("Código expirado ou inválido. Peça um novo código.");

    const result = (await redisCall(() =>
      getRedis().eval(VERIFY_LUA, 1, codeKey(user.id), sha256(codeInput), String(RESET_MAX_ATTEMPTS)))) as [string, number];
    const [status, remaining] = result;
    if (status === "EXPIRED") throw new ValidationError("Código expirado ou inválido. Peça um novo código.");
    if (status === "MAX_ATTEMPTS") throw new ValidationError("Número máximo de tentativas excedido. Peça um novo código.");
    if (status === "WRONG") throw new ValidationError(`Código incorreto. ${remaining} tentativa(s) restante(s).`);
    if (status !== "OK") throw new PasswordResetUnavailableError();

    // O código foi consumido. Se a escrita falhar daqui em diante, o utilizador pede um código novo.
    const passwordHash = await bcrypt.hash(password, 12);
    try {
      await prisma.user.update({ where: { id: user.id }, data: { passwordHash, emailVerified: true, passwordChangedAt: new Date() } });
    } catch (error) {
      console.error("[password-reset] falha ao gravar a nova palavra-passe:", error instanceof Error ? error.message : String(error));
      throw new PasswordResetUnavailableError();
    }
    const sessionsRevoked = await this.revokeSessions(user.id);
    return { userId: user.id, email: user.email, name: user.name, sessionsRevoked };
  }

  // Apaga todas as sessões da conta (<ns>:session:<sid> com userId igual). Melhor esforço: uma falha não
  // desfaz a alteração da palavra-passe, mas fica registada.
  async revokeSessions(userId: number): Promise<number> {
    const redis = getRedis();
    const prefix = `${redisNamespace()}:session:`;
    let cursor = "0", removed = 0;
    try {
      do {
        const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200);
        cursor = next;
        for (const key of keys) {
          if (!key.startsWith(prefix)) continue;
          if ((await redis.hget(key, "userId")) === String(userId)) removed += await redis.del(key);
        }
      } while (cursor !== "0");
    } catch (error) {
      console.error("[password-reset] sessões não revogadas para userId=%d: %s", userId, error instanceof Error ? error.message : String(error));
    }
    return removed;
  }
}
