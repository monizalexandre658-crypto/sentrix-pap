import { API_URL, ApiError } from "./api";

// ── Sessões da equipa ──────────────────────────────────────────────────────────
// Duas áreas separadas da app de cliente e uma da outra, cada uma com o seu token (emitido pela sua entrada),
// guardado só nesta aba (sessionStorage: fechar o separador termina a sessão):
//   /admin      → sentrix_admin_token     → /api/admin
//   /instalador → sentrix_installer_token → /api/installer
interface StaffArea { tokenKey: string; event: string; signIn: string; code: string }
const AREAS = {
  admin: { tokenKey: "sentrix_admin_token", event: "sentrix:admin-logged-out", signIn: "Entre na área de administração.", code: "ADMIN_AUTH_REQUIRED" },
  installer: { tokenKey: "sentrix_installer_token", event: "sentrix:installer-logged-out", signIn: "Entre na área do instalador.", code: "INSTALLER_AUTH_REQUIRED" },
} satisfies Record<string, StaffArea>;

function readToken(area: StaffArea): string | null {
  try { return sessionStorage.getItem(area.tokenKey); } catch { return null; }
}

function writeToken(area: StaffArea, token: string | null) {
  try {
    if (token) sessionStorage.setItem(area.tokenKey, token);
    else sessionStorage.removeItem(area.tokenKey);
  } catch { /* sem armazenamento: a sessão dura só enquanto a página estiver aberta */ }
}

export const getAdminToken = () => readToken(AREAS.admin);
export const getInstallerToken = () => readToken(AREAS.installer);
export const ADMIN_LOGGED_OUT_EVENT = AREAS.admin.event;
export const INSTALLER_LOGGED_OUT_EVENT = AREAS.installer.event;
// O servidor recusou porque o instalador ainda tem de trocar a palavra-passe recebida: mostrar esse ecrã.
export const STAFF_SETUP_REQUIRED_EVENT = "sentrix:staff-setup-required";

function makeFetch(area: StaffArea) {
  return async function staffFetch(endpoint: string, options: RequestInit = {}, auth = true): Promise<any> {
    const headers = new Headers(options.headers);
    headers.set("Content-Type", "application/json");
    if (auth) {
      const token = readToken(area);
      if (!token) {
        window.dispatchEvent(new CustomEvent(area.event));
        throw new ApiError(area.signIn, 401, area.code);
      }
      headers.set("Authorization", `Bearer ${token}`);
    }

    let response: Response;
    try {
      response = await fetch(`${API_URL}${endpoint}`, { ...options, headers });
    } catch {
      throw new ApiError("Não foi possível contactar o servidor. Verifique a ligação à rede ou tente novamente.", 0, "NETWORK_ERROR");
    }

    const data = (response.headers.get("content-type") ?? "").includes("application/json")
      ? await response.json()
      : { message: `Erro de comunicação com a API (${response.status}).` };

    if (!response.ok) {
      // Sessão terminada (15 min sem uso, "Sair", conta suspensa ou perfil retirado): volta ao ecrã de entrada.
      if (auth && (response.status === 401 || data.code === "ACCOUNT_SUSPENDED")) {
        writeToken(area, null);
        window.dispatchEvent(new CustomEvent(area.event));
      }
      if (auth && data.code === "SETUP_REQUIRED") window.dispatchEvent(new CustomEvent(STAFF_SETUP_REQUIRED_EVENT));
      throw new ApiError(data.message || "Erro na comunicação com a API.", response.status, data.code);
    }
    return data;
  };
}

const adminFetch = makeFetch(AREAS.admin);
const installerFetch = makeFetch(AREAS.installer);

export type StaffRole = "ADMIN" | "INSTALLER";
// setupRequired: instalador com a palavra-passe gerada pela administração (tem de a trocar).
export interface StaffUser {
  id: number; name: string; email: string; role: StaffRole; setupRequired?: boolean; hasPin?: boolean; hasPhoto?: boolean;
  /** Administração: verificação em dois passos ativa / por ativar (obrigatória). */
  mfaEnabled?: boolean; mfaSetupRequired?: boolean;
}
/** Resposta da entrada: a conta, ou (administração com dois passos) o pedido do código. */
export interface VisitRequestItem {
  id: number; number: string; status: "REQUESTED" | "CONFIRMED"; slotStart: string; slotEnd: string;
  customerName: string; customerEmail: string; phone: string; address: string; postalCode: string; locality: string; notes: string | null;
  vehicle: { id: number; plate: string; brand: string; model: string };
  device: { id: number; serial: string } | null;
  problems: string[];
  installer: { id: number; name: string } | null;
  /** Só nos pedidos por confirmar: técnicos ativos e se estão livres nesse intervalo. */
  installers?: { id: number; name: string; free: boolean }[];
}

/** Visita de assistência vista pelo técnico a quem foi atribuída. */
export interface InstallerVisit {
  id: number; number: string; status: "CONFIRMED" | "DONE"; slotStart: string; slotEnd: string;
  customerName: string; phone: string; address: string; postalCode: string; locality: string; notes: string | null;
  vehicle: { plate: string; brand: string; model: string };
  device: { id: number; serial: string } | null;
  problems: string[];
  completedAt: string | null; resultNotes: string | null;
}

