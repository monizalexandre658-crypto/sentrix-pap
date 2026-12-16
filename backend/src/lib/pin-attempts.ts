import { randomUUID } from "crypto";
import { getRedis } from "./redis";
import { redisNamespace } from "./redis-namespace";

// Tentativas de PIN por utilizador, partilhadas por todas as instâncias através do Redis.
//
// Cada verificação reserva uma vaga ANTES do bcrypt, num ZSET com um identificador único por pedido:
//   - PIN errado: a reserva fica e conta durante a janela;
//   - PIN certo: só a reserva desse pedido é removida (ZREM). Nunca se apaga o contador inteiro,
//     por isso um acerto não devolve tentativas a pedidos errados que estejam a decorrer ao mesmo tempo;
//   - limite atingido: a tentativa é recusada sem bcrypt.
// No máximo PIN_MAX_ATTEMPTS reservas (erros + verificações em curso) existem em qualquer janela.
//
// Verificações demoradas: a reserva conta desde o início, por isso um pedido lento ocupa a vaga enquanto decorre
// e impede que outros a usem. Se um pedido nunca terminar (processo interrompido), a reserva fica a contar
// como erro até sair da janela: falha do lado seguro.
export const PIN_MAX_ATTEMPTS = 5;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

export class PinAttemptStoreUnavailableError extends Error {
  constructor() {
    super("Serviço temporariamente indisponível. Tente novamente mais tarde.");
    this.name = "PinAttemptStoreUnavailableError";
  }
}

// A janela só pode ser encurtada nos testes (sentrix_test), para testar a expiração sem esperar 15 minutos.
export function pinAttemptWindowMs(): number {
  const override = Number(process.env.PIN_ATTEMPT_WINDOW_MS);
  if (redisNamespace() === "sentrix_test" && Number.isInteger(override) && override > 0) {
    return override;
  }
  return DEFAULT_WINDOW_MS;
}

export function pinAttemptKey(userId: number): string {
  return `${redisNamespace()}:pin_fail:${userId}`;
}

// Atómico: o Redis executa o script inteiro sem intercalar outros comandos, mesmo com várias instâncias.
// A hora vem do próprio Redis (TIME), para que relógios diferentes entre instâncias não alterem a janela.
const RESERVE_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
local max = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local count = redis.call('ZCARD', KEYS[1])
if count >= max then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  local retry = tonumber(oldest[2]) + window - now
  if retry < 0 then retry = 0 end
  return {0, retry}
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return {1, 0}
`;

export type PinAttemptReservation =
  | { allowed: true; id: string }
  | { allowed: false; retryAfterMs: number };

export async function reservePinAttempt(userId: number): Promise<PinAttemptReservation> {
  const id = randomUUID();
  let result: unknown;
  try {
    result = await getRedis().eval(
      RESERVE_SCRIPT,
      1,
      pinAttemptKey(userId),
      String(pinAttemptWindowMs()),
      String(PIN_MAX_ATTEMPTS),
      id,
    );
  } catch (error) {
    console.error(
      "[SentriX] Redis indisponível para as tentativas de PIN:",
      error instanceof Error ? error.message : String(error),
    );
    throw new PinAttemptStoreUnavailableError();
  }

  const [allowed, retryAfterMs] = result as [number, number];
  return allowed === 1 ? { allowed: true, id } : { allowed: false, retryAfterMs: Number(retryAfterMs) };
}

// Remove só a reserva deste pedido. Se falhar, a reserva fica a contar como erro (lado seguro).
export async function releasePinAttempt(userId: number, reservationId: string): Promise<void> {
  try {
    await getRedis().zrem(pinAttemptKey(userId), reservationId);
  } catch (error) {
    console.error(
      "[SentriX] Não foi possível libertar uma reserva de tentativa de PIN; continua a contar até expirar:",
      error instanceof Error ? error.message : String(error),
    );
  }
}
