// RouteGuard — segunda fonte de moradas: Nominatim (o motor de pesquisa do próprio OpenStreetMap).
//
// Porquê: o índice de moradas do ORS (Pelias) não tem todas as ruas. Caso real (2026-11-30):
// "Praceta de São Lázaro", em Santarém, existe no OpenStreetMap mas o ORS só devolvia "Santarém, Portugal";
// o Nominatim encontra-a. Corre em paralelo com o ORS e os resultados são juntados no RouteGuardService.
//
// Regras do Nominatim: identificação, 1 pedido por segundo no total (limitador partilhado em lib/nominatim),
// cache dos resultados (feita no RouteGuardService) e só pesquisas pedidas pela pessoa (nunca letra a letra).
import { NOMINATIM_SEARCH_URL, NOMINATIM_USER_AGENT, nominatimThrottled } from "../../lib/nominatim";
import {
  RouteGuardError,
  isValidLatitude,
  isValidLongitude,
  type Coordinates,
  type FetchLike,
  type PlaceResult,
} from "./route-provider.service";

const DEFAULT_TIMEOUT_MS = 4_000;
const MAX_RESULTS = 8;
const MAX_TEXT = 300;
// Graus à volta da referência que o Nominatim prefere (sem excluir o resto do país): ~50 km.
const VIEWBOX_DEGREES = 0.5;

export interface PlaceSearchProvider {
  readonly name: string;
  search(text: string, near: Coordinates | null): Promise<PlaceResult[]>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return clean.length > 0 ? clean.slice(0, MAX_TEXT) : null;
}

const STREET_TYPES = new Set([
  "road", "residential", "tertiary", "secondary", "primary", "trunk", "unclassified", "living_street",
  "pedestrian", "service", "street", "square",
]);

// Morada curta e legível: "Praceta de São Lázaro, Marvila, Santarém, 2000-230".
function shortAddress(address: Record<string, unknown>, fallback: string): string {
  const road = text(address.road) ?? text(address.pedestrian) ?? text(address.square);
  const number = text(address.house_number);
  const parts = [
    road ? (number ? `${road} ${number}` : road) : null,
    text(address.suburb) ?? text(address.neighbourhood) ?? text(address.quarter),
    text(address.city) ?? text(address.town) ?? text(address.village) ?? text(address.municipality),
    text(address.postcode),
  ].filter((part): part is string => Boolean(part));
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  return unique.length > 0 ? unique.join(", ") : fallback;
}

export function convertNominatimPlaces(data: unknown): PlaceResult[] {
  if (!Array.isArray(data)) throw new Error("resposta do Nominatim não é uma lista");
  const places: PlaceResult[] = [];
  for (const item of data) {
    if (places.length >= MAX_RESULTS) break;
    if (!isRecord(item)) continue;
    const latitude = Number(item.lat);
    const longitude = Number(item.lon);
    if (!isValidLatitude(latitude) || !isValidLongitude(longitude)) continue;
    const display = text(item.display_name);
    if (!display) continue;
    const address = isRecord(item.address) ? item.address : {};
    const label = shortAddress(address, display);
    const type = typeof item.addresstype === "string" ? item.addresstype : "";
    const kind = text(address.house_number) ? "address" : STREET_TYPES.has(type) || STREET_TYPES.has(String(item.type)) ? "street" : type || "place";
    const name = text(item.name) ?? label.split(",")[0];
    places.push({
      id: `osm-${places.length + 1}`,
      name,
      address: label,
      latitude: Math.round(latitude * 1e6) / 1e6,
      longitude: Math.round(longitude * 1e6) / 1e6,
      kind,
    });
  }
  return places;
}

// "praceta são lázaro" → "praceta de são lázaro": o nome oficial leva quase sempre "de", e sem ele o
// Nominatim não encontra a rua (testado). Só se aplica quando o tipo de via vem logo seguido do nome.
const STREET_WORD = /^(rua|praceta|avenida|av\.|travessa|largo|praça|praca|beco|estrada|alameda|calçada|calcada|rotunda|caminho|bairro|urbanização|urbanizacao)\s+(?!(de|da|do|das|dos)\s)/i;

export function withParticle(query: string): string | null {
  return STREET_WORD.test(query) ? query.replace(STREET_WORD, (_match, type: string) => `${type} de `) : null;
}

export interface NominatimOptions {
  fetch?: FetchLike;
  timeoutMs?: () => number;
  enabled?: () => boolean;
  country?: () => string;
  throttle?: <T>(work: () => Promise<T>) => Promise<T>;
}

