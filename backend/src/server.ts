import "dotenv/config";
import { getRedis } from "./lib/redis";
import { loadWatchdogConfig } from "./config/watchdog.config";
import { runWatchdog } from "./services/watchdog/device-watchdog.service";

const rawPort = process.env.PORT;
const PORT = rawPort !== undefined ? Number(rawPort) : 3000;

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(
    `Porta inválida: "${rawPort}". Deve ser um inteiro entre 1 e 65535.`,
  );
  process.exit(1);
}

// Aguarda que o cliente Redis emita 'ready' antes de resolver.
// Tempo limite: 5 s — acima do connectTimeout do ioredis (3 s) para
// dar margem ao TCP connect + ready check (comando INFO).
// Limpa todos os listeners em qualquer caminho de saída.
function waitForRedisReady(
  redis: ReturnType<typeof getRedis>,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (redis.status === "ready") {
      resolve();
      return;
    }

    const STARTUP_TIMEOUT_MS = 5_000;

    const timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `[SentriX] Tempo limite de ligação Redis excedido (${STARTUP_TIMEOUT_MS} ms). ` +
            "Verifique se o servidor Redis está acessível.",
        ),
      );
    }, STARTUP_TIMEOUT_MS);

    function cleanup() {
      clearTimeout(timer);
      redis.off("ready", onReady);
      redis.off("error", onError);
      redis.off("end", onEnd);
    }

    function onReady() {
      cleanup();
      resolve();
    }
    function onError(err: Error) {
      cleanup();
      reject(err);
    }
    function onEnd() {
      cleanup();
      reject(
        new Error("[SentriX] Ligação Redis encerrada antes de ficar pronta."),
      );
    }

    redis.once("ready", onReady);
    redis.once("error", onError);
    redis.once("end", onEnd);
  });
}

async function main(): Promise<void> {
  // getRedis() lança sincronamente se REDIS_URL estiver ausente.
  const redis = getRedis();

  // lazyConnect: true — ioredis não inicia a ligação TCP automaticamente.
  // É necessário chamar connect() explicitamente para que waitForRedisReady
  // possa observar o evento 'ready'. Erros de ligação chegam via evento 'error'.
  if (redis.status === "wait") {
    redis.connect().catch(() => {
      // Erros de ligação são propagados via evento 'error', tratado em waitForRedisReady.
    });
  }

  // Bloqueia até o Redis confirmar que está pronto, ou falha rapidamente.
  // O servidor HTTP não começa a aceitar pedidos antes deste ponto.
  await waitForRedisReady(redis);
  console.log("[SentriX] Redis pronto. A iniciar servidor HTTP...");

  // Import dinâmico: garante que RedisStore.init() (chamado durante a importação
  // de vehicle-rate-limit.middleware via app → vehicle.routes) só executa depois
  // de o Redis estar em estado 'ready'. Sem isto, SCRIPT LOAD falha com
  // "Stream isn't writeable" e incrementScriptSha fica permanentemente rejeitada.
  const { default: app } = await import("./app");

  const server = app.listen(PORT, () => {
    console.log(`SentriX API running on http://localhost:${PORT}`);
  });

  // ── Watchdog L1 ──────────────────────────────────────────────────────────
  // Limiares PROVISÓRIOS — ver src/config/watchdog.config.ts.
  // Frequência de heartbeat do firmware ainda não definida.
  const watchdogConfig = loadWatchdogConfig();
  let watchdogRunning = false;
  const watchdogTimer = setInterval(async () => {
    if (watchdogRunning) return; // anti-overlap: ignora se execução anterior ainda decorre
    watchdogRunning = true;
    try {
      const r = await runWatchdog(watchdogConfig);
      if (r.commLostCreated > 0 || r.gnssLostCreated > 0) {
        console.log(
          `[SentriX Watchdog] comm_lost=${r.commLostCreated} gnss_lost=${r.gnssLostCreated} ` +
            `checked=${r.devicesChecked} errors=${r.errors}`,
        );
      }
    } catch (err) {
      // Erros inesperados do runWatchdog não devem parar o servidor
      console.error(
        "[SentriX Watchdog] Erro inesperado:",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      watchdogRunning = false;
    }
  }, watchdogConfig.intervalMs);
  console.log(
    `[SentriX Watchdog] Iniciado (intervalo=${watchdogConfig.intervalMs / 1000}s, ` +
      `comm_threshold=${watchdogConfig.commLostThresholdMs / 60000}min, ` +
      `gnss_threshold=${watchdogConfig.gnssLostThresholdMs / 60000}min).`,
  );

  // Encerramento gracioso: fecha o servidor HTTP e depois desliga o Redis.
  function shutdown(signal: string) {
    console.log(`[SentriX] Sinal ${signal} recebido. A encerrar...`);
    clearInterval(watchdogTimer);
    server.close(() => {
      redis.quit().finally(() => {
        console.log("[SentriX] Ligação Redis encerrada. Processo terminado.");
        process.exit(0);
      });
    });
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  console.error(
    "[SentriX] Falha no arranque:",
    err instanceof Error ? err.message : String(err),
  );
  process.exit(1);
});