export type StaffLoginStep = { user: StaffUser } | { mfaToken: string };

type Nullable<T> = { [K in keyof T]: T[K] | null };

// Instaladores (F6.1): contas criadas pela administração, com email do domínio dos instaladores.
export interface InstallerFields {
  firstName: string; lastName: string; phone: string; address: string; postalCode: string; locality: string;
}
// Os campos da ficha podem faltar em instaladores criados antes da F6.1 (ex.: pelo script do servidor).
export interface InstallerAccount extends Nullable<InstallerFields> {
  id: number; name: string; email: string; createdAt: string; suspendedAt: string | null;
  setupPending: boolean; hasPin: boolean; passwordChangedAt: string | null;
  createdBy: { id: number; name: string } | null;
  completed: number; inProgress: number; cancelled: number; lastLoginAt: string | null;
}
export interface InstallerDetail extends InstallerAccount {
  /** F6.2: tem foto de perfil (vê-se com adminApi.installerPhotoUrl). */
  hasPhoto?: boolean;
  recentInstallations: {
    id: number; number: string; status: InstallationStatus; plate: string; brand: string; model: string;
    startedAt: string; completedAt: string | null; device: { serial: string };
  }[];
}

export type ClaimState = "NONE" | "ACTIVE" | "EXPIRED" | "USED";
export type DeviceStage = "STOCK" | "SHIPPED" | "ASSOCIATED";
export type TrustState = "NORMAL" | "SUSPEITO" | "CRITICO" | "ROUBO_PROVAVEL";

export interface AdminOverview {
  generatedAt: string;
  users: { total: number; verified: number; suspended: number; admins: number; installers: number; new24h: number };
  vehicles: { total: number; verified: number; byTrust: Partial<Record<TrustState, number>> };
  devices: { total: number; claimed: number; unclaimed: number; online: number; neverSeen: number; inStock?: number; shipped?: number; onlineWindowMinutes: number };
  // Por estado: QUEUED, SENDING, ACCEPTED_BY_PROVIDER, DELIVERY_CONFIRMED, DELIVERY_FAILED, DELIVERY_UNKNOWN, BOUNCED, COMPLAINT.
  emails: Record<string, number>;
  activity: { alerts24h: number; events24h: number };
  system: { database: boolean; redis: boolean; uptimeSeconds: number; node: string };
}

export interface AdminDevice {
  id: number;
  serial: string;
  createdAt: string;
  lastContactAt: string | null;
  lastGnssAt: string | null;
  lastSyncAt: string | null;
  online: boolean;
  provisioned: boolean;
  claim: { state: ClaimState; issuedAt: string | null; expiresAt: string | null; usedAt: string | null };
  stage: DeviceStage;
  shipping: { shippedAt: string | null; reference: string | null };
  vehicle: {
    id: number; plate: string; brand: string; model: string; trustState: TrustState;
    owner: { id: number; name: string; email: string };
  } | null;
}

export interface AdminUser {
  id: number;
  name: string;
  email: string;
  createdAt: string;
  emailVerified: boolean;
  authProvider: string;
  role: UserRole;
  suspendedAt: string | null;
  hasPin: boolean;
  vehicles: number;
  guardians: number;
}

export interface AuditEntry {
  id: number;
  action: string;
  outcome: string;
  userId: number | null;
  vehicleId: number | null;
  deviceId: number | null;
  metadata: unknown;
  createdAt: string;
  userEmail: string | null;
}

export type UserRole = "USER" | "INSTALLER" | "ADMIN";

// Pesquisa do instalador: só o estado técnico do dispositivo, sem dados do dono.
export interface DeviceLookup {
  id: number;
  serial: string;
  createdAt: string;
  lastContactAt: string | null;
  lastGnssAt: string | null;
  lastSyncAt: string | null;
  online: boolean;
  provisioned: boolean;
  associated: boolean;
  claim: ClaimState;
  onlineWindowMinutes: number;
  diagnostics: { overall: CheckStatus; checks: DiagnosticCheck[] } | null;
}

export type FleetPositionState = "REALTIME" | "LAST_KNOWN" | "UNAVAILABLE";

export interface FleetVehicle {
  id: number;
  plate: string;
  brand: string;
  model: string;
  trustState: TrustState;
  immobilizerState: string;
  owner: { id: number; name: string };
  device: { id: number; serial: string; online: boolean; lastContactAt: string | null; lastGnssAt: string | null } | null;
  positionState: FleetPositionState;
  location: {
    latitude: number; longitude: number; speed: number | null; heading: number | null; accuracy: number | null;
    measuredAt: string; ageMs: number;
  } | null;
}

export interface Fleet {
  serverTime: string;
  recentThresholdMs: number;
  onlineWindowMinutes: number;
  truncated: boolean;
  items: FleetVehicle[];
}

export interface RecentEvent {
  id: number;
  type: string;
  source: "DEVICE" | "SERVER" | "USER" | "SYSTEM";
  occurredAt: string;
  previousTrustState: TrustState | null;
  newTrustState: TrustState | null;
  vehicle: { id: number; plate: string; brand: string; model: string; trustState: TrustState };
}

