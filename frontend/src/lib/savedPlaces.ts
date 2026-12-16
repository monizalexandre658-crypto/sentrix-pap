// RouteGuard — locais guardados (Casa, Trabalho e outros), como atalhos para o destino.
//
// Guardados na conta (servidor: /api/routeguard/places), para aparecerem em todos os dispositivos do cliente.
// Aqui fica também uma cópia local por conta (localStorage), que serve de reserva sem rede.
import type { RoutePoint } from "./routeGuard";

export type SavedPlaceKind = "home" | "work" | "custom";

export interface SavedPlace {
  id: string;
  kind: SavedPlaceKind;
  label: string;
  point: RoutePoint;
}

const MAX_CUSTOM = 8;
const MAX_LABEL = 30;

export const storageKey = (accountId: number | string) => `sentrix_routeguard_places_${accountId}`;

function isPoint(value: unknown): value is RoutePoint {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Record<string, unknown>;
  return (
    typeof point.label === "string" &&
    (point.detail === null || typeof point.detail === "string") &&
    typeof point.latitude === "number" && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    typeof point.longitude === "number" && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
  );
}

// Lê o que estiver guardado, ignorando entradas estragadas ou de versões antigas.
export function parseSavedPlaces(raw: string | null): SavedPlace[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const places: SavedPlace[] = [];
  for (const item of data) {
    if (typeof item !== "object" || item === null) continue;
    const place = item as Record<string, unknown>;
    if (typeof place.id !== "string" || typeof place.label !== "string" || !isPoint(place.point)) continue;
    if (place.kind !== "home" && place.kind !== "work" && place.kind !== "custom") continue;
    const { label, detail, latitude, longitude } = place.point;
    places.push({ id: place.id, kind: place.kind, label: place.label.slice(0, MAX_LABEL), point: { label, detail, latitude, longitude } });
  }
  return places;
}

export const findKind = (places: SavedPlace[], kind: "home" | "work") => places.find((place) => place.kind === kind) ?? null;

/** Casa e Trabalho são únicos (substituem o anterior); os outros acumulam até 8. */
export function upsertPlace(places: SavedPlace[], kind: SavedPlaceKind, label: string, point: RoutePoint, id?: string): SavedPlace[] {
  const name = label.trim().slice(0, MAX_LABEL) || (kind === "home" ? "Casa" : kind === "work" ? "Trabalho" : "Local");
  const clean: RoutePoint = { label: point.label, detail: point.detail, latitude: point.latitude, longitude: point.longitude };
  if (kind !== "custom") {
    return [...places.filter((place) => place.kind !== kind), { id: kind, kind, label: name, point: clean }];
  }
  const existing = id ? places.find((place) => place.id === id) : undefined;
  if (existing) return places.map((place) => (place.id === id ? { ...place, label: name, point: clean } : place));
  if (places.filter((place) => place.kind === "custom").length >= MAX_CUSTOM) return places;
  // Identificador único mesmo para dois locais criados no mesmo milissegundo.
  let id_ = `custom-${Date.now().toString(36)}`;
  for (let suffix = 1; places.some((place) => place.id === id_); suffix++) id_ = `custom-${Date.now().toString(36)}-${suffix}`;
  return [...places, { id: id_, kind, label: name, point: clean }];
}

export const removePlace = (places: SavedPlace[], id: string) => places.filter((place) => place.id !== id);

export const canAddCustom = (places: SavedPlace[]) => places.filter((place) => place.kind === "custom").length < MAX_CUSTOM;

export function loadSavedPlaces(accountId: number | string): SavedPlace[] {
  try {
    return parseSavedPlaces(localStorage.getItem(storageKey(accountId)));
  } catch {
    return [];
  }
}

export function storeSavedPlaces(accountId: number | string, places: SavedPlace[]): boolean {
  try {
    localStorage.setItem(storageKey(accountId), JSON.stringify(places));
    return true;
  } catch {
    // Sem armazenamento (ex.: navegação privada): os atalhos ficam só até fechar a página.
    return false;
  }
}
