// O que outros painéis pedem para mostrar no mapa principal, sem passar propriedades por toda a app:
// o percurso escolhido no Histórico e o local de socorro (esquadra ou hospital) de um relatório.
// Cada painel limpa o que pôs quando fecha.
import { useSyncExternalStore } from "react";
import type { MapRoute } from "./routeGuard";

export interface MapPlace {
  kind: "police" | "hospital";
  name: string;
  latitude: number;
  longitude: number;
  distanceKm: number;
}

interface MapOverlayState {
  historyRoute: MapRoute | null;
  place: MapPlace | null;
}

let state: MapOverlayState = { historyRoute: null, place: null };
const listeners = new Set<() => void>();

function update(patch: Partial<MapOverlayState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export const mapOverlay = {
  showHistoryRoute: (route: MapRoute | null) => update({ historyRoute: route }),
  showPlace: (place: MapPlace | null) => update({ place }),
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useMapOverlay(): MapOverlayState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}
