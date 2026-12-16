export type TrustState = "NORMAL" | "SUSPEITO" | "CRITICO" | "ROUBO_PROVAVEL";

export type ImmobilizerState =
  | "UNLOCKED"
  | "LOCK_PENDING"
  | "LOCKED"
  | "UNLOCK_PENDING"
  | "OFFLINE"
  | "FAULT";

export interface VehicleDevice {
  serial: string;
  lastContactAt: string | null;
  lastGnssAt: string | null;
  lastSyncAt?: string | null;
}

export interface Vehicle {
  id: number;
  brand: string;
  model: string;
  plate: string;
  country?: string | null;
  color?: string | null;
  nickname?: string | null;
  year?: number | null;
  verificationStatus?: string | null;
  verificationDate?: string | null;
  verificationNotes?: string | null;
  trustState?: TrustState | null;
  immobilizerState?: ImmobilizerState | null;
  device?: VehicleDevice | null;
}

export interface VehicleLocation {
  id: number;
  vehicleId: number;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  measuredAt: string;
  measuredAtSource: "DEVICE" | "SERVER_RECEPTION";
  receivedAt: string;
  createdAt: string;
  source: "DEVICE" | "MANUAL";
  delayedSync: boolean;
}

export interface VehicleLocationResponse {
  success: boolean;
  location: VehicleLocation | null;
  serverTime?: string;
  recentThresholdMs?: number;
  device?: {
    lastContactAt: string | null;
    lastGnssAt: string | null;
    lastSyncAt: string | null;
  } | null;
}

export type EventSource = "DEVICE" | "SERVER" | "USER" | "SYSTEM";

export interface VehicleEvent {
  id: number;
  type: string;
  source: EventSource;
  occurredAt: string;
  latitude?: number | null;
  longitude?: number | null;
  speed?: number | null;
  previousTrustState?: string | null;
  newTrustState?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface TheftDeclaration {
  id: number;
  declaredAt: string;
  source: string;
  lastKnownLocation: {
    latitude: number;
    longitude: number;
    speed: number | null;
    measuredAt: string | null;
    source: string | null;
  } | null;
}

export interface TheftStatus {
  active: boolean;
  declaration: TheftDeclaration | null;
}

export interface VehicleFormValues {
  brand: string;
  model: string;
  plate: string;
  color: string;
  nickname: string;
  year: string;
}

export interface DocumentField {
  value: string | null;
  // invalid: lido, mas com formato não aceite. unreadable: o campo está no documento, mas não se lê.
  status: "identified" | "uncertain" | "ambiguous" | "invalid" | "unreadable" | "missing";
  alternatives: string[];
  note: string | null;
}

export interface VehicleDocumentExtraction {
  source: "text_layer" | "ocr";
  pages: number;
  confidence: number | null;
  recognized: boolean;
  alreadyRegistered: boolean;
  fields: Record<"plate" | "brand" | "model" | "color" | "year" | "vin" | "firstRegistrationDate" | "country", DocumentField>;
}

export type ComparisonFieldResult = "match" | "mismatch" | "unreadable" | "not_compared";

export interface ComparisonRow {
  field: string;
  label: string;
  vehicleValue: string | null;
  documentValue: string | null;
  result: ComparisonFieldResult;
}

export interface VehicleDocumentComparison {
  outcome: "verified" | "rejected" | "inconclusive";
  message: string;
  rows: ComparisonRow[];
  verificationStatus: string;
}

export interface EmergencyReport {
  kind: "THEFT" | "SOS";
  title: string;
  generatedAt: string;
  ownerName: string;
  vehicle: { brand: string; model: string; plate: string };
  deviceSerial: string | null;
  location: {
    status: "CURRENT" | "LAST_KNOWN" | "NONE";
    label: string;
    latitude: number | null;
    longitude: number | null;
    measuredAt: string | null;
    mapUrl: string | null;
  };
  nearestPlace: {
    label: string;
    place: {
      name: string;
      address: string | null;
      latitude: number;
      longitude: number;
      distanceKm: number;
      mapUrl: string;
    } | null;
    note: string;
  };
  delivery: {
    ownerEmail: "QUEUED" | "ALREADY_SENT" | "NOT_SENT" | "FAILED";
    ownerAddress: string;
    emergencyPhone: string | null;
    emergencyEmail?: string | null;
    smsText: string;
  };
}

// ── Motor de modos ──────────────────────────────────────────────────────────
export type VehicleModeName = "PROTECTED" | "WORKSHOP" | "LONG_ABSENCE";

export interface ModeZone {
  latitude: number;
  longitude: number;
  radiusM: number;
}

export interface VehicleModeView {
  mode: VehicleModeName;
  label: string;
  version: number;
  since: string | null;
  expiresAt: string | null;
  zone: ModeZone | null;
  zoneOutside: boolean;
  theftActive: boolean;
  device: { appliedVersion: number | null; appliedAt: string | null; inSync: boolean };
}