export interface DeviceHealthData {
  supplyMv?: number; batteryMv?: number; csq?: number; registered?: boolean; gnssFix?: boolean; gnssSatellites?: number;
  pendingEvents?: number; pendingPositions?: number; storageUsedPct?: number; uptimeSec?: number; bootCount?: number;
  firmwareVersion?: string; mode?: string;
}

export interface PositionView {
  id: number; latitude: number; longitude: number; accuracy: number | null; speed: number | null; heading: number | null;
  hdop: number | null; satellites: number | null; measuredAt: string; receivedAt: string; source: "DEVICE" | "MANUAL";
  ageMs: number; freshness: "RECENT" | "STALE"; delayedSync: boolean;
}

export interface DeviceDetail {
  serverTime: string;
  onlineWindowMinutes: number;
  device: {
    id: number; serial: string; createdAt: string; updatedAt: string; lastContactAt: string | null; lastGnssAt: string | null;
    lastSyncAt: string | null; online: boolean; provisioned: boolean; stage: DeviceStage;
    shipping: { shippedAt: string | null; reference: string | null };
    claim: { state: ClaimState; issuedAt: string | null; expiresAt: string | null; usedAt: string | null };
  };
  vehicle: {
    id: number; plate: string; brand: string; model: string; year: number | null; color: string | null; trustState: TrustState;
    immobilizerState: string; verificationStatus: string; mode: string | null; owner: { id: number; name: string; email: string };
  } | null;
  security: {
    session: { sessionVersion: number; cloneSuspected: boolean; lastAdvanceUncertain: boolean; updatedAt: string } | null;
    keys: { total: number; revoked: number };
    envelopes: number | null;
  };
  health: { receivedAt: string; reportIntervalSec: number | null; health: DeviceHealthData | null } | null;
  location: PositionView | null;
  activity: { events24h: number; positions24h: number };
}

export interface DeviceEvent {
  id: number; type: string; source: "DEVICE" | "SERVER" | "USER" | "SYSTEM"; occurredAt: string; createdAt: string;
  latitude: number | null; longitude: number | null; speed: number | null;
  previousTrustState: TrustState | null; newTrustState: TrustState | null;
}

export type Tone = "alert" | "warn" | "ok" | "info";

export interface AttentionItem {
  id: string; tone: Tone; kind: string; title: string; detail: string; at: string | null;
  link: { section: "devices" | "users" | "audit" | "incidents"; id?: number } | null;
}

export interface ActivityItem { id: string; tone: Tone; kind: string; title: string; subject: string; at: string }

export type IncidentStatus = "OPEN" | "IN_PROGRESS" | "RESOLVED";
export type IncidentSeverity = "WARNING" | "CRITICAL" | "THEFT";

export interface IncidentListItem {
  id: number; severity: IncidentSeverity; status: IncidentStatus; trustState: TrustState;
  openedAt: string; resolvedAt: string | null; updatedAt: string; notes: number; backToNormal: boolean;
  assignee: { id: number; name: string } | null;
  vehicle: { id: number; plate: string; brand: string; model: string; trustState: TrustState; owner: string; deviceId: number | null };
}

export interface IncidentNote {
  id: number; kind: "NOTE" | "INTERVENTION" | "SYSTEM"; text: string; createdAt: string;
  author: { id: number; name: string } | null;
}

export interface IncidentDetail {
  incident: {
    id: number; severity: IncidentSeverity; status: IncidentStatus; trustState: TrustState; openedAt: string;
    resolvedAt: string | null; resolution: string | null; resolvedBy: { id: number; name: string } | null;
    assignee: { id: number; name: string; email: string } | null; notes: IncidentNote[];
  };
  vehicle: {
    id: number; plate: string; brand: string; model: string; color: string | null; trustState: TrustState; immobilizerState: string;
    owner: { id: number; name: string; email: string };
    device: { id: number; serial: string; lastContactAt: string | null } | null;
  };
  events: Array<{ id: number; type: string; source: string; occurredAt: string; speed: number | null; previousTrustState: TrustState | null; newTrustState: TrustState | null }>;
  reports: Array<{ id: number; periodStart: string; periodEnd: string; createdAt: string; revokedAt: string | null; fromSeq: number; toSeq: number; verifyPath: string }>;
  staff: Array<{ id: number; name: string }>;
}

export interface VehicleSheet {
  serverTime: string;
  vehicle: {
    id: number; plate: string; brand: string; model: string; color: string | null; year: number | null; nickname: string | null;
    country: string | null; createdAt: string; verificationStatus: string; verificationDate: string | null;
    trustState: TrustState; immobilizerState: string; mode: string | null;
  };
  owner: {
    id: number; name: string; email: string; phone: string | null; phoneEmergency: string | null; emergencyEmail: string | null;
    emailVerified: boolean; authProvider: string; suspendedAt: string | null; createdAt: string; vehicles: number; guardians: number;
  };
  device: { id: number; serial: string; lastContactAt: string | null; lastGnssAt: string | null; online: boolean } | null;
  location: PositionView | null;
  incident: { id: number; severity: string; status: string } | null;
}

