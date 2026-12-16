// Locais de socorro mais próximos, a partir dos dados do OpenStreetMap, através do Nominatim.
// A política de utilização pede identificação, no máximo um pedido por segundo e sem pesquisas em massa.
// O limite de 1 pedido por segundo é partilhado com o RouteGuard (lib/nominatim).
import { NOMINATIM_SEARCH_URL as NOMINATIM_URL, NOMINATIM_USER_AGENT as USER_AGENT, nominatimThrottled as throttled } from "../../lib/nominatim";

const REQUEST_TIMEOUT_MS = 4_000;
const TOTAL_BUDGET_MS = 8_000;
const CACHE_MS = 10 * 60 * 1000;
const RESULT_LIMIT = 40;
// Graus à volta da posição (cerca de 5, 25 e 100 km): só alarga se não encontrar nada.
const SEARCH_RADII = [0.05, 0.25, 1];

export type PlaceKind = "police" | "hospital";

export interface NearbyPlace {
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
  distanceKm: number;
}

interface NominatimResult {
  name?: string;
  display_name?: string;
  lat?: string;
  lon?: string;
}

export function distanceKm(latA: number, lonA: number, latB: number, lonB: number): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(latB - latA);
  const dLon = toRad(lonB - lonA);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(latA)) * Math.cos(toRad(latB)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// O Nominatim não ordena por distância: a escolha é feita aqui.
export function pickNearest(results: NominatimResult[], latitude: number, longitude: number): NearbyPlace | null {
  let best: NearbyPlace | null = null;

  for (const result of results) {
    const lat = Number(result.lat);
    const lon = Number(result.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const distance = distanceKm(latitude, longitude, lat, lon);
    if (best && distance >= best.distanceKm) continue;

    best = {
      name: result.name?.trim() || "Sem nome registado",
      address: result.display_name?.trim() || null,
      latitude: lat,
      longitude: lon,
      distanceKm: Math.round(distance * 10) / 10,
    };
  }

  return best;
}

const cache = new Map<string, { place: NearbyPlace; expiresAt: number }>();
async function search(kind: PlaceKind, latitude: number, longitude: number, radius: number): Promise<NominatimResult[]> {
  const params = new URLSearchParams({
    format: "jsonv2",
    amenity: kind,
    limit: String(RESULT_LIMIT),
    bounded: "1",
    viewbox: `${longitude - radius},${latitude + radius},${longitude + radius},${latitude - radius}`,
  });

  const response = await fetch(`${NOMINATIM_URL}?${params}`, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Nominatim respondeu ${response.status}`);

  const data: unknown = await response.json();
  return Array.isArray(data) ? (data as NominatimResult[]) : [];
}

// Devolve null se não encontrar ou se o serviço falhar: um relatório de emergência nunca fica à espera disto.
export async function findNearestPlace(kind: PlaceKind, latitude: number, longitude: number): Promise<NearbyPlace | null> {
  if (process.env.NEARBY_LOOKUP === "off") return null;

  // Só sai do servidor uma posição arredondada (cerca de 100 m), sem dados da pessoa nem do veículo.
  const lat = Math.round(latitude * 1000) / 1000;
  const lon = Math.round(longitude * 1000) / 1000;
  const key = `${kind}:${lat},${lon}`;

  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.place;

  const deadline = Date.now() + TOTAL_BUDGET_MS;

  try {
    for (const radius of SEARCH_RADII) {
      if (Date.now() >= deadline) return null;

      const results = await throttled(() => search(kind, lat, lon, radius));
      const place = pickNearest(results, latitude, longitude);
      if (place) {
        cache.set(key, { place, expiresAt: Date.now() + CACHE_MS });
        return place;
      }
    }
  } catch (error) {
    console.error("[SentriX] Pesquisa de locais próximos falhou:", error instanceof Error ? error.message : "desconhecido");
  }

  return null;
}
