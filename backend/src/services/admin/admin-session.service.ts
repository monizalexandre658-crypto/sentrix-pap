import { createHash } from "crypto";
import { getRedis } from "../../lib/redis";
import { redisNamespace } from "../../lib/redis-namespace";

// Sessão de administração: aberta pelo login próprio do /admin (email, palavra-passe e PIN) e ligada a esse
// token. Termina após 15 min sem uso, ou no "Sair", mesmo que o token ainda não tenha expirado.
export const ADMIN_SESSION_IDLE_S = 15 * 60;

export class AdminSessionUnavailableError extends Error {
  constructor() {
    super("Sessão de administração indisponível.");
    this.name = "AdminSessionUnavailableError";
  }
}

function keyFor(userId: number, token: string): string {
  const digest = createHash("sha256").update(token).digest("hex");
  return `${redisNamespace()}:admin_session:${userId}:${digest}`;
}

export const adminSession = {
  async open(userId: number, token: string): Promise<number> {
    try {
      await getRedis().set(keyFor(userId, token), "1", "EX", ADMIN_SESSION_IDLE_S);
    } catch {
      throw new AdminSessionUnavailableError();
    }
    return ADMIN_SESSION_IDLE_S;
  },

  // Ativa? Cada pedido prolonga-a (15 min desde o último uso). Sem Redis, fecha (falha segura).
  async touch(userId: number, token: string): Promise<boolean> {
    try {
      return (await getRedis().expire(keyFor(userId, token), ADMIN_SESSION_IDLE_S)) === 1;
    } catch {
      return false;
    }
  },

  async close(userId: number, token: string): Promise<void> {
    try {
      await getRedis().del(keyFor(userId, token));
    } catch {
      /* expira sozinha */
    }
  },

  // Fecha todas as sessões da conta (ex.: palavra-passe reposta pela administração).
  async closeAll(userId: number): Promise<void> {
    const redis = getRedis();
    const pattern = `${redisNamespace()}:admin_session:${userId}:*`;
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 200);
      if (keys.length) await redis.del(...keys);
      cursor = next;
    } while (cursor !== "0");
  },
};
