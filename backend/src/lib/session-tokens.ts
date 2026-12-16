import { randomUUID } from "crypto";
import { getRedis } from "./redis";
import { redisNamespace } from "./redis-namespace";
import { signSessionClaims, UUID_REGEX, type SessionClaims } from "./jwt";

// Sessões de autenticação no Redis (V3).
//
// Cada login real cria um Hash <ns>:session:<sid> com userId, authTime e currentJti, que expira
// exatamente em authTime + 7 dias (PEXPIREAT). O desbloqueio por PIN troca o currentJti de forma atómica
// e nunca mexe no prazo: a sessão acaba sempre 7 dias depois do login, por mais desbloqueios que haja.
//
// A hora vem sempre do Redis (TIME): authTime, iat e exp partilham a mesma referência.
export const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const ACCESS_TOKEN_SECONDS = 3600;

export class SessionStoreUnavailableError extends Error {
  constructor() {
    super("Serviço temporariamente indisponível. Tente novamente mais tarde.");
    this.name = "SessionStoreUnavailableError";
  }
}

export function sessionKey(sid: string): string {
  return `${redisNamespace()}:session:${sid}`;
}

// Validações comuns aos três scripts: tudo é verificado antes da primeira escrita,
// para que argumentos inválidos nunca deixem escritas a meio.
const LUA_PRELUDE = `
local UUID = '^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$'
local MAX_ALLOWED = ${SESSION_MAX_MS}
local function isInt(v) return type(v) == 'string' and #v <= 15 and string.match(v, '^%d+$') ~= nil end
local function isUuid(v) return type(v) == 'string' and string.match(v, UUID) ~= nil end
local function keyOk(k)
  local id = string.match(k, '^sentrix:session:(.+)$') or string.match(k, '^sentrix_test:session:(.+)$')
  return id ~= nil and isUuid(id)
end
local function maxOk(v) return isInt(v) and tonumber(v) >= 1000 and tonumber(v) <= MAX_ALLOWED end
local function nowMs()
  local t = redis.call('TIME')
  return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
-- Estado da sessão comparado com o JWT. Devolve o prazo absoluto e a hora do Redis, ou o motivo da recusa.
local function checkSession(key, userId, authTime, jti, maxMs)
  if redis.call('EXISTS', key) == 0 then return nil, 'SESSION_NOT_FOUND' end
  local s = redis.call('HMGET', key, 'userId', 'authTime', 'currentJti')
  if not s[1] or not s[2] or not s[3] or not isInt(s[2]) then return nil, 'SESSION_CORRUPT' end
  local deadline = tonumber(s[2]) + tonumber(maxMs)
  -- O prazo tem de ser exatamente authTime + 7 dias: sem TTL, ou com outro TTL, a sessão é recusada.
  local expireAt = redis.call('PEXPIRETIME', key)
  if expireAt < 0 or expireAt ~= deadline then return nil, 'TTL_INVALID' end
  if s[1] ~= userId then return nil, 'USER_MISMATCH' end
  if s[2] ~= authTime then return nil, 'AUTHTIME_MISMATCH' end
  local now = nowMs()
  if now >= deadline then return nil, 'SESSION_EXPIRED' end
  if s[3] ~= jti then return nil, 'TOKEN_REPLACED' end
  return { deadline = deadline, now = now }, nil
end
`;

// session_create.lua — KEYS[1] = sessão; ARGV = userId, jti, maxMs
export const SESSION_CREATE_LUA = `${LUA_PRELUDE}
if not keyOk(KEYS[1]) or not isInt(ARGV[1]) or #ARGV[1] > 12 or tonumber(ARGV[1]) < 1
   or not isUuid(ARGV[2]) or not maxOk(ARGV[3]) then
  return {'BAD_ARGS'}
end
if redis.call('EXISTS', KEYS[1]) == 1 then return {'SESSION_EXISTS'} end
local now = nowMs()
redis.call('HSET', KEYS[1], 'userId', ARGV[1], 'authTime', tostring(now), 'currentJti', ARGV[2])
redis.call('PEXPIREAT', KEYS[1], now + tonumber(ARGV[3]))
return {'OK', now}
`;

// session_peek.lua (só leitura) — KEYS[1]; ARGV = userId, authTime, jti, maxMs
export const SESSION_PEEK_LUA = `${LUA_PRELUDE}
if not keyOk(KEYS[1]) or not isInt(ARGV[1]) or #ARGV[1] > 12 or not isInt(ARGV[2])
   or not isUuid(ARGV[3]) or not maxOk(ARGV[4]) then
  return {'BAD_ARGS'}
end
local state, reason = checkSession(KEYS[1], ARGV[1], ARGV[2], ARGV[3], ARGV[4])
if not state then return {reason} end
return {'OK', state.now, state.deadline}
`;

