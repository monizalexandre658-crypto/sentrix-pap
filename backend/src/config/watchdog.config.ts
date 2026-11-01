/**
 * Watchdog L1 — Configuração de Limiares
 *
 * ATENÇÃO — VALORES PROVISÓRIOS
 * A frequência de heartbeat do firmware SentriX não está definida na versão
 * actual. Os valores abaixo são estimativas conservadoras baseadas na janela
 * de aceitação de timestamp (HEARTBEAT_MAX_PAST_MS = 15 min em
 * telemetry-validation.ts). NÃO usar em produção com hardware real sem
 * primeiro confirmar a frequência do firmware e ajustar os limiares.
 *
 * OBRIGATÓRIO antes de utilização com hardware real:
 *   1. Confirmar a frequência de heartbeat configurada no firmware.
 *   2. Ajustar WATCHDOG_COMM_LOST_MS para pelo menos 3× essa frequência.
 *   3. Decidir o comportamento para veículos parados em garagem (WATCHDOG_GNSS_LOST_MS).
 *   4. Validar que os limiares não geram alertas durante testes de campo normais.
 *
 * Env vars sobrescrevem os defaults. Exemplo em .env:
 *   WATCHDOG_COMM_LOST_MS=2700000   # 45 min (default)
 *   WATCHDOG_GNSS_LOST_MS=3600000   # 60 min (default)
 *   WATCHDOG_INTERVAL_MS=300000     # 5 min  (default)
 */

function parseMs(envName: string, defaultMin: number): number {
  const raw = process.env[envName];
  if (raw === undefined) return defaultMin * 60 * 1000;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 60_000) {
    throw new Error(
      `[SentriX Watchdog] ${envName} inválido: "${raw}". ` +
        `Deve ser um inteiro em milissegundos >= 60000 (1 minuto).`,
    );
  }
  return n;
}

export interface WatchdogConfig {
  /** Milissegundos sem comunicação antes de emitir COMMUNICATION_LOST. PROVISÓRIO. */
  commLostThresholdMs: number;
  /** Milissegundos sem posição GNSS (enquanto comunica) antes de emitir GNSS_LOST. PROVISÓRIO. */
  gnssLostThresholdMs: number;
  /** Intervalo de execução do watchdog em milissegundos. */
  intervalMs: number;
}

export function loadWatchdogConfig(): WatchdogConfig {
  return {
    commLostThresholdMs: parseMs("WATCHDOG_COMM_LOST_MS", 45),  // default: 45 min
    gnssLostThresholdMs: parseMs("WATCHDOG_GNSS_LOST_MS", 60),  // default: 60 min
    intervalMs: parseMs("WATCHDOG_INTERVAL_MS", 5),             // default: 5 min
  };
}