export type CheckStatus = "OK" | "WARN" | "FAIL" | "NODATA";
export type CheckGroup = "COMMS" | "POWER" | "NETWORK" | "GNSS" | "STORAGE" | "SENSORS" | "SYSTEM" | "SECURITY";
export interface DiagnosticCheck { id: string; group: CheckGroup; label: string; status: CheckStatus; value: string | null; detail: string }
export interface DeviceDiagnostics {
  serverTime: string; device: { id: number; serial: string }; healthReceivedAt: string | null;
  overall: CheckStatus; checks: DiagnosticCheck[];
}
export interface DiagnosticsListItem {
  id: number; serial: string; overall: CheckStatus; lastContactAt: string | null; healthReceivedAt: string | null; firmware: string | null;
  vehicle: { id: number; plate: string; brand: string; model: string } | null;
  problems: Array<{ id: string; label: string; status: CheckStatus; value: string | null }>;
}

// ASSIGNED: tarefa atribuída pela administração (por responder); ACCEPTED: aceite pelo instalador, por começar.
export type InstallationStatus = "ASSIGNED" | "ACCEPTED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";

/** Tarefa atribuída pela administração. Morada e contactos ficam a null para o instalador depois de fechada. */
export interface InstallationTask {
  assignedAt: string; assignedByName: string | null;
  scheduledStart: string | null; scheduledEnd: string | null;
  locality: string | null; taskNotes: string | null;
  respondedAt: string | null; declineReason: string | null; installerNotifiedAt: string | null;
  declined: boolean;
  customerName: string | null; hasAccount: boolean;
  customerPhone: string | null; customerEmail: string | null;
  address: string | null; postalCode: string | null; latitude: number | null; longitude: number | null;
  contactsHidden: boolean;
}

export type BookingRequestStatus = "REQUESTED" | "CONFIRMED" | "DECLINED" | "CANCELLED";
export interface BookingRequest {
  id: number; number: string; status: BookingRequestStatus; slotStart: string; slotEnd: string;
  customerName: string; customerEmail: string; phone: string; plate: string; brand: string; model: string;
  address: string; postalCode: string; locality: string; latitude: number | null; longitude: number | null;
  notes: string | null; paymentMethod: string; createdAt: string; decidedAt: string | null; declineReason: string | null; cancelledAt: string | null;
  installation: { id: number; number: string; status: InstallationStatus; installerName: string } | null;
}

/** Dispositivo livre em stock para uma tarefa (sem veículo, não enviado, sem instalação aberta). */
export interface AvailableDevice { id: number; serial: string; createdAt: string; provisioned: boolean }

export interface InstallerSuggestion {
  id: number; name: string; locality: string | null; tasksThatDay: number; match: "LOCALITY" | "ZONE" | "OTHER";
}

export interface AddressResult { id: string; name: string; address: string; latitude: number; longitude: number; kind: string }

export interface NewTask {
  serial: string; plate: string; brand: string; model: string;
  customerEmail?: string; customerName?: string; customerPhone?: string;
  address: string; postalCode?: string; locality: string; latitude?: number; longitude?: number;
  scheduledStart: string; scheduledEnd?: string; installerId: number; taskNotes?: string;
}
export type ChecklistKey = "power" | "gnssAntenna" | "lteAntenna" | "tamper" | "fixing";
export interface InstallationTestResult {
  passed: boolean; reasons: string[]; overall: CheckStatus; checks: DiagnosticCheck[]; lastContactAt: string | null;
}
export interface Installation {
  id: number; number: string; status: InstallationStatus;
  /** associated: o cliente já associou o dispositivo a um veículo na app (sem isso não comunica). */
  device: { id: number; serial: string; associated: boolean }; vehicleId: number | null;
  plate: string; brand: string; model: string; mountLocation: string; notes: string | null;
  installerId: number | null; installerName: string;
  checklist: Partial<Record<ChecklistKey, boolean>>;
  testAt: string | null; testPassed: boolean | null; testResult: InstallationTestResult | null;
  startedAt: string; completedAt: string | null; cancelledAt: string | null;
  task: InstallationTask | null;
  /** Só no detalhe de uma instalação cancelada: motivo, quando e quem; canReactivate só para o instalador. */
  cancellation?: InstallationCancellation | null;
  /** Só no detalhe: assinatura do cliente feita no telemóvel do técnico ao concluir. */
  customerSignature?: { signerName: string; signedAt: string } | null;
  /** Só no detalhe de uma instalação marcada online: a encomenda e o pagamento. */
  payment?: { number: string; totalCents: number; paymentMethod: string | null; paymentRecordedAt: string | null; paidAt: string | null; cancelledAt: string | null } | null;
}
export interface InstallationCancellation {
  reason: string | null; at: string | null; byName: string | null; byRole: "ADMIN" | "INSTALLER" | null; canReactivate: boolean;
}

export interface Page<T> { page: number; pageSize: number; total: number; items: T[] }

