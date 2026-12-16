import type { StoredHealthReport } from "../telemetry/device-health.store";

// Diagnóstico técnico de um dispositivo (F5), a partir de dados reais: último relatório de saúde (Redis),
// datas de contacto, sessão cifrada e eventos que provam que os sensores funcionaram.
// Cada verificação: Normal (OK), Atenção (WARN), Falha (FAIL) ou Sem dados (NODATA) — nunca valores inventados.

export type CheckStatus = "OK" | "WARN" | "FAIL" | "NODATA";
export type CheckGroup = "COMMS" | "POWER" | "NETWORK" | "GNSS" | "STORAGE" | "SENSORS" | "SYSTEM" | "SECURITY";

export interface DiagnosticCheck {
  id: string;
  group: CheckGroup;
  label: string;
  status: CheckStatus;
  value: string | null;
  detail: string;
}

export interface DiagnosticsInput {
  now: Date;
  lastContactAt: Date | null;
  lastGnssAt: Date | null;
  provisioned: boolean;
  health: StoredHealthReport | null;
  session: { cloneSuspected: boolean; lastAdvanceUncertain: boolean } | null;
  /** Último evento de cada sensor (prova de funcionamento), se houver. */
  sensorEvents: { motion: Date | null; tamper: Date | null; obd: Date | null };
}

// Limiares (os do firmware quando existem: lowSupplyMv = 11800 em sxs_power.h).
export const LIMITS = {
  supplyLowMv: 11_800,
  supplyFailMv: 11_000,
  supplyHighMv: 15_000,
  supply24LowMv: 23_500,
  supply24FailMv: 22_000,
  batteryLowMv: 3_700,
  batteryFailMv: 3_500,
  csqWarn: 15,
  csqFail: 10,
  satsOk: 6,
  satsMin: 4,
  storageWarnPct: 80,
  storageFailPct: 95,
  queueWarn: 50,
  queueFail: 500,
  recentBootSec: 10 * 60,
  defaultIntervalSec: 5 * 60,
  staleWarnMs: 60 * 60_000,
  staleFailMs: 24 * 3600_000,
};

