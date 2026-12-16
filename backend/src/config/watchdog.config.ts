/**
 * Watchdog L1 — Configuração de Limiares
 *
 * O firmware envia um relatório de saúde (heartbeat) de hora a hora, ou de 30 em 30 min nos modos
 * sensíveis, e declara nesse relatório o intervalo até ao próximo (reportIntervalSec). Para cada
 * dispositivo que declarou o intervalo, o silêncio só é anormal depois de
 *     2 × intervalo + SILENCE_MARGIN_MS   (1 relatório perdido é tolerado; margem para a rede/modem)
 * ou seja 2 h 05 min com 1 h, 1 h 05 min com 30 min (ver silenceThresholdMs).
 *
 * WATCHDOG_COMM_LOST_MS é o limiar para quem ainda não declarou intervalo (firmware antigo, Redis
 * sem o último relatório). Por omissão segue o intervalo normal do firmware (1 h → 125 min).
 *
 * Env vars sobrescrevem os defaults. Exemplo em .env:
 *   WATCHDOG_COMM_LOST_MS=7500000   # 125 min (default)
 *   WATCHDOG_GNSS_LOST_MS=3600000   # 60 min (default)
 *   WATCHDOG_INTERVAL_MS=300000     # 5 min  (default)
 */

/**
 * Silêncio suspeito: com a ignição ligada, roubo declarado, bloqueio de sinal em curso ou a caixa aberta, o
 * dispositivo não dorme e fala a cada 30–60 s; calado mais do que isto já é anormal (ver suspicious-silence.ts).
 * Com o watchdog a correr a cada 5 min, o dono é avisado 10 a 15 min depois do último contacto.
 */
export const SUSPICIOUS_SILENCE_DEFAULT_MS = 10 * 60 * 1000;

/** Margem somada a 2 × intervalo declarado. */
export const SILENCE_MARGIN_MS = 5 * 60 * 1000;

/** Limiar de silêncio de um dispositivo: pelo intervalo que declarou, senão o da configuração. */
export function silenceThresholdMs(reportIntervalSec: number | undefined, defaultMs: number): number {
  if (reportIntervalSec === undefined) return defaultMs;
  return 2 * reportIntervalSec * 1000 + SILENCE_MARGIN_MS;
}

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
  /** Milissegundos sem comunicação antes de COMMUNICATION_LOST, para dispositivos sem intervalo declarado. */
  commLostThresholdMs: number;
  /** Milissegundos sem posição GNSS (enquanto comunica) antes de emitir GNSS_LOST. */
  gnssLostThresholdMs: number;
  /** Intervalo de execução do watchdog em milissegundos. */
  intervalMs: number;
  /** Silêncio suspeito (dispositivo que devia estar acordado). Omisso: SUSPICIOUS_SILENCE_DEFAULT_MS. */
  suspiciousSilenceMs?: number;
}

export function loadWatchdogConfig(): WatchdogConfig {
  return {
    commLostThresholdMs: parseMs("WATCHDOG_COMM_LOST_MS", 125), // default: 125 min (2 × 1 h + 5 min)
    gnssLostThresholdMs: parseMs("WATCHDOG_GNSS_LOST_MS", 60),  // default: 60 min
    intervalMs: parseMs("WATCHDOG_INTERVAL_MS", 5),             // default: 5 min
    suspiciousSilenceMs: parseMs("WATCHDOG_SUSPICIOUS_SILENCE_MS", 10), // default: 10 min
  };
}
