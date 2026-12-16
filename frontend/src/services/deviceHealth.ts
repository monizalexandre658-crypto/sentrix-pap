// Fase B — anomalias físicas do dispositivo e visitas de assistência do técnico (lado do cliente).
import { apiFetch } from "./api";
import type { BookingDay } from "./bookings";

export interface DeviceAnomaly { code: string; title: string; text: string; openedAt: string }
export type ServiceVisitStatus = "REQUESTED" | "CONFIRMED" | "DECLINED" | "CANCELLED" | "DONE";
export interface ServiceVisit {
  id: number; number: string; status: ServiceVisitStatus; slotStart: string; slotEnd: string;
  address: string; postalCode: string; locality: string; phone: string; notes: string | null;
  problems: string[]; declineReason: string | null; createdAt: string;
  /** Só depois de confirmada. */
  technicianFirstName: string | null;
}
export interface DeviceHealthStatus { anomalies: DeviceAnomaly[]; visit: ServiceVisit | null }
export interface VisitOptions {
  days: BookingDay[];
  defaults: { address: string; postalCode: string; locality: string; phone: string };
}
export interface NewVisit { slotStart: string; address: string; postalCode: string; locality: string; phone: string; notes?: string }

export async function deviceHealthStatus(vehicleId: number): Promise<DeviceHealthStatus> {
  const r = await apiFetch(`/api/device-health/${vehicleId}`);
  return { anomalies: r.anomalies ?? [], visit: r.visit ?? null };
}

export async function visitOptions(vehicleId: number): Promise<VisitOptions> {
  const r = await apiFetch(`/api/device-health/${vehicleId}/visit-options`);
  return { days: r.days ?? [], defaults: r.defaults };
}

export async function requestTechnicianVisit(vehicleId: number, body: NewVisit): Promise<{ id: number; number: string }> {
  return (await apiFetch(`/api/device-health/${vehicleId}/visit`, { method: "POST", body: JSON.stringify(body) })).visit;
}

export async function cancelTechnicianVisit(visitId: number): Promise<void> {
  await apiFetch(`/api/device-health/visits/${visitId}/cancel`, { method: "POST", body: "{}" });
}