// session_rotate.lua — KEYS[1]; ARGV = userId, authTime, presentedJti, newJti, maxMs, newExpMs
export const SESSION_ROTATE_LUA = `${LUA_PRELUDE}
if not keyOk(KEYS[1]) or not isInt(ARGV[1]) or #ARGV[1] > 12 or not isInt(ARGV[2])
   or not isUuid(ARGV[3]) or not isUuid(ARGV[4]) or ARGV[3] == ARGV[4]
   or not maxOk(ARGV[5]) or not isInt(ARGV[6]) then
  return {'BAD_ARGS'}
end
local state, reason = checkSession(KEYS[1], ARGV[1], ARGV[2], ARGV[3], ARGV[5])
if not state then return {reason} end
local newExp = tonumber(ARGV[6])
if newExp > state.deadline or newExp <= state.now then return {'EXP_INVALID'} end
-- Única escrita: o HSET não altera o prazo da chave.
redis.call('HSET', KEYS[1], 'currentJti', ARGV[4])
return {'OK'}
`;

async function runScript(script: string, key: string, args: string[]): Promise<unknown[]> {
  try {
    return (await getRedis().eval(script, 1, key, ...args)) as unknown[];
  } catch (error) {
    console.error(
      "[SentriX] Redis indisponível para as sessões:",
      error instanceof Error ? error.message : String(error),
    );
    throw new SessionStoreUnavailableError();
  }
}

// Login real (palavra-passe ou Google): cria a sessão e devolve o primeiro token (1 hora).
export async function createSessionToken(userId: number): Promise<string> {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("userId inválido para criar sessão.");

  const sid = randomUUID();
  const jti = randomUUID();
  const [status, authTime] = await runScript(SESSION_CREATE_LUA, sessionKey(sid), [
    String(userId),
    jti,
    String(SESSION_MAX_MS),
  ]);
  if (status !== "OK" || typeof authTime !== "number") {
    throw new Error(`Não foi possível criar a sessão (${String(status)}).`);
  }

  const iat = Math.floor(authTime / 1000);
  const exp = Math.min(iat + ACCESS_TOKEN_SECONDS, Math.floor((authTime + SESSION_MAX_MS) / 1000));
  return signSessionClaims({ userId, sid, jti, authTime, iat, exp });
}

export type SessionCheck =
  | { ok: true; nowMs: number; deadlineMs: number }
  | { ok: false; reason: string };

// Verificação só de leitura, antes do PIN: um token inválido não gasta tentativas de PIN.
export async function peekSession(claims: SessionClaims): Promise<SessionCheck> {
  const result = await runScript(SESSION_PEEK_LUA, sessionKey(claims.sid), [
    String(claims.userId),
    String(claims.authTime),
    claims.jti,
    String(SESSION_MAX_MS),
  ]);
  if (result[0] === "OK") return { ok: true, nowMs: Number(result[1]), deadlineMs: Number(result[2]) };
  return { ok: false, reason: String(result[0]) };
}

// Token do desbloqueio: mesma sessão, jti novo, e nunca para além do prazo absoluto.
// exp é arredondado para baixo, por isso exp * 1000 nunca passa do prazo, nem nos últimos milissegundos.
export function prepareUnlockToken(
  claims: SessionClaims,
  check: { nowMs: number; deadlineMs: number },
): { token: string; jti: string; expMs: number } | null {
  if (!UUID_REGEX.test(claims.sid)) return null;
  const iat = Math.floor(check.nowMs / 1000);
  const exp = Math.min(iat + ACCESS_TOKEN_SECONDS, Math.floor(check.deadlineMs / 1000));
  if (exp <= iat) return null; // a sessão está a menos de um segundo do fim
  const jti = randomUUID();
  const token = signSessionClaims({ userId: claims.userId, sid: claims.sid, jti, authTime: claims.authTime, iat, exp });
  return { token, jti, expMs: exp * 1000 };
}

// Troca atómica: só um pedido por token consegue mudar o currentJti.
export async function rotateSessionJti(claims: SessionClaims, newJti: string, newExpMs: number): Promise<string> {
  const result = await runScript(SESSION_ROTATE_LUA, sessionKey(claims.sid), [
    String(claims.userId),
    String(claims.authTime),
    claims.jti,
    newJti,
    String(SESSION_MAX_MS),
    String(newExpMs),
  ]);
  return String(result[0]);
}
