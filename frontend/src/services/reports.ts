import { apiFetch, API_URL } from "./api";
import type { PublicReportPayload } from "../lib/eventChain";

export interface OccurrenceReport {
  id: number;
  token: string;
  periodStart: string;
  periodEnd: string;
  events: number;
  headHash: string;
  createdAt: string;
  revokedAt: string | null;
}

export async function createReport(vehicleId: number, from: Date, to: Date): Promise<OccurrenceReport> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/reports`, {
    method: "POST",
    body: JSON.stringify({ from: from.toISOString(), to: to.toISOString() }),
  });
  return data.report;
}

export async function listReports(vehicleId: number): Promise<OccurrenceReport[]> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/reports`);
  return data.reports;
}

export async function revokeReport(vehicleId: number, reportId: number): Promise<void> {
  await apiFetch(`/api/vehicles/${vehicleId}/reports/${reportId}/revoke`, { method: "POST" });
}

/** Link de verificação: o headHash vai no fragmento (#h=…), que o browser nunca envia ao servidor. */
export function verificationUrl(origin: string, r: Pick<OccurrenceReport, "token" | "headHash">): string {
  return `${origin}/verificar/${r.token}#h=${r.headHash}`;
}

export type PublicReportResult =
  | { status: "OK"; payload: PublicReportPayload }
  | { status: "REVOKED" | "NOT_FOUND" | "ERROR" };

/** Pedido público (sem sessão): não usa apiFetch, que exige sessão iniciada. */
export async function fetchPublicReport(token: string): Promise<PublicReportResult> {
  try {
    const res = await fetch(`${API_URL}/api/public/reports/${encodeURIComponent(token)}`, { cache: "no-store" });
    if (res.status === 410) return { status: "REVOKED" };
    if (res.status === 404) return { status: "NOT_FOUND" };
    if (!res.ok) return { status: "ERROR" };
    const body = await res.json();
    return { status: "OK", payload: { report: body.report, events: body.events } };
  } catch {
    return { status: "ERROR" };
  }
}