// ── Encomendas (Fase C): comprovativo assinado "não serve de fatura" + referência da fatura externa ──
export interface OrderItem { description: string; quantity: number; unitCents: number }
export interface Order {
  id: number; number: string; customerName: string; customerEmail: string | null; customerPhone: string | null; hasAccount: boolean;
  items: OrderItem[]; totalCents: number; deviceSerials: string[]; paymentMethod: string | null; paidAt: string | null;
  invoiceReference: string | null; invoiceIssuedAt: string | null; notes: string | null;
  createdByName: string; createdAt: string;
  receipt: { id: number; number: string; token: string } | null;
  /** Encomenda de uma marcação online (null = registada à mão). */
  installationId: number | null; paymentRecordedAt: string | null; paymentRecordedByName: string | null; cancelledAt: string | null;
  cancelReason: string | null; cancelledByName: string | null;
  /** Só no detalhe: comprovativo enviado pelo cliente. */
  proof?: { mime: string; uploadedAt: string } | null;
}
export interface AdminSubscription {
  id: number; plate: string; vehicle: string; customerName: string; customerEmail: string;
  state: "ACTIVE" | "RENEWING" | "GRACE" | "LIMITED"; cancelled: boolean; annualCents: number; paidUntil: string;
  order: { id: number; number: string; hasProof: boolean } | null;
}
export interface PaymentDetails { iban: string | null; ibanHolder: string | null; mbwayPhone: string | null }
export interface PriceTable { deviceCents: number; installationCents: number; annualCents: number | null; updatedByName: string; updatedAt: string }
export interface NewOrder {
  customerEmail?: string; customerName?: string; customerPhone?: string; items: OrderItem[];
  deviceSerials: string[]; paymentMethod?: string; paid: boolean; notes?: string;
}

export interface IssuedCode { deviceId: number; serial: string; code: string; qrPayload: string; expiresAt: string }

