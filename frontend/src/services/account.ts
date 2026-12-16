import { apiFetch } from "./api";

/** Guarda o email do contacto de emergência; devolve-o como o servidor o guardou (minúsculas). */
export async function saveEmergencyEmail(emergencyEmail: string): Promise<string> {
  const data = await apiFetch("/api/auth/emergency-email", {
    method: "POST",
    body: JSON.stringify({ emergencyEmail }),
  });
  return data.user?.emergencyEmail ?? emergencyEmail.trim().toLowerCase();
}

/** to: contacto de emergência; owner: email da conta (recebe a mesma cópia). */
export type ShareTheftResult =
  | { status: "QUEUED"; to: string | null; owner: string; reportToken: string; reportCreated: boolean }
  | { status: "ALREADY_SENT"; to: string | null; owner: string };

/** Envia os dois relatórios do roubo em PDF (de roubo e verificável) ao contacto de emergência e ao dono. */
export async function shareTheftReports(vehicleId: number): Promise<ShareTheftResult> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/theft-report/share`, { method: "POST" });
  return data.status === "QUEUED"
    ? { status: "QUEUED", to: data.to, owner: data.owner, reportToken: data.reportToken, reportCreated: data.reportCreated }
    : { status: "ALREADY_SENT", to: data.to, owner: data.owner };
}
