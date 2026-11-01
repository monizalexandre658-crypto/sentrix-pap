import Redis from "ioredis";

// Singleton lazy: o cliente é criado apenas na primeira chamada a getRedis().
// Isto permite que ficheiros que importam `app` (ex.: testes) o façam sem
// REDIS_URL definida. O servidor real valida REDIS_URL em server.ts, antes
// de começar a aceitar pedidos.
let _redis: Redis | null = null;

export function getRedis(): Redis {
  if (_redis !== null) return _redis;

  const redisUrl = process.env.REDIS_URL;

  if (typeof redisUrl !== "string" || redisUrl.length === 0) {
    throw new Error(
      "[SentriX] REDIS_URL não está definida. " +
        "Configure REDIS_URL no ficheiro .env para utilizar o rate limiting distribuído.",
    );
  }

  _redis = new Redis(redisUrl, {
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    connectTimeout: 3_000,
    lazyConnect: true,
    enableReadyCheck: true,
    retryStrategy: (times) => Math.min(times * 500, 30_000),
  });

  _redis.on("error", (err: Error) => {
    console.error("[SentriX] Erro na ligação Redis:", err.message);
  });

  _redis.on("connect", () => {
    console.log("[SentriX] Ligação Redis estabelecida.");
  });

  _redis.on("close", () => {
    console.warn("[SentriX] Ligação Redis encerrada.");
  });

  return _redis;
}
