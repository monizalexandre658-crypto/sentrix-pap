

export type ValidationResult =
  | { ok: true }
  | { ok: false; code: string; message: string };

const POSITION_ID_PATTERN = /^[a-zA-Z0-9_\-]{1,64}$/;
const MAX_PAST_MS = 72 * 60 * 60 * 1000;   // 72 hours
const MAX_FUTURE_MS = 5 * 60 * 1000;        // 5 minutes
const HEARTBEAT_MAX_PAST_MS = 15 * 60 * 1000; // 15 minutes
// Exige fuso horário explícito: sem ele a data dependeria do fuso do servidor.
const ISO_8601_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

export function validateDeviceTimestamp(
  raw: unknown,
  maxPastMs = MAX_PAST_MS,
): ValidationResult {
  if (typeof raw !== "string" || raw.length === 0) {
    return { ok: false, code: "VALIDATION_ERROR", message: "deviceTimestamp é obrigatório." };
  }

  const ts = new Date(raw);

  if (!ISO_8601_WITH_ZONE.test(raw) || isNaN(ts.getTime())) {
    return { ok: false, code: "VALIDATION_ERROR", message: "deviceTimestamp é uma data inválida." };
  }

  const now = Date.now();
  const diff = now - ts.getTime();

  if (diff > maxPastMs) {
    return { ok: false, code: "TIMESTAMP_TOO_OLD", message: "deviceTimestamp excede a janela de retenção." };
  }

  if (ts.getTime() - now > MAX_FUTURE_MS) {
    return { ok: false, code: "TIMESTAMP_FUTURE", message: "deviceTimestamp está no futuro." };
  }

  return { ok: true };
}

export function validateHeartbeatTimestamp(raw: unknown): ValidationResult {
  return validateDeviceTimestamp(raw, HEARTBEAT_MAX_PAST_MS);
}

export interface LocationFields {
  deviceSerial?: unknown;
  positionId?: unknown;
  deviceTimestamp?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  accuracy?: unknown;
  speed?: unknown;
  heading?: unknown;
  hdop?: unknown;
  satellites?: unknown;
}

export interface ValidatedLocation {
  positionId: string;
  deviceTimestamp: Date;
  latitude: number;
  longitude: number;
  accuracy?: number;
  speed?: number;
  heading?: number;
  hdop?: number;
  satellites?: number;
}

export function validateLocationFields(
  body: LocationFields,
  authenticatedSerial: string,
): { ok: true; data: ValidatedLocation } | { ok: false; code: string; message: string } {
  // deviceSerial consistency check
  if (typeof body.deviceSerial === "string" && body.deviceSerial !== authenticatedSerial) {
    return { ok: false, code: "VALIDATION_ERROR", message: "deviceSerial não corresponde ao token." };
  }

  // positionId
  if (typeof body.positionId !== "string" || !POSITION_ID_PATTERN.test(body.positionId)) {
    return { ok: false, code: "VALIDATION_ERROR", message: "positionId inválido (1–64 chars, [a-zA-Z0-9_-])." };
  }

  // deviceTimestamp
  const tsResult = validateDeviceTimestamp(body.deviceTimestamp);
  if (!tsResult.ok) return tsResult;
  const deviceTimestamp = new Date(body.deviceTimestamp as string);

  // latitude
  const lat = Number(body.latitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { ok: false, code: "VALIDATION_ERROR", message: "latitude inválida ([-90, 90])." };
  }

  // longitude
  const lon = Number(body.longitude);
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    return { ok: false, code: "VALIDATION_ERROR", message: "longitude inválida ([-180, 180])." };
  }

  // Optional numeric fields
  const optResult = validateOptionalLocationFields(body);
  if (!optResult.ok) return optResult;

  return {
    ok: true,
    data: {
      positionId: body.positionId as string,
      deviceTimestamp,
      latitude: lat,
      longitude: lon,
      accuracy: optResult.accuracy,
      speed: optResult.speed,
      heading: optResult.heading,
      hdop: optResult.hdop,
      satellites: optResult.satellites,
    },
  };
}