function age(from: Date, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - from.getTime()) / 1000));
  if (s < 90) return `há ${s} s`;
  const m = Math.round(s / 60);
  if (m < 90) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dias`;
}

const volts = (mv: number) => `${(mv / 1000).toFixed(2)} V`;

export function evaluateDiagnostics(input: DiagnosticsInput): { overall: CheckStatus; checks: DiagnosticCheck[] } {
  const { now, health } = input;
  const h = health?.health ?? null;
  const interval = health?.reportIntervalSec ?? LIMITS.defaultIntervalSec;
  const checks: DiagnosticCheck[] = [];
  const add = (c: DiagnosticCheck) => checks.push(c);

  // ── Comunicação ──
  if (!input.lastContactAt) {
    add({ id: "contact", group: "COMMS", label: "Contacto com o servidor", status: "NODATA", value: null, detail: input.provisioned ? "Tem credencial mas nunca comunicou." : "Nunca comunicou (ainda sem credencial)." });
  } else {
    const ms = now.getTime() - input.lastContactAt.getTime();
    const okMs = Math.max(3 * interval * 1000, 10 * 60_000);
    add({
      id: "contact", group: "COMMS", label: "Contacto com o servidor",
      status: ms <= okMs ? "OK" : ms <= LIMITS.staleFailMs ? "WARN" : "FAIL",
      value: age(input.lastContactAt, now),
      detail: ms <= okMs ? "A comunicar dentro do intervalo esperado." : `Sem contacto há mais de ${ms <= LIMITS.staleFailMs ? "3 intervalos de relatório" : "24 h"}.`,
    });
  }

  if (!health) {
    add({ id: "report", group: "COMMS", label: "Relatório de saúde", status: "NODATA", value: null, detail: "Ainda não enviou nenhum relatório (ou o último tem mais de 30 dias)." });
  } else {
    const received = new Date(health.receivedAt);
    const ms = now.getTime() - received.getTime();
    add({
      id: "report", group: "COMMS", label: "Relatório de saúde",
      status: ms <= 3 * interval * 1000 ? "OK" : ms <= LIMITS.staleFailMs ? "WARN" : "FAIL",
      value: age(received, now),
      detail: `Intervalo declarado: ${Math.round(interval / 60)} min. Os valores abaixo são deste relatório.`,
    });
  }

  // ── Alimentação ──
  if (typeof h?.supplyMv !== "number") {
    add({ id: "supply", group: "POWER", label: "Alimentação do veículo", status: "NODATA", value: null, detail: "Sem medição da tensão do veículo." });
  } else {
    const mv = h.supplyMv;
    const is24 = mv > 20_000;
    const status: CheckStatus = is24
      ? (mv >= LIMITS.supply24LowMv ? "OK" : mv >= LIMITS.supply24FailMv ? "WARN" : "FAIL")
      : mv > LIMITS.supplyHighMv ? "WARN" : mv >= LIMITS.supplyLowMv ? "OK" : mv >= LIMITS.supplyFailMv ? "WARN" : "FAIL";
    add({
      id: "supply", group: "POWER", label: "Alimentação do veículo", status, value: volts(mv),
      detail: status === "OK" ? `Normal (sistema de ${is24 ? 24 : 12} V).`
        : !is24 && mv > LIMITS.supplyHighMv ? "Tensão alta: verificar o alternador ou a ligação."
        : status === "WARN" ? "Tensão baixa: bateria do veículo fraca ou consumo alto."
        : "Tensão muito baixa: o dispositivo pode passar para a bateria de reserva.",
    });
  }
  if (typeof h?.batteryMv !== "number") {
    add({ id: "battery", group: "POWER", label: "Bateria de reserva", status: "NODATA", value: null, detail: "O firmware ainda não mede a bateria de reserva." });
  } else {
    const mv = h.batteryMv;
    add({
      id: "battery", group: "POWER", label: "Bateria de reserva",
      status: mv >= LIMITS.batteryLowMv ? "OK" : mv >= LIMITS.batteryFailMv ? "WARN" : "FAIL",
      value: volts(mv),
      detail: mv >= LIMITS.batteryLowMv ? "Carregada." : mv >= LIMITS.batteryFailMv ? "A descarregar." : "Quase vazia: o dispositivo pode desligar-se sem alimentação do veículo.",
    });
  }

  // ── Rede móvel ──
  if (typeof h?.registered !== "boolean") {
    add({ id: "registered", group: "NETWORK", label: "Registo na rede móvel", status: "NODATA", value: null, detail: "Sem informação do modem." });
  } else {
    add({ id: "registered", group: "NETWORK", label: "Registo na rede móvel", status: h.registered ? "OK" : "FAIL", value: h.registered ? "Registado" : "Não registado", detail: h.registered ? "O modem está ligado à rede." : "O modem não está registado: verificar o cartão SIM, o APN ou a cobertura." });
  }
  if (typeof h?.csq !== "number") {
    add({ id: "signal", group: "NETWORK", label: "Sinal da rede móvel", status: "NODATA", value: null, detail: "Sem medição do sinal." });
  } else if (h.csq === 99) {
    add({ id: "signal", group: "NETWORK", label: "Sinal da rede móvel", status: "WARN", value: "Desconhecido", detail: "O modem não conseguiu medir o sinal (CSQ 99)." });
  } else {
    add({
      id: "signal", group: "NETWORK", label: "Sinal da rede móvel",
      status: h.csq >= LIMITS.csqWarn ? "OK" : h.csq >= LIMITS.csqFail ? "WARN" : "FAIL",
      value: `CSQ ${h.csq} (≈ ${-113 + 2 * h.csq} dBm)`,
      detail: h.csq >= LIMITS.csqWarn ? "Bom." : h.csq >= LIMITS.csqFail ? "Fraco: os envios podem atrasar." : "Muito fraco: risco de perder a comunicação.",
    });
  }

  // ── GNSS ──
  if (typeof h?.gnssFix !== "boolean") {
    add({ id: "gnss", group: "GNSS", label: "Posição GNSS", status: input.lastGnssAt ? "WARN" : "NODATA", value: input.lastGnssAt ? `Última ${age(input.lastGnssAt, now)}` : null, detail: "O relatório não indica o estado do GNSS." });
  } else {
    const sats = h.gnssSatellites;
    const status: CheckStatus = !h.gnssFix ? "WARN" : typeof sats === "number" && sats < LIMITS.satsOk ? (sats < LIMITS.satsMin ? "WARN" : "OK") : "OK";
    add({
      id: "gnss", group: "GNSS", label: "Posição GNSS", status,
      value: h.gnssFix ? `Com posição${typeof sats === "number" ? ` · ${sats} satélites` : ""}` : `Sem posição${typeof sats === "number" ? ` · ${sats} satélites` : ""}`,
      detail: !h.gnssFix ? "Sem posição neste momento (garagem, túnel ou antena mal colocada)." : typeof sats === "number" && sats < LIMITS.satsOk ? "Posição com poucos satélites: menos precisa." : "Boa receção.",
    });
  }

  // ── Armazenamento e fila ──
  if (typeof h?.storageUsedPct !== "number") {
    add({ id: "storage", group: "STORAGE", label: "Armazenamento interno (LittleFS)", status: "NODATA", value: null, detail: "Sem informação da memória interna." });
  } else {
    const p = h.storageUsedPct;
    add({
      id: "storage", group: "STORAGE", label: "Armazenamento interno (LittleFS)",
      status: p < LIMITS.storageWarnPct ? "OK" : p < LIMITS.storageFailPct ? "WARN" : "FAIL",
      value: `${p} % usado`,
      detail: p < LIMITS.storageWarnPct ? "Com espaço." : p < LIMITS.storageFailPct ? "A encher: confirmar que os envios estão a passar." : "Quase cheio: os registos mais antigos podem perder-se.",
    });
  }
  if (typeof h?.pendingEvents !== "number" && typeof h?.pendingPositions !== "number") {
    add({ id: "queue", group: "STORAGE", label: "Registos por enviar", status: "NODATA", value: null, detail: "Sem informação da fila." });
  } else {
    const q = (h?.pendingEvents ?? 0) + (h?.pendingPositions ?? 0);
    add({
      id: "queue", group: "STORAGE", label: "Registos por enviar",
      status: q <= LIMITS.queueWarn ? "OK" : q <= LIMITS.queueFail ? "WARN" : "FAIL",
      value: `${h?.pendingEvents ?? 0} eventos · ${h?.pendingPositions ?? 0} posições`,
      detail: q <= LIMITS.queueWarn ? "Fila normal." : "A acumular: a comunicação não está a acompanhar.",
    });
  }

  // ── Sensores (o relatório ainda não traz o estado; mostra-se a última prova de funcionamento) ──
  const sensor = (id: string, label: string, at: Date | null, what: string) =>
    add({
      id, group: "SENSORS", label, status: at ? "OK" : "NODATA",
      value: at ? `Último registo ${age(at, now)}` : null,
      detail: at ? `Funcionou: ${what}.` : "O firmware ainda não reporta o estado deste sensor e não há eventos dele.",
    });
  sensor("motion", "Acelerómetro (LIS3DH)", input.sensorEvents.motion, "detetou movimento");
  sensor("tamper", "Interruptor de abertura da caixa", input.sensorEvents.tamper, "detetou abertura");
  sensor("can", "Leitura da rede CAN (OBD)", input.sensorEvents.obd, "detetou atividade na ficha OBD");

  // ── Sistema ──
  add({
    id: "firmware", group: "SYSTEM", label: "Firmware", status: h?.firmwareVersion ? "OK" : "NODATA",
    value: h?.firmwareVersion ?? null, detail: h?.firmwareVersion ? `Modo atual: ${h.mode ?? "não indicado"}.` : "Versão não indicada.",
  });
  if (typeof h?.uptimeSec !== "number") {
    add({ id: "uptime", group: "SYSTEM", label: "Ligado há", status: "NODATA", value: null, detail: "Sem informação." });
  } else {
    add({
      id: "uptime", group: "SYSTEM", label: "Ligado há",
      status: h.uptimeSec < LIMITS.recentBootSec ? "WARN" : "OK",
      value: `${Math.floor(h.uptimeSec / 3600)} h ${Math.floor((h.uptimeSec % 3600) / 60)} min${typeof h.bootCount === "number" ? ` · ${h.bootCount} arranques` : ""}`,
      detail: h.uptimeSec < LIMITS.recentBootSec ? "Reiniciou há pouco: confirmar se foi intencional (corte de energia ou falha)." : "Estável.",
    });
  }

  // ── Segurança ──
  if (!input.session) {
    add({ id: "session", group: "SECURITY", label: "Sessão cifrada", status: "NODATA", value: null, detail: "Ainda sem sessão cifrada com o servidor." });
  } else {
    add({
      id: "session", group: "SECURITY", label: "Sessão cifrada",
      status: input.session.cloneSuspected ? "FAIL" : input.session.lastAdvanceUncertain ? "WARN" : "OK",
      value: input.session.cloneSuspected ? "Possível clonagem" : "Ativa",
      detail: input.session.cloneSuspected ? "A sessão foi usada em paralelo: verificar o equipamento." : input.session.lastAdvanceUncertain ? "Último avanço de sessão incerto." : "Sem sinais de clonagem.",
    });
  }

  // Estado geral: o pior das verificações com dados; sem nenhuma medição, "Sem dados" (nunca "Normal").
  const rank: Record<CheckStatus, number> = { FAIL: 3, WARN: 2, OK: 1, NODATA: 0 };
  const measured = checks.filter((c) => c.status !== "NODATA");
  const overall: CheckStatus = measured.length === 0
    ? "NODATA"
    : measured.reduce<CheckStatus>((w, c) => (rank[c.status] > rank[w] ? c.status : w), "OK");
  return { overall, checks };
}
