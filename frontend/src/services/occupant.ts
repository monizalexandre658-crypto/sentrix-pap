// "Ninguém fica para trás": alguém (criança, idoso, animal) ficou dentro do carro depois de o dono sair.
import { apiFetch } from "./api";

export type OccupantStep = "OWNER" | "GUARDIANS" | "EMERGENCY";
export type OccupantOutcome = "RESCUED" | "FALSE_ALARM" | "OWNER_RETURNED" | "SENSOR_CLEARED";

export interface OccupantAlert {
  id: number;
  step: OccupantStep;
  late: boolean;
  detectedAt: string;
  createdAt: string;
  cabinTempC: number | null;
  maxCabinTempC: number | null;
  lastReadingAt: string | null;
  guardiansNotified: boolean;
  emergency: boolean;
  guardiansAt: string;
  emergencyAt: string;
}

export interface OccupantHistoryItem {
  id: number;
  detectedAt: string;
  resolvedAt: string;
  outcome: OccupantOutcome | null;
  step: OccupantStep;
  maxCabinTempC: number | null;
  late: boolean;
}

export interface OccupantProtection { enabled: boolean; changedAt: string | null }

export async function getActiveOccupantAlert(vehicleId: number): Promise<OccupantAlert | null> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/occupant-alerts/active`);
  return data.alert ?? null;
}

export async function listOccupantAlerts(vehicleId: number): Promise<OccupantHistoryItem[]> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/occupant-alerts`);
  return Array.isArray(data.alerts) ? data.alerts : [];
}

export async function respondOccupantAlert(vehicleId: number, alertId: number, outcome: "RESCUED" | "FALSE_ALARM"): Promise<void> {
  await apiFetch(`/api/vehicles/${vehicleId}/occupant-alerts/${alertId}/respond`, {
    method: "POST",
    body: JSON.stringify({ outcome }),
  });
}

export async function getOccupantProtection(vehicleId: number): Promise<OccupantProtection> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/occupant-protection`);
  return data.protection;
}

/** Desligar pede o PIN; ligar não. */
export async function setOccupantProtection(vehicleId: number, enabled: boolean, pin?: string): Promise<OccupantProtection> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/occupant-protection`, {
    method: "PUT",
    body: JSON.stringify(enabled ? { enabled } : { enabled, pin }),
  });
  return data.protection;
}

export function formatTemp(t: number | null): string | null {
  return t === null ? null : `${t.toFixed(1).replace(".", ",")} °C`;
}

export const OUTCOME_LABELS: Record<OccupantOutcome, string> = {
  RESCUED: "Foi buscar",
  FALSE_ALARM: "Falso alarme",
  OWNER_RETURNED: "Voltou ao carro",
  SENSOR_CLEARED: "Deixou de haver presença",
};
