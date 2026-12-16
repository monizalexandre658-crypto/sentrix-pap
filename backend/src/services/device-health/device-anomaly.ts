// Fase B da autonomia: anomalias físicas do dispositivo, vistas pelo cliente.
//
// Parte das mesmas verificações do diagnóstico da administração (services/admin/diagnostics.ts), mas só fica com o
// que (1) é físico, (2) o próprio sistema não consegue corrigir sozinho e (3) justifica uma visita do técnico. As falhas
// de software (memória cheia, fila de envios) ficam para a correção automática (fase A) e não aparecem aqui.
//
// Cada regra pede que a condição se mantenha durante algum tempo antes de avisar: uma garagem fechada ou um túnel não
// podem gerar um aviso ao cliente.
import type { DiagnosticCheck } from "../admin/diagnostics";
import type { DeviceHealth } from "../telemetry/telemetry-validation";

const MIN = 60_000;
const HOUR = 60 * MIN;

export type AnomalyCode = "CONTACT_LOST" | "SUPPLY_LOW" | "BACKUP_BATTERY_LOW" | "NETWORK_UNREGISTERED" | "SIGNAL_VERY_WEAK" | "GNSS_NO_FIX";

export interface AnomalyRule {
  code: AnomalyCode;
  /** Quanto tempo a condição tem de durar antes de avisar o cliente. */
  persistMs: number;
  title: string;
  /** Texto para o cliente: o que se passa e o que pode ser, sem jargão. */
  text: string;
}

export const ANOMALY_RULES: Record<AnomalyCode, AnomalyRule> = {
  CONTACT_LOST: {
    code: "CONTACT_LOST", persistMs: 0,
    title: "O dispositivo deixou de comunicar",
    text: "Não recebemos notícias do dispositivo há mais de 24 horas. Se o carro está a ser usado normalmente, pode ser a alimentação ou a ligação do dispositivo.",
  },
  SUPPLY_LOW: {
    code: "SUPPLY_LOW", persistMs: 15 * MIN,
    title: "Problema na alimentação do dispositivo",
    text: "O dispositivo está a receber muito pouca tensão do carro. Pode ser a ligação à bateria ou a própria bateria do carro.",
  },
  BACKUP_BATTERY_LOW: {
    code: "BACKUP_BATTERY_LOW", persistMs: HOUR,
    title: "Bateria de reserva do dispositivo quase vazia",
    text: "A bateria de reserva está quase vazia. Sem ela, o dispositivo desliga-se se cortarem a alimentação do carro.",
  },
  NETWORK_UNREGISTERED: {
    code: "NETWORK_UNREGISTERED", persistMs: HOUR,
    title: "O dispositivo não se liga à rede móvel",
    text: "O dispositivo não consegue ligar-se à rede móvel. Pode ser o cartão SIM ou a antena.",
  },
  SIGNAL_VERY_WEAK: {
    code: "SIGNAL_VERY_WEAK", persistMs: 6 * HOUR,
    title: "Sinal da rede móvel muito fraco",
    text: "O sinal está muito fraco há várias horas. Pode ser a antena ou o sítio onde o dispositivo foi montado.",
  },
  GNSS_NO_FIX: {
    code: "GNSS_NO_FIX", persistMs: 24 * HOUR,
    title: "O dispositivo não consegue obter a posição (GPS)",
    text: "O dispositivo está há mais de um dia sem conseguir saber a posição. Se o carro não está numa garagem fechada, a antena pode estar desligada ou mal colocada.",
  },
};

export const ANOMALY_CODES = Object.keys(ANOMALY_RULES) as AnomalyCode[];

export function isAnomalyCode(value: unknown): value is AnomalyCode {
  return typeof value === "string" && (ANOMALY_CODES as string[]).includes(value);
}

/**
 * Condições presentes agora (ainda sem contar o tempo que duram).
 * Sem contacto há mais de 24 h, o último relatório já é velho: só conta a falta de contacto.
 */
export function detectAnomalies(checks: DiagnosticCheck[], health: DeviceHealth | null): AnomalyCode[] {
  const status = (id: string) => checks.find((c) => c.id === id)?.status ?? "NODATA";
  if (status("contact") === "FAIL") return ["CONTACT_LOST"];
  const found: AnomalyCode[] = [];
  if (status("supply") === "FAIL") found.push("SUPPLY_LOW");
  if (status("battery") === "FAIL") found.push("BACKUP_BATTERY_LOW");
  if (status("registered") === "FAIL") found.push("NETWORK_UNREGISTERED");
  // Sem registo na rede, o sinal fraco é consequência: um só aviso.
  else if (status("signal") === "FAIL") found.push("SIGNAL_VERY_WEAK");
  // Só quando o relatório diz mesmo que não há posição (não quando o firmware não o indica).
  if (health?.gnssFix === false) found.push("GNSS_NO_FIX");
  return found;
}
