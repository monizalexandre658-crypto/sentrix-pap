import "dotenv/config";
import { getRedis } from "./lib/redis";
import { loadWatchdogConfig } from "./config/watchdog.config";
import { runWatchdog } from "./services/watchdog/device-watchdog.service";
import { vehicleModeService } from "./services/mode/vehicle-mode.service";
import { alertEscalationService } from "./services/phonekey/alert-escalation.service";
import { occupantAlertService, OCCUPANT_TICK_MS } from "./services/occupant/occupant-alert.service";
import { eventLedgerService } from "./services/ledger/event-ledger.service";
import { OutboxService } from "./services/outbox.service";
import { subscriptions } from "./services/subscription/subscription.service";
import { deviceAnomalies } from "./services/device-health/device-anomaly.service";
import { EmailService } from "./services/email.service";
import { secretBoxStatus } from "./lib/secret-box";

const rawPort = process.env.PORT;
const PORT = rawPort !== undefined ? Number(rawPort) : 3000;

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(
    `Porta inválida: "${rawPort}". Deve ser um inteiro entre 1 e 65535.`,
  );
  process.exit(1);
}

// Chave dos segredos dos telemóveis-chave: inválida → não arranca; em falta → aviso (usa a derivada do JWT_SECRET).
try {
  const box = secretBoxStatus();
  if (box.mode === "derived") {
    console.warn("[SentriX] PHONE_KEY_ENC_KEY não definida: os segredos dos telemóveis usam uma chave derivada do JWT_SECRET. Defina-a em produção.");
  }
} catch (err) {
  console.error(`[SentriX] ${err instanceof Error ? err.message : String(err)}`);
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

  // Confirma na base real que o ambiente é conhecido, antes de criar qualquer chave Redis.
  // Base desconhecida, DATABASE_URL ausente ou um URL que não corresponde à base ligada: o arranque falha.
  const { prisma } = await import("./lib/prisma");
  const { verifyRuntimeEnvironment } = await import("./lib/redis-namespace");
  const namespace = await verifyRuntimeEnvironment(async () => {
    const rows = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    return rows[0].db;
  });
  console.log(`[SentriX] Ambiente "${namespace}": chaves Redis com o prefixo "${namespace}:".`);

  // Import dinâmico: garante que RedisStore.init() (chamado durante a importação
  // de vehicle-rate-limit.middleware via app → vehicle.routes) só executa depois
  // de o Redis estar em estado 'ready'. Sem isto, SCRIPT LOAD falha com
  // "Stream isn't writeable" e incrementScriptSha fica permanentemente rejeitada.
  const { default: app } = await import("./app");

  const server = app.listen(PORT, () => {
    console.log(`SentriX API running on http://localhost:${PORT}`);
  });

  // ── Outbox worker ────────────────────────────────────────────────────────
  // Processa emails em fila (QUEUED) a cada 30 segundos.
  // Anti-overlap: ignora o tick se o processamento anterior ainda estiver em curso.
  // Erros não param o servidor — são registados e a próxima execução tentará novamente.
  const OUTBOX_INTERVAL_MS = 30_000;
  const outboxService = new OutboxService(new EmailService());
  let outboxRunning = false;
  const outboxTimer = setInterval(async () => {
    if (outboxRunning) return;
    outboxRunning = true;
    try {
      const r = await outboxService.processOutbox();
      if (r.processed > 0) {
        console.log(
          `[SentriX Outbox] processed=${r.processed} accepted=${r.accepted} ` +
            `failed=${r.failed} unknown=${r.unknown} skipped=${r.skipped}`,
        );
      }
    } catch (err) {
      console.error(
        "[SentriX Outbox] Erro inesperado:",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      outboxRunning = false;
    }
  }, OUTBOX_INTERVAL_MS);
  console.log(`[SentriX Outbox] Worker iniciado (intervalo=${OUTBOX_INTERVAL_MS / 1000}s).`);

  // ── Watchdog L1 ──────────────────────────────────────────────────────────
  // Limiar por dispositivo pelo intervalo do relatório de saúde — ver src/config/watchdog.config.ts.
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
            `alerts=${r.alertsQueued} checked=${r.devicesChecked} errors=${r.errors}`,
        );
      }
      // Motor de modos: prazos vencidos voltam a Protegido (com email ao dono).
      const expired = await vehicleModeService.expireAllDue();
      if (expired > 0) console.log(`[SentriX Modos] prazos terminados=${expired}`);
      // Cadeia de avisos: alertas não confirmados pelo dono em 10 min vão aos guardiões.
      const escalated = await alertEscalationService.escalateDue();
      if (escalated > 0) console.log(`[SentriX Avisos] enviados aos guardiões=${escalated}`);
      // Caixa negra verificável: sela os eventos novos na cadeia de hashes de cada veículo.
      const sealed = await eventLedgerService.sealPending();
      if (sealed > 0) console.log(`[SentriX Caixa negra] eventos selados=${sealed}`);
      // Anuidades: cria a renovação e avisa o cliente (30 dias antes do fim e depois).
      const renewals = await subscriptions.processDue();
      if (renewals > 0) console.log(`[SentriX Anuidades] avisos=${renewals}`);
      // Fase B: anomalias físicas do dispositivo (avisa o dono uma vez; fecha sozinha quando passa).
      const anomalies = await deviceAnomalies.scan();
      if (anomalies.opened > 0 || anomalies.resolved > 0) console.log(`[SentriX Anomalias] abertas=${anomalies.opened} resolvidas=${anomalies.resolved}`);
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
      `comm_threshold_default=${watchdogConfig.commLostThresholdMs / 60000}min, ` +
      `gnss_threshold=${watchdogConfig.gnssLostThresholdMs / 60000}min).`,
  );

  // ── "Ninguém fica para trás" ─────────────────────────────────────────────
  // Ciclo rápido (15 s) só para a escada de avisos de quem ficou no carro: o watchdog (5 min) é lento demais.
  let occupantRunning = false;
  const occupantTimer = setInterval(async () => {
    if (occupantRunning) return;
    occupantRunning = true;
    try {
      const n = await occupantAlertService.tick();
      if (n > 0) console.log(`[SentriX Ocupante] degraus da escada de avisos=${n}`);
    } catch (err) {
      console.error("[SentriX Ocupante] Erro inesperado:", err instanceof Error ? err.message : String(err));
    } finally {
      occupantRunning = false;
    }
  }, OCCUPANT_TICK_MS);

  // Encerramento gracioso: fecha o servidor HTTP e depois desliga o Redis.
  function shutdown(signal: string) {
    console.log(`[SentriX] Sinal ${signal} recebido. A encerrar...`);
    clearInterval(outboxTimer);
    clearInterval(watchdogTimer);
    clearInterval(occupantTimer);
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