function validateOptionalLocationFields(body: LocationFields): {
  ok: true;
  accuracy?: number;
  speed?: number;
  heading?: number;
  hdop?: number;
  satellites?: number;
} | { ok: false; code: string; message: string } {
  if (body.accuracy !== undefined) {
    const v = Number(body.accuracy);
    if (!Number.isFinite(v) || v < 0) return { ok: false, code: "VALIDATION_ERROR", message: "accuracy inválida (>= 0)." };
  }
  if (body.speed !== undefined) {
    const v = Number(body.speed);
    if (!Number.isFinite(v) || v < 0 || v > 300) return { ok: false, code: "VALIDATION_ERROR", message: "speed inválida (0–300 km/h)." };
  }
  if (body.heading !== undefined) {
    const v = Number(body.heading);
    if (!Number.isFinite(v) || v < 0 || v >= 360) return { ok: false, code: "VALIDATION_ERROR", message: "heading inválido ([0, 360))." };
  }
  if (body.hdop !== undefined) {
    const v = Number(body.hdop);
    if (!Number.isFinite(v) || v <= 0) return { ok: false, code: "VALIDATION_ERROR", message: "hdop inválido (> 0)." };
  }
  if (body.satellites !== undefined) {
    const v = Number(body.satellites);
    if (!Number.isInteger(v) || v < 0) return { ok: false, code: "VALIDATION_ERROR", message: "satellites inválido (inteiro >= 0)." };
  }

  return {
    ok: true,
    accuracy: body.accuracy !== undefined ? Number(body.accuracy) : undefined,
    speed: body.speed !== undefined ? Number(body.speed) : undefined,
    heading: body.heading !== undefined ? Number(body.heading) : undefined,
    hdop: body.hdop !== undefined ? Number(body.hdop) : undefined,
    satellites: body.satellites !== undefined ? Number(body.satellites) : undefined,
  };
}

// ── Sync-Events validation ────────────────────────────────────────────────────

const VALID_VEHICLE_EVENT_TYPES = new Set([
  "GNSS_LOST", "GNSS_RECOVERED", "MOVEMENT_DETECTED",
  "IGNITION_ON", "IGNITION_OFF", "GEOFENCE_EXIT", "GEOFENCE_ENTRY",
  "OWNER_AUTHORIZED", "OWNER_NOT_AUTHORIZED", "TAMPER_DETECTED",
  "POWER_LOST", "POWER_RECOVERED", "COMMUNICATION_LOST", "COMMUNICATION_RECOVERED",
  "BACKUP_ACTIVE", "THEFT_BUTTON", "TRUST_STATE_CHANGED",
  // Bloqueio de sinal detetado pelo dispositivo (firmware: lib/sxnet/sxn_jamming).
  "JAMMING_SUSPECTED", "JAMMING_CLEARED",
  // Sensores do veículo (firmware: lib/sxsense).
  "ACCESS_SUSPECTED", "OBD_SESSION_DETECTED",
  // Telemóvel do dono como chave (firmware: lib/sxkey).
  "IGNITION_WITHOUT_KEY", "PHONE_FORGOTTEN", "PHONE_LEFT_MOVING", "RELAY_SUSPECTED", "MOVING_WITHOUT_KEY",
  // "Ninguém fica para trás": radar no habitáculo (firmware: lib/sxsense, ocupante).
  "OCCUPANT_LEFT_BEHIND", "OCCUPANT_CLEARED",
  // Imobilizador (só o arranque): o relé foi bloqueado ou desbloqueado (firmware: lib/sxsense, sxs_immob).
  "IMMOBILIZER_LOCKED", "IMMOBILIZER_UNLOCKED",
]);

const EVENT_ID_PATTERN = /^[^\s]{1,128}$/;
const SYNC_EVENTS_MAX_PAST_MS = 90 * 24 * 60 * 60 * 1000;
const SYNC_EVENTS_WARN_PAST_MS = 7 * 24 * 60 * 60 * 1000;

export interface ValidatedSyncEvent {
  eventId: string;
  sequenceNumber?: number;
  deviceTimestamp: Date;
  type: string;
  extra?: Record<string, unknown>;
  warning?: boolean;
}

export function validateSyncEventItem(
  item: unknown,
): { ok: true; data: ValidatedSyncEvent } | { ok: false; code: string; message: string } {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return { ok: false, code: "INVALID_ENTRY", message: "Entrada inválida." };
  }
  const obj = item as Record<string, unknown>;

  if (typeof obj.eventId !== "string" || !EVENT_ID_PATTERN.test(obj.eventId)) {
    return { ok: false, code: "MISSING_EVENT_ID", message: "eventId é obrigatório (1–128 chars, sem espaços)." };
  }

  if (typeof obj.type !== "string" || !VALID_VEHICLE_EVENT_TYPES.has(obj.type)) {
    return { ok: false, code: "INVALID_TYPE", message: `type inválido: '${String(obj.type)}'.` };
  }

  const tsResult = validateDeviceTimestamp(obj.deviceTimestamp, SYNC_EVENTS_MAX_PAST_MS);
  if (!tsResult.ok) return tsResult;
  const deviceTimestamp = new Date(obj.deviceTimestamp as string);

  let sequenceNumber: number | undefined;
  if (obj.sequenceNumber !== undefined) {
    const sn = Number(obj.sequenceNumber);
    if (!Number.isInteger(sn) || sn < 0) {
      return { ok: false, code: "VALIDATION_ERROR", message: "sequenceNumber deve ser um inteiro >= 0." };
    }
    sequenceNumber = sn;
  }

  let extra: Record<string, unknown> | undefined;
  if (obj.metadata !== undefined) {
    if (typeof obj.metadata !== "object" || obj.metadata === null || Array.isArray(obj.metadata)) {
      return { ok: false, code: "VALIDATION_ERROR", message: "metadata deve ser um objeto JSON." };
    }
    extra = obj.metadata as Record<string, unknown>;
  }

  const ageMs = Date.now() - deviceTimestamp.getTime();
  const warning = ageMs > SYNC_EVENTS_WARN_PAST_MS ? true : undefined;
  return { ok: true, data: { eventId: obj.eventId, sequenceNumber, deviceTimestamp, type: obj.type, extra, ...(warning ? { warning } : {}) } };
}

