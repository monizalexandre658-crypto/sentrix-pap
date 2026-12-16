// Circuito sem papel, lado do cliente: confirmar a instalação (PIN) e os documentos assinados.
import { API_URL, TOKEN_KEY, apiFetch } from "./api";

export interface PendingInstallation {
  id: number; number: string; installerName: string; completedAt: string; mountLocation: string;
  deviceSerial: string; plate: string; testPassed: boolean;
  /** F6.2: o técnico tem fotografia (installerPhotoUrl). */
  installerHasPhoto?: boolean;
}

export type DocumentKind = "INSTALLATION_CERTIFICATE" | "WARRANTY" | "ORDER_RECEIPT";

export interface CustomerDocument {
  id: number; kind: DocumentKind; kindLabel: string; number: string; createdAt: string; revokedAt: string | null;
  verifyUrl: string; plate: string | null; deviceSerial: string | null; warrantyUntil: string | null; totalCents: number | null;
}

export type Verdict = "VALID" | "ALTERED" | "BAD_SIGNATURE" | "CHAIN_BROKEN" | "REVOKED";

export interface PublicDocument {
  verdict: Verdict; kind: DocumentKind; kindLabel: string; number: string; issuedAt: string; revokedAt: string | null;
  summary: {
    deviceSerial: string | null; plate: string | null; vehicle: string | null; installationNumber: string | null;
    installedAt: string | null; acceptedAt: string | null; warrantyUntil: string | null; notAnInvoice: boolean;
  };
  proof: { payloadHash: string; prevHash: string; signature: string; signerKeyId: string; algorithm: string };
}

export async function pendingInstallation(vehicleId: number): Promise<PendingInstallation | null> {
  return (await apiFetch(`/api/vehicles/${vehicleId}/installations/pending`)).installation;
}

export async function acceptInstallation(vehicleId: number, installationId: number, pin: string):
  Promise<{ certificate: { number: string }; warranty: { number: string }; email: string }> {
  return apiFetch(`/api/vehicles/${vehicleId}/installations/${installationId}/accept`, { method: "POST", body: JSON.stringify({ pin }) });
}

export async function listDocuments(): Promise<CustomerDocument[]> {
  return (await apiFetch("/api/documents")).documents;
}

export async function documentPdf(id: number): Promise<{ filename: string; pdf: string }> {
  return apiFetch(`/api/documents/${id}/pdf`, { method: "POST" });
}

/** Página pública: sem sessão. */
export async function verifyDocument(token: string): Promise<PublicDocument | null> {
  const response = await fetch(`${API_URL}/api/public/documents/${encodeURIComponent(token)}`);
  if (response.status === 404) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.document) throw new Error(data?.message ?? "Não foi possível verificar o documento.");
  return data.document;
}

/** F6.2: fotografia do técnico da instalação (só para o dono do veículo). Quem chama liberta o URL local. */
export async function installerPhotoUrl(vehicleId: number, installationId: number): Promise<string | null> {
  let token: string | null = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch { token = null; }
  if (!token) return null;
  const response = await fetch(`${API_URL}/api/vehicles/${vehicleId}/installations/${installationId}/installer-photo`, {
    headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
  });
  if (!response.ok) return null;
  return URL.createObjectURL(await response.blob());
}
