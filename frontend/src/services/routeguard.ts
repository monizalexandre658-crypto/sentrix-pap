// RouteGuard: a app só fala com o backend SentriX; a chave do fornecedor de percursos nunca chega aqui.
import { apiFetch } from "./api";
import type { GeocodeResponse, RoutePoint, RoutesResponse } from "../lib/routeGuard";
import type { SavedPlace } from "../lib/savedPlaces";

// near: ponto de referência para ordenar por proximidade (todo o país continua a ser pesquisado).
export async function searchPlaces(query: string, near: { latitude: number; longitude: number } | null = null): Promise<GeocodeResponse> {
  const params = new URLSearchParams({ q: query });
  if (near) {
    params.set("lat", near.latitude.toFixed(4));
    params.set("lon", near.longitude.toFixed(4));
  }
  return apiFetch(`/api/routeguard/geocode?${params}`);
}

export async function calculateRoutes(origin: RoutePoint, destination: RoutePoint, avoidTolls: boolean): Promise<RoutesResponse> {
  return apiFetch("/api/routeguard/routes", {
    method: "POST",
    body: JSON.stringify({
      origin: { latitude: origin.latitude, longitude: origin.longitude },
      destination: { latitude: destination.latitude, longitude: destination.longitude },
      avoidTolls,
    }),
  });
}

// Locais guardados na conta (Casa, Trabalho e outros): aparecem em todos os dispositivos do cliente.

export async function fetchSavedPlaces(): Promise<SavedPlace[]> {
  return (await apiFetch("/api/routeguard/places")).places;
}

export async function saveSavedPlaces(places: SavedPlace[]): Promise<SavedPlace[]> {
  return (await apiFetch("/api/routeguard/places", { method: "PUT", body: JSON.stringify({ places }) })).places;
}