export function validateDiscardedPositions(raw: unknown): ValidationResult {
  if (raw === undefined) return { ok: true };
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 0 || v > 1_000_000) {
    return { ok: false, code: "VALIDATION_ERROR", message: "discardedPositions deve ser um inteiro entre 0 e 1 000 000." };
  }
  return { ok: true };
}

// ── Relatório de saúde (opcional, no heartbeat) ──────────────────────────────
// O firmware envia de hora a hora (30 min nos modos sensíveis) o intervalo até ao próximo relatório e
// alguns indicadores. O intervalo serve ao watchdog para saber quando o silêncio já é anormal.
// Campos desconhecidos são ignorados (versões novas do firmware não partem o servidor antigo).

export const REPORT_INTERVAL_MIN_SEC = 5 * 60;      // 5 min
export const REPORT_INTERVAL_MAX_SEC = 6 * 60 * 60; // 6 h

export interface DeviceHealth {
  supplyMv?: number;        // tensão da alimentação do veículo
  batteryMv?: number;       // bateria de reserva do dispositivo
  csq?: number;             // qualidade do sinal móvel (0–31; 99 = desconhecida)
  registered?: boolean;     // registado na rede móvel
  gnssFix?: boolean;        // tem posição GNSS válida neste momento
  gnssSatellites?: number;
  pendingEvents?: number;   // eventos na caixa negra por enviar
  pendingPositions?: number;
  storageUsedPct?: number;
  uptimeSec?: number;
  bootCount?: number;
  firmwareVersion?: string;
  mode?: string;            // modo de contexto atual (estacionado, em andamento, …)
}

export interface HeartbeatReport {
  reportIntervalSec?: number;
  health?: DeviceHealth;
}

type IntRule = [key: keyof DeviceHealth, min: number, max: number];
const HEALTH_INT_RULES: IntRule[] = [
  ["supplyMv", 0, 60_000],
  ["batteryMv", 0, 60_000],
  ["csq", 0, 99],
  ["gnssSatellites", 0, 128],
  ["pendingEvents", 0, 10_000_000],
  ["pendingPositions", 0, 10_000_000],
  ["storageUsedPct", 0, 100],
  ["uptimeSec", 0, 10 * 365 * 24 * 3600],
  ["bootCount", 0, 4_294_967_295],
];
const HEALTH_TEXT = /^[A-Za-z0-9._+-]{1,32}$/;

export function validateHeartbeatReport(
  body: Record<string, unknown> | undefined,
): { ok: true; data: HeartbeatReport } | { ok: false; code: string; message: string } {
  const data: HeartbeatReport = {};
  const fail = (message: string) => ({ ok: false as const, code: "VALIDATION_ERROR", message });

  const rawInterval = body?.reportIntervalSec;
  if (rawInterval !== undefined) {
    if (typeof rawInterval !== "number" || !Number.isInteger(rawInterval)
        || rawInterval < REPORT_INTERVAL_MIN_SEC || rawInterval > REPORT_INTERVAL_MAX_SEC) {
      return fail(`reportIntervalSec deve ser um inteiro entre ${REPORT_INTERVAL_MIN_SEC} e ${REPORT_INTERVAL_MAX_SEC}.`);
    }
    data.reportIntervalSec = rawInterval;
  }

  const rawHealth = body?.health;
  if (rawHealth !== undefined) {
    if (rawHealth === null || typeof rawHealth !== "object" || Array.isArray(rawHealth)) {
      return fail("health deve ser um objeto.");
    }
    const h = rawHealth as Record<string, unknown>;
    const out: DeviceHealth = {};
    for (const [key, min, max] of HEALTH_INT_RULES) {
      const v = h[key];
      if (v === undefined) continue;
      if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
        return fail(`health.${key} deve ser um inteiro entre ${min} e ${max}.`);
      }
      (out as Record<string, unknown>)[key] = v;
    }
    for (const key of ["registered", "gnssFix"] as const) {
      const v = h[key];
      if (v === undefined) continue;
      if (typeof v !== "boolean") return fail(`health.${key} deve ser verdadeiro ou falso.`);
      out[key] = v;
    }
    for (const key of ["firmwareVersion", "mode"] as const) {
      const v = h[key];
      if (v === undefined) continue;
      if (typeof v !== "string" || !HEALTH_TEXT.test(v)) return fail(`health.${key} inválido (1–32 caracteres [A-Za-z0-9._+-]).`);
      out[key] = v;
    }
    data.health = out;
  }
  return { ok: true, data };
}
