import type { FleetVehicle } from "../../services/admin";

export const TRUST_LABEL: Record<string, string> = {
  NORMAL: "Normal", SUSPEITO: "Suspeito", CRITICO: "Crítico", ROUBO_PROVAVEL: "Roubo provável",
};

export const POSITION_LABEL: Record<FleetVehicle["positionState"], string> = {
  REALTIME: "Tempo real", LAST_KNOWN: "Última posição conhecida", UNAVAILABLE: "Sem posição",
};

// Uma cor por estado, igual no mapa, na legenda e nos indicadores:
// vermelho = crítico/roubo · amarelo = suspeito · verde = normal em tempo real · cinzento = sem comunicação recente.
export type VehicleCategory = "risk" | "suspect" | "live" | "stale";

export const CATEGORY: Record<VehicleCategory, { label: string; color: string }> = {
  risk: { label: "Crítico / roubo", color: "#f05252" },
  suspect: { label: "Suspeito", color: "#f2b43c" },
  live: { label: "Normal · tempo real", color: "#3ecf8e" },
  stale: { label: "Sem comunicação recente", color: "#8b95a7" },
};

export const CATEGORY_ORDER: VehicleCategory[] = ["risk", "suspect", "live", "stale"];

export function vehicleCategory(v: Pick<FleetVehicle, "trustState" | "positionState">): VehicleCategory {
  if (v.trustState === "CRITICO" || v.trustState === "ROUBO_PROVAVEL") return "risk";
  if (v.trustState === "SUSPEITO") return "suspect";
  return v.positionState === "REALTIME" ? "live" : "stale";
}