export class NominatimPlaceSearch implements PlaceSearchProvider {
  readonly name = "nominatim";
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: () => number;
  private readonly enabled: () => boolean;
  private readonly country: () => string;
  private readonly throttle: <T>(work: () => Promise<T>) => Promise<T>;

  constructor(options: NominatimOptions = {}) {
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? (() => DEFAULT_TIMEOUT_MS);
    this.enabled = options.enabled ?? (() => process.env.ROUTEGUARD_NOMINATIM !== "off");
    this.country = options.country ?? (() => (process.env.ROUTEGUARD_GEOCODE_COUNTRY?.trim() || "PT").toLowerCase());
    this.throttle = options.throttle ?? nominatimThrottled;
  }

  private async request(query: string, near: Coordinates | null): Promise<PlaceResult[]> {
    const params = new URLSearchParams({
      q: query,
      format: "jsonv2",
      addressdetails: "1",
      limit: String(MAX_RESULTS),
      "accept-language": "pt",
    });
    const country = this.country();
    if (/^[a-z]{2}(,[a-z]{2})*$/.test(country)) params.set("countrycodes", country);
    if (near) {
      // Preferência pela zona da referência, sem excluir o resto (bounded=0).
      params.set("viewbox", [
        near.longitude - VIEWBOX_DEGREES, near.latitude + VIEWBOX_DEGREES,
        near.longitude + VIEWBOX_DEGREES, near.latitude - VIEWBOX_DEGREES,
      ].join(","));
      params.set("bounded", "0");
    }

    let response: Response;
    try {
      response = await this.throttle(() =>
        this.fetchImpl(`${NOMINATIM_SEARCH_URL}?${params}`, {
          method: "GET",
          headers: { "User-Agent": NOMINATIM_USER_AGENT, Accept: "application/json" },
          signal: AbortSignal.timeout(this.timeoutMs()),
        }),
      );
    } catch (error) {
      const name = error instanceof Error ? error.name : "desconhecido";
      console.error(`[SentriX RouteGuard] Nominatim: falha ao contactar (${name}).`);
      throw new RouteGuardError(name === "TimeoutError" || name === "AbortError" ? "ROUTEGUARD_TIMEOUT" : "ROUTEGUARD_UNAVAILABLE");
    }
    if (!response.ok) {
      console.error(`[SentriX RouteGuard] Nominatim respondeu ${response.status}.`);
      throw new RouteGuardError(response.status === 429 ? "ROUTEGUARD_QUOTA" : "ROUTEGUARD_UNAVAILABLE");
    }
    try {
      return convertNominatimPlaces(await response.json());
    } catch {
      console.error("[SentriX RouteGuard] Nominatim: resposta inválida.");
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }
  }

  async search(query: string, near: Coordinates | null): Promise<PlaceResult[]> {
    if (!this.enabled()) return [];
    const first = await this.request(query, near);
    // Nenhum resultado com o nome pesquisado: tenta-se uma vez com "de" (ex.: "praceta de são lázaro").
    const variant = withParticle(query);
    if (!variant || first.some((place) => nameScore(query, place) === 1)) return first;
    const second = await this.request(variant, near);
    return [...second, ...first];
  }
}

// ── Pontuação comum às duas fontes ─────────────────────────────────────────

const PARTICLES = new Set(["de", "da", "do", "das", "dos", "e", "a", "o"]);

export function significantWords(value: string): string[] {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !PARTICLES.has(word) && !/^\d+$/.test(word));
}

function fraction(wanted: string[], haystack: string): number {
  if (wanted.length === 0) return 0;
  const found = new Set(significantWords(haystack));
  return wanted.filter((word) => found.has(word)).length / wanted.length;
}

/** Fração das palavras pesquisadas (sem "de", números, acentos) que aparecem no nome ou na morada. */
export function matchScore(query: string, place: PlaceResult): number {
  return fraction(significantWords(query), `${place.name} ${place.address}`);
}

/**
 * Fração das palavras do NOME pesquisado (o que vem antes da primeira vírgula: "praceta são lázaro 9" ou
 * "Rua de Santa Catarina" em "Rua de Santa Catarina, Porto") que aparecem no nome do resultado.
 * Evita falsos acertos: "Praceta André Soares, São José de São Lázaro" tem as palavras na freguesia, não na rua.
 */
export function nameScore(query: string, place: PlaceResult): number {
  return fraction(significantWords(query.split(",")[0]), place.name);
}
