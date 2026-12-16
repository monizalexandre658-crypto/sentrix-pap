// Último relatório de saúde de cada dispositivo, no Redis (sem alterar o esquema da base).
//
// Guarda-se só o último: o histórico relevante fica nos eventos (COMMUNICATION_LOST/RECOVERED, …).
// O intervalo declarado (reportIntervalSec) é o que o watchdog usa para saber quando o silêncio é anormal.
// Se o Redis falhar, o heartbeat continua a ser aceite (o contacto fica registado na base) e o
// watchdog usa o limiar por omissão da configuração.

import { getRedis } from "../../lib/redis";
import { redisNamespace } from "../../lib/redis-namespace";
import type { HeartbeatReport, DeviceHealth } from "./telemetry-validation";

// Prefixo do ambiente (sentrix / sentrix_test): as duas bases nunca partilham chaves.
export const healthKey = (deviceId: number) => `${redisNamespace()}:device_health:${deviceId}`;
const KEY = healthKey;
const TTL_SEC = 30 * 24 * 3600;   // 30 dias

export interface StoredHealthReport {
  receivedAt: string;             // hora do servidor
  reportIntervalSec: number | null;
  health: DeviceHealth | null;
}

export async function saveHealthReport(deviceId: number, report: HeartbeatReport, serverNow: Date): Promise<void> {
  const value: StoredHealthReport = {
    receivedAt: serverNow.toISOString(),
    reportIntervalSec: report.reportIntervalSec ?? null,
    health: report.health ?? null,
  };
  await getRedis().set(KEY(deviceId), JSON.stringify(value), "EX", TTL_SEC);
}

export async function getHealthReport(deviceId: number): Promise<StoredHealthReport | null> {
  const raw = await getRedis().get(KEY(deviceId));
  return raw ? parse(raw) : null;
}

// Intervalos declarados de vários dispositivos (um só pedido ao Redis). Sem valor → ausente do mapa.
export async function getReportIntervals(deviceIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (deviceIds.length === 0) return out;
  const raws = await getRedis().mget(...deviceIds.map(KEY));
  raws.forEach((raw, i) => {
    const r = raw ? parse(raw) : null;
    if (r && typeof r.reportIntervalSec === "number") out.set(deviceIds[i], r.reportIntervalSec);
  });
  return out;
}

function parse(raw: string): StoredHealthReport | null {
  try {
    const v = JSON.parse(raw) as StoredHealthReport;
    return v && typeof v.receivedAt === "string" ? v : null;
  } catch {
    return null;
  }
}

// Vários relatórios de uma vez (um só pedido ao Redis). Sem relatório → ausente do mapa.
export async function getHealthReports(deviceIds: number[]): Promise<Map<number, StoredHealthReport>> {
  const out = new Map<number, StoredHealthReport>();
  if (deviceIds.length === 0) return out;
  const raws = await getRedis().mget(...deviceIds.map(KEY));
  raws.forEach((raw, i) => {
    const r = raw ? parse(raw) : null;
    if (r) out.set(deviceIds[i], r);
  });
  return out;
}
