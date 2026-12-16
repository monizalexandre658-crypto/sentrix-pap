import { apiFetch, apiUpload } from "./api";
import type {
  EmergencyReport,
  TheftDeclaration,
  TheftStatus,
  TrustState,
  Vehicle,
  VehicleDocumentComparison,
  VehicleDocumentExtraction,
  VehicleEvent,
  VehicleLocation,
  VehicleLocationResponse,
  VehicleModeView,
} from "../types/vehicle";
import type { ModeRequestBody } from "../lib/vehicleMode";

function jsonBody(body: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(body) };
}

export async function listVehicles(): Promise<Vehicle[]> {
  const data = await apiFetch("/api/vehicles");
  return Array.isArray(data.vehicles) ? data.vehicles : [];
}

export async function getVehicle(vehicleId: number): Promise<Vehicle> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}`);
  return data.vehicle;
}

export interface NewVehicle {
  brand: string;
  model: string;
  plate: string;
  color?: string;
  nickname?: string;
  year?: number;
  country?: string;
  deviceSerial: string;
  claimCode: string;
}

// O documento é obrigatório: o servidor compara-o com os dados antes de criar o veículo.
export async function createVehicle(vehicle: NewVehicle, document: File): Promise<Vehicle> {
  const form = new FormData();
  for (const [key, value] of Object.entries(vehicle)) {
    if (value !== undefined) form.append(key, String(value));
  }
  form.append("document", document);
  const data = await apiUpload("/api/vehicles", form);
  return data.vehicle;
}

export type VehicleUpdate = Partial<{
  brand: string;
  model: string;
  plate: string;
  color: string;
  nickname: string;
  year: number | string;
}>;

export async function updateVehicle(vehicleId: number, update: VehicleUpdate): Promise<Vehicle> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}`, {
    method: "PUT",
    body: JSON.stringify(update),
  });
  return data.vehicle;
}

export async function getLatestLocation(vehicleId: number): Promise<VehicleLocationResponse> {
  return apiFetch(`/api/vehicles/${vehicleId}/location`);
}

export async function getVehicleEvents(vehicleId: number, limit = 50): Promise<VehicleEvent[]> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/events?limit=${limit}`);
  return data.events ?? [];
}

export async function getTheftStatus(vehicleId: number): Promise<TheftStatus> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/theft-declaration`);
  return { active: Boolean(data.active), declaration: data.declaration ?? null };
}

export interface DeclareTheftResult {
  created: boolean;
  notice: string;
  trustState: TrustState | null;
  declaration: TheftDeclaration;
  report: EmergencyReport | null;
}

export async function declareTheft(vehicleId: number, idempotencyKey: string): Promise<DeclareTheftResult> {
  return apiFetch(`/api/vehicles/${vehicleId}/theft-declaration`, jsonBody({ confirmed: true, idempotencyKey }));
}

export async function clearTheft(vehicleId: number, pin: string): Promise<void> {
  await apiFetch(`/api/vehicles/${vehicleId}/theft-declaration/clear`, jsonBody({ pin }));
}

// Imobilizador (só o arranque): o dono pede ou retira o bloqueio com o PIN. O dispositivo só bloqueia com o carro
// parado e desligado; o estado confirmado chega pelo próprio dispositivo.
export async function setStartLock(vehicleId: number, lock: boolean, pin: string): Promise<void> {
  await apiFetch(`/api/vehicles/${vehicleId}/immobilizer/${lock ? "lock" : "unlock"}`, jsonBody({ pin }));
}

// Motor de modos: modo de vigilância do veículo (Oficina pede o PIN).
export async function getVehicleMode(vehicleId: number): Promise<VehicleModeView> {
  return apiFetch(`/api/vehicles/${vehicleId}/mode`);
}

export async function setVehicleMode(vehicleId: number, body: ModeRequestBody): Promise<VehicleModeView & { changed: boolean }> {
  return apiFetch(`/api/vehicles/${vehicleId}/mode`, { method: "PUT", body: JSON.stringify(body) });
}

export async function extractVehicleDocument(
  file: File,
  options: { signal?: AbortSignal; onUploaded?: () => void } = {},
): Promise<VehicleDocumentExtraction> {
  const form = new FormData();
  form.append("file", file);
  const data = await apiUpload("/api/vehicles/document-extraction", form, options);
  return data.extraction;
}

export async function compareVehicleDocument(
  vehicleId: number,
  file: File,
  options: { signal?: AbortSignal; onUploaded?: () => void } = {},
): Promise<VehicleDocumentComparison> {
  const form = new FormData();
  form.append("file", file);
  const data = await apiUpload(`/api/vehicles/${vehicleId}/document-comparison`, form, options);
  return data.comparison;
}

export async function createEmergencyReport(vehicleId: number, kind: EmergencyReport["kind"]): Promise<EmergencyReport> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/emergency-reports`, jsonBody({ kind }));
  return data.report;
}

export async function getLocationHistory(
  vehicleId: number,
  range: { from: Date; to: Date },
): Promise<{ locations: VehicleLocation[]; truncated: boolean }> {
  const query = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString() });
  const data = await apiFetch(`/api/vehicles/${vehicleId}/location/history?${query}`);
  return { locations: data.locations ?? [], truncated: Boolean(data.truncated) };
}