function qs(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

const post = (path: string, body: unknown) => adminFetch(path, { method: "POST", body: JSON.stringify(body) });

export const adminApi = {
  // Entrada própria: email e palavra-passe (só contas de administrador). A sessão fecha após 15 min sem uso.
  login: async (email: string, password: string): Promise<StaffLoginStep> => {
    const data = await adminFetch("/api/admin/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }, false);
    if (data.mfaRequired) return { mfaToken: data.mfaToken as string };
    writeToken(AREAS.admin, data.token);
    return { user: data.user };
  },
  // Segundo passo: código da app autenticadora (ou de recuperação).
  loginMfa: async (mfaToken: string, code: string): Promise<StaffUser> => {
    const data = await adminFetch("/api/admin/auth/mfa", { method: "POST", body: JSON.stringify({ mfaToken, code }) }, false);
    writeToken(AREAS.admin, data.token);
    return data.user;
  },
  mfaSetup: (): Promise<{ otpauthUri: string; secret: string }> => post("/api/admin/mfa/setup", {}),
  mfaEnable: async (code: string, pin: string): Promise<string[]> => (await post("/api/admin/mfa/enable", { code, pin })).recoveryCodes,
  logout: async () => {
    try { await adminFetch("/api/admin/auth/logout", { method: "POST" }); } finally { writeToken(AREAS.admin, null); }
  },
  me: async (): Promise<StaffUser> => (await adminFetch("/api/admin/me")).user,

  overview: async (): Promise<AdminOverview> => (await adminFetch("/api/admin/overview")).overview,
  fleet: (): Promise<Fleet> => adminFetch("/api/admin/fleet"),
  incidents: (p: { status?: string; q?: string; page?: number }): Promise<Page<IncidentListItem> & { counts: Partial<Record<IncidentStatus, number>> }> =>
    adminFetch(`/api/admin/incidents${qs(p)}`),
  incident: (id: number): Promise<IncidentDetail> => adminFetch(`/api/admin/incidents/${id}`),
  addIncidentNote: (id: number, kind: "NOTE" | "INTERVENTION", text: string) => post(`/api/admin/incidents/${id}/notes`, { kind, text }),
  assignIncident: (id: number, assigneeId: number | null) => post(`/api/admin/incidents/${id}/assign`, { assigneeId }),
  // Fase B: pedidos de visita do técnico por anomalia no dispositivo.
  visits: async (status: "REQUESTED" | "CONFIRMED"): Promise<VisitRequestItem[]> => (await adminFetch(`/api/admin/visits?status=${status}`)).items,
  confirmVisit: (id: number, pin: string, installerId: number) => post(`/api/admin/visits/${id}/confirm`, { pin, installerId }),
  declineVisit: (id: number, pin: string, reason: string) => post(`/api/admin/visits/${id}/decline`, { pin, reason }),
  completeVisit: (id: number, pin: string, resultNotes: string) => post(`/api/admin/visits/${id}/complete`, { pin, resultNotes }),
  resolveIncident: (id: number, pin: string, resolution: string) => post(`/api/admin/incidents/${id}/resolve`, { pin, resolution }),
  reopenIncident: (id: number, pin: string) => post(`/api/admin/incidents/${id}/reopen`, { pin }),
  vehicleSheet: (id: number): Promise<VehicleSheet> => adminFetch(`/api/admin/vehicles/${id}`),
  deviceDiagnostics: (id: number): Promise<DeviceDiagnostics> => adminFetch(`/api/admin/devices/${id}/diagnostics`),
  diagnostics: (p: { status?: string; q?: string; page?: number }): Promise<Page<DiagnosticsListItem> & { counts: Record<CheckStatus, number>; serverTime: string }> =>
    adminFetch(`/api/admin/diagnostics${qs(p)}`),
  installations: (p: { status?: string; q?: string; page?: number }): Promise<Page<Installation>> => adminFetch(`/api/admin/installations${qs(p)}`),
  installation: async (id: number): Promise<Installation> => (await adminFetch(`/api/admin/installations/${id}`)).installation,
  cancelInstallation: (id: number, reason: string) => post(`/api/admin/installations/${id}/cancel`, { reason }),
  installationCertificate: (id: number): Promise<{ filename: string; pdf: string }> => post(`/api/admin/installations/${id}/certificate`, {}),
  // Tarefas: criar e atribuir (o instalador recebe um email), reatribuir, sugestões e morada.
  assignInstallation: (body: NewTask): Promise<{ id: number; number: string }> => post("/api/admin/installations/tasks", body),
  reassignInstallation: (id: number, installerId: number) => post(`/api/admin/installations/${id}/reassign`, { installerId }),
  // F7: pedidos de marcação dos clientes (confirmar = criar a tarefa com o dispositivo e o técnico).
  bookings: async (status?: BookingRequestStatus): Promise<{ pending: number; items: BookingRequest[] }> =>
    adminFetch(`/api/admin/bookings${qs({ status })}`),
  confirmBooking: (id: number, body: { serial: string; installerId: number; taskNotes?: string }): Promise<{ installationId: number; installationNumber: string }> =>
    post(`/api/admin/bookings/${id}/confirm`, body),
  declineBooking: (id: number, reason: string) => post(`/api/admin/bookings/${id}/decline`, { reason }),
  availableDevices: async (): Promise<AvailableDevice[]> => (await adminFetch("/api/admin/devices/available")).devices,
  installerSuggestions: async (p: { locality?: string; postalCode?: string; date?: string }): Promise<InstallerSuggestion[]> =>
    (await adminFetch(`/api/admin/installations/installer-suggestions${qs(p)}`)).installers,
  searchAddress: async (q: string): Promise<AddressResult[]> => (await adminFetch(`/api/admin/geocode${qs({ q })}`)).results,

  orders: (p: { q?: string; page?: number }): Promise<Page<Order> & { paymentMethods: string[] }> => adminFetch(`/api/admin/orders${qs(p)}`),
  order: async (id: number): Promise<Order> => (await adminFetch(`/api/admin/orders/${id}`)).order,
  createOrder: (body: NewOrder): Promise<{ id: number; number: string; receipt: { number: string; token: string }; email: string }> => post("/api/admin/orders", body),
  setInvoiceReference: (id: number, invoiceReference: string) => post(`/api/admin/orders/${id}/invoice`, { invoiceReference }),
  prices: async (): Promise<PriceTable | null> => (await adminFetch("/api/admin/prices")).prices,
  setPrices: async (body: { deviceCents: number; installationCents: number; annualCents: number | null }): Promise<PriceTable> =>
    (await adminFetch("/api/admin/prices", { method: "PUT", body: JSON.stringify(body) })).prices,
  confirmOrderPayment: (id: number, paymentMethod?: string): Promise<{ receipt: { number: string; token: string }; email: "QUEUED" | "NO_ACCOUNT" | "FAILED" }> =>
    post(`/api/admin/orders/${id}/payment`, { paymentMethod }),
  paymentDetails: async (): Promise<PaymentDetails | null> => (await adminFetch("/api/admin/payment-details")).details,
  setPaymentDetails: async (body: { iban: string; ibanHolder: string; mbwayPhone: string; pin: string }): Promise<PaymentDetails | null> =>
    (await adminFetch("/api/admin/payment-details", { method: "PUT", body: JSON.stringify(body) })).details,
  subscriptions: async (): Promise<AdminSubscription[]> => (await adminFetch("/api/admin/subscriptions")).items,
  renewSubscription: (id: number): Promise<{ orderId: number; orderNumber: string }> => post(`/api/admin/subscriptions/${id}/renew`, {}),
  cancelOrder: (id: number, reason: string) => post(`/api/admin/orders/${id}/cancel`, { reason }),
  deleteOrder: (id: number) => adminFetch(`/api/admin/orders/${id}`, { method: "DELETE" }),
  orderReceipt: (id: number): Promise<{ filename: string; pdf: string }> => post(`/api/admin/orders/${id}/receipt`, {}),
  insights: (limit = 20): Promise<{ attention: AttentionItem[]; activity: ActivityItem[] }> => adminFetch(`/api/admin/insights${qs({ limit })}`),
  recentEvents: async (limit = 15): Promise<RecentEvent[]> => (await adminFetch(`/api/admin/events/recent${qs({ limit })}`)).items,

  device: (id: number): Promise<DeviceDetail> => adminFetch(`/api/admin/devices/${id}`),
  devicePositions: async (id: number, limit = 50): Promise<PositionView[]> => (await adminFetch(`/api/admin/devices/${id}/positions${qs({ limit })}`)).items,
  deviceEvents: (id: number, page = 1): Promise<Page<DeviceEvent>> => adminFetch(`/api/admin/devices/${id}/events${qs({ page })}`),
  deviceAudit: (id: number, page = 1): Promise<Page<AuditEntry>> => adminFetch(`/api/admin/devices/${id}/audit${qs({ page })}`),

  devices: (p: { q?: string; status?: string; page?: number; sort?: string; dir?: "asc" | "desc" }): Promise<Page<AdminDevice>> =>
    adminFetch(`/api/admin/devices${qs(p)}`),
  createDevice: async (body: { pin: string; serial?: string; expiresDays?: number }): Promise<IssuedCode> =>
    (await post("/api/admin/devices", body)).issued,
  issueCode: async (id: number, body: { pin: string; expiresDays?: number }): Promise<IssuedCode> =>
    (await post(`/api/admin/devices/${id}/claim-code`, body)).issued,
  label: (id: number, code: string): Promise<{ filename: string; pdf: string }> => post(`/api/admin/devices/${id}/label`, { code }),
  deleteDevice: (id: number, pin: string): Promise<{ serial: string }> =>
    adminFetch(`/api/admin/devices/${id}`, { method: "DELETE", body: JSON.stringify({ pin }) }),
  ship: (id: number, pin: string, reference?: string) => post(`/api/admin/devices/${id}/ship`, { pin, reference }),
  restock: (id: number, pin: string) => post(`/api/admin/devices/${id}/restock`, { pin }),
  revokeCode: (id: number, pin: string) =>
    adminFetch(`/api/admin/devices/${id}/claim-code`, { method: "DELETE", body: JSON.stringify({ pin }) }),

  users: (p: { q?: string; status?: string; page?: number }): Promise<Page<AdminUser>> =>
    adminFetch(`/api/admin/users${qs(p)}`),
  suspend: (id: number, pin: string, reason?: string) => post(`/api/admin/users/${id}/suspend`, { pin, reason }),
  reactivate: (id: number, pin: string) => post(`/api/admin/users/${id}/reactivate`, { pin }),
  verifyEmail: (id: number, pin: string) => post(`/api/admin/users/${id}/verify-email`, { pin }),
  setRole: (id: number, pin: string, role: "USER" | "INSTALLER") => post(`/api/admin/users/${id}/role`, { pin, role }),

  installers: (p: { q?: string; status?: string; page?: number }): Promise<Page<InstallerAccount>> =>
    adminFetch(`/api/admin/installers${qs(p)}`),
  suggestInstallerEmail: async (firstName: string, lastName: string): Promise<string> =>
    (await adminFetch(`/api/admin/installers/suggest-email${qs({ firstName, lastName })}`)).email,
  // A palavra-passe gerada só vem nesta resposta (o servidor guarda apenas o hash).
  createInstaller: (body: InstallerFields & { emailLocal?: string }, pin: string): Promise<{ installer: InstallerDetail; password: string }> =>
    post("/api/admin/installers", { ...body, pin }),
  installer: async (id: number): Promise<InstallerDetail> => (await adminFetch(`/api/admin/installers/${id}`)).installer,
  updateInstaller: async (id: number, body: InstallerFields, pin: string): Promise<InstallerDetail> =>
    (await adminFetch(`/api/admin/installers/${id}`, { method: "PUT", body: JSON.stringify({ ...body, pin }) })).installer,
  resetInstallerCredentials: (id: number, pin: string): Promise<{ password: string }> =>
    post(`/api/admin/installers/${id}/reset-credentials`, { pin }),

  lookupDevice: async (serial: string): Promise<DeviceLookup> =>
    (await adminFetch(`/api/admin/devices/lookup${qs({ serial })}`)).device,

  audit: (p: { action?: string; userId?: string; deviceId?: string; from?: string; to?: string; page?: number }):
    Promise<Page<AuditEntry> & { actions: string[] }> => adminFetch(`/api/admin/audit${qs(p)}`),
};

// ── Formatação partilhada ──────────────────────────────────────────────────────
const dateTime = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" });

export function formatDate(value: string | null | undefined): string {
  return value ? dateTime.format(new Date(value)) : "—";
}

export function timeAgo(value: string | null | undefined, now = Date.now()): string {
  if (!value) return "nunca";
  const s = Math.max(0, Math.round((now - new Date(value).getTime()) / 1000));
  if (s < 60) return "agora mesmo";
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dias`;
}

const ipost = (path: string, body: unknown) => installerFetch(path, { method: "POST", body: JSON.stringify(body) });

export const installerApi = {
  login: async (email: string, password: string): Promise<StaffUser> => {
    const data = await installerFetch("/api/installer/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }, false);
    writeToken(AREAS.installer, data.token);
    return data.user;
  },
  logout: async () => {
    try { await installerFetch("/api/installer/auth/logout", { method: "POST" }); } finally { writeToken(AREAS.installer, null); }
  },
  me: async (): Promise<StaffUser> => (await installerFetch("/api/installer/me")).user,
  // Primeira entrada: trocar a palavra-passe gerada pela administração.
  setup: (newPassword: string) => ipost("/api/installer/account/setup", { newPassword }),
  lookupDevice: async (serial: string): Promise<DeviceLookup> => (await installerFetch(`/api/installer/devices/lookup${qs({ serial })}`)).device,
  installations: (p: { status?: string; q?: string; page?: number }): Promise<Page<Installation>> => installerFetch(`/api/installer/installations${qs(p)}`),
  installation: async (id: number): Promise<Installation> => (await installerFetch(`/api/installer/installations/${id}`)).installation,
  startInstallation: (body: { serial: string; plate: string; brand: string; model: string; mountLocation: string; notes?: string }): Promise<{ id: number; number: string }> =>
    ipost("/api/installer/installations", body),
  saveChecklist: (id: number, checklist: Partial<Record<ChecklistKey, boolean>>) =>
    installerFetch(`/api/installer/installations/${id}/checklist`, { method: "PUT", body: JSON.stringify({ checklist }) }),
  testInstallation: async (id: number): Promise<InstallationTestResult> => (await ipost(`/api/installer/installations/${id}/test`, {})).result,
  completeInstallation: (id: number, input: { signerName: string; signature: string; paymentMethod?: string }): Promise<{ number: string }> =>
    ipost(`/api/installer/installations/${id}/complete`, input),
  cancelInstallation: (id: number, reason: string) => ipost(`/api/installer/installations/${id}/cancel`, { reason }),
  // Por precaução: o instalador volta a pôr em curso a instalação que cancelou (até 7 dias).
  reactivateInstallation: (id: number): Promise<{ number: string }> => ipost(`/api/installer/installations/${id}/reactivate`, {}),
  installationCertificate: (id: number): Promise<{ filename: string; pdf: string }> => ipost(`/api/installer/installations/${id}/certificate`, {}),
  // Tarefas atribuídas: aceitar/recusar (com motivo) e começar no local (QR da caixa + local de montagem).
  respondTask: (id: number, accept: boolean, reason?: string) => ipost(`/api/installer/installations/${id}/respond`, { accept, reason }),
  beginTask: (id: number, serial: string, mountLocation: string): Promise<{ id: number; number: string }> =>
    ipost(`/api/installer/installations/${id}/begin`, { serial, mountLocation }),
  // Fase B: visitas de assistência atribuídas a este técnico (confirmadas e feitas) e fecho com o que foi feito.
  serviceVisits: async (): Promise<InstallerVisit[]> => (await installerFetch("/api/installer/service-visits")).items,
  completeServiceVisit: (id: number, resultNotes: string) => ipost(`/api/installer/service-visits/${id}/complete`, { resultNotes }),
};

// O que o ecrã das instalações precisa (o administrador só acompanha: lista, detalhe, cancelar, certificado).
export type InstallationsApi = Pick<typeof installerApi,
  "installations" | "installation" | "cancelInstallation" | "installationCertificate"> &
  Partial<Pick<typeof installerApi, "startInstallation" | "saveChecklist" | "testInstallation" | "completeInstallation" | "reactivateInstallation" | "lookupDevice" | "respondTask" | "beginTask">> &
  Partial<Pick<typeof adminApi, "assignInstallation" | "reassignInstallation" | "installerSuggestions" | "searchAddress">>;


// ── F6.2: foto de perfil do instalador ──────────────────────────────────────
// As imagens pedem sessão: lêem-se com o token e mostram-se por um URL local (blob). Quem chama liberta-o.
async function staffImage(area: StaffArea, path: string): Promise<string | null> {
  const token = readToken(area);
  if (!token) return null;
  const response = await fetch(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!response.ok) return null;
  return URL.createObjectURL(await response.blob());
}

/** Comprovativo de pagamento enviado pelo cliente (só a administração). Quem chama liberta o URL local. */
export const orderProofUrl = (id: number) => staffImage(AREAS.admin, `/api/admin/orders/${id}/payment-proof`);

export const installerPhotoApi = {
  ownPhotoUrl: () => staffImage(AREAS.installer, "/api/installer/profile/photo"),
  async upload(image: Blob) {
    const token = readToken(AREAS.installer);
    if (!token) throw new ApiError(AREAS.installer.signIn, 401, AREAS.installer.code);
    const response = await fetch(`${API_URL}/api/installer/profile/photo`, {
      method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": image.type || "image/jpeg" }, body: image,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(data.message || "Não foi possível guardar a foto.", response.status, data.code);
  },
  async remove() {
    const token = readToken(AREAS.installer);
    if (!token) throw new ApiError(AREAS.installer.signIn, 401, AREAS.installer.code);
    const response = await fetch(`${API_URL}/api/installer/profile/photo`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new ApiError("Não foi possível apagar a foto.", response.status);
  },
  adminInstallerPhotoUrl: (id: number) => staffImage(AREAS.admin, `/api/admin/installers/${id}/photo`),
};
