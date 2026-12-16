// RouteGuard — validação dos pedidos, cache e quota antes de chamar o fornecedor.
//
// Cache (Redis já existente, sem dependências novas):
//   - chaves com o prefixo do ambiente e um hash SHA-256 do pedido normalizado: as moradas pesquisadas e as
//     coordenadas não ficam em claro nos nomes das chaves;
//   - moradas: 24 h. Os locais quase não mudam e a quota de geocodificação é a mais baixa;
//   - percursos: 1 h. O ORS não usa trânsito em tempo real, por isso a resposta só muda com a atualização
//     dos dados do OpenStreetMap; 1 h mantém a resposta recente e limita o espaço ocupado;
//   - nenhum valor acima de 1 MB é guardado; todas as chaves expiram (TTL), por isso o espaço é limitado;
//   - se o Redis falhar na cache, o pedido continua sem cache (a cache é só uma poupança).
//
// Quota global (Redis): protege os limites do ORS partilhados por todos os utilizadores (directions:
// 2000/dia e 40/min, documentação oficial). Ficamos abaixo deles (35/min e 1800/dia por omissão).
// Geocodificação: o fornecedor indica 3000/dia no cabeçalho x-ratelimit-limit (confirmado num pedido real a
// 2026-11-30); o limite por minuto não é indicado, por isso fica conservador (50/min, 2700/dia).
// Se o Redis falhar aqui, o pedido é recusado (falha fechada): sem contador não há forma de garantir que a
// quota não se esgota.

import { createHash } from "crypto";
import { ValidationError } from "../../errors/validation-error";
import { getRedis } from "../../lib/redis";
import { redisNamespace } from "../../lib/redis-namespace";
import {
  ALTERNATIVES_MAX_STRAIGHT_KM,
  OpenRouteServiceProvider,
  RouteGuardError,
  isValidLatitude,
  isValidLongitude,
  type Coordinates,
  type PlaceResult,
  type RouteOption,
  type RouteProvider,
} from "./route-provider.service";
import { NominatimPlaceSearch, matchScore, nameScore, type PlaceSearchProvider } from "./nominatim-places.service";

const CACHE_VERSION = "v1";
export const GEOCODE_TTL_S = 24 * 60 * 60;
export const ROUTES_TTL_S = 60 * 60;
const MAX_CACHE_VALUE_BYTES = 1024 * 1024;

const QUERY_MIN = 3;
const QUERY_MAX = 200;
// Pontos a menos de 20 m: não há percurso para calcular.
const MIN_STRAIGHT_M = 20;
// O ORS aceita até 6000 km; o SentriX é usado em Portugal e Espanha. Um limite mais baixo evita que um
// pedido gaste tempo e quota com percursos que a app não precisa.
export const MAX_STRAIGHT_KM = 1500;

// ── Dependências (substituíveis nos testes) ────────────────────────────────

export interface RouteGuardCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export type QuotaKind = "geocode" | "routes";

export interface RouteGuardQuota {
  /** true se ainda há quota para um pedido ao fornecedor (e conta-o). */
  take(kind: QuotaKind): Promise<boolean>;
}

export const redisCache: RouteGuardCache = {
  async get(key) {
    return getRedis().get(key);
  },
  async set(key, value, ttlSeconds) {
    await getRedis().set(key, value, "EX", ttlSeconds);
  },
};

function envLimit(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

const QUOTA_LIMITS: Record<QuotaKind, { perMinute: () => number; perDay: () => number }> = {
  routes: {
    perMinute: () => envLimit("ROUTEGUARD_ORS_ROUTES_PER_MIN", 35),
    perDay: () => envLimit("ROUTEGUARD_ORS_ROUTES_PER_DAY", 1800),
  },
  geocode: {
    perMinute: () => envLimit("ROUTEGUARD_ORS_GEOCODE_PER_MIN", 50),
    perDay: () => envLimit("ROUTEGUARD_ORS_GEOCODE_PER_DAY", 2700),
  },
};

export const redisQuota: RouteGuardQuota = {
  async take(kind) {
    const now = Date.now();
    const base = `${redisNamespace()}:routeguard:ors:${kind}`;
    const minuteKey = `${base}:m:${Math.floor(now / 60_000)}`;
    const dayKey = `${base}:d:${new Date(now).toISOString().slice(0, 10)}`;
    const result = await getRedis()
      .multi()
      .incr(minuteKey)
      .expire(minuteKey, 120)
      .incr(dayKey)
      .expire(dayKey, 2 * 24 * 60 * 60)
      .exec();
    if (!result) throw new Error("transação Redis sem resultado");
    const perMinute = Number(result[0]?.[1]);
    const perDay = Number(result[2]?.[1]);
    if (!Number.isFinite(perMinute) || !Number.isFinite(perDay)) throw new Error("contador Redis inválido");
    const limits = QUOTA_LIMITS[kind];
    return perMinute <= limits.perMinute() && perDay <= limits.perDay();
  },
};

// ── Validação ──────────────────────────────────────────────────────────────

const DECIMAL = /^-?\d{1,3}(\.\d{1,10})?$/;

// Ponto de referência opcional da pesquisa (?lat=&lon=, vindos da query string): os dois ou nenhum.
// Arredondado a 0,01° (~1 km): chega para ordenar por proximidade e não revela a posição exata ao fornecedor.
export function parseNearPoint(rawLat: unknown, rawLon: unknown): Coordinates | null {
  if (rawLat === undefined && rawLon === undefined) return null;
  if (typeof rawLat !== "string" || typeof rawLon !== "string" || !DECIMAL.test(rawLat) || !DECIMAL.test(rawLon)) {
    throw new ValidationError("O ponto de referência da pesquisa é inválido.");
  }
  const latitude = Number(rawLat);
  const longitude = Number(rawLon);
  if (!isValidLatitude(latitude) || !isValidLongitude(longitude)) {
    throw new ValidationError("O ponto de referência da pesquisa está fora dos limites.");
  }
  return { latitude: Math.round(latitude * 100) / 100, longitude: Math.round(longitude * 100) / 100 };
}

// Normaliza a pesquisa: sem espaços a mais, sem caracteres de controlo, entre 3 e 200 caracteres.
export function parseGeocodeQuery(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("Indique a morada a pesquisar.");
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new ValidationError("A pesquisa contém caracteres inválidos.");
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length < QUERY_MIN) throw new ValidationError(`A pesquisa tem de ter pelo menos ${QUERY_MIN} caracteres.`);
  if (text.length > QUERY_MAX) throw new ValidationError(`A pesquisa não pode ter mais de ${QUERY_MAX} caracteres.`);
  return text;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function onlyKeys(value: Record<string, unknown>, allowed: string[], label: string) {
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length > 0) throw new ValidationError(`${label}: campo não permitido.`);
}

function parsePoint(value: unknown, label: string): Coordinates {
  if (!isRecord(value)) throw new ValidationError(`${label}: indique a latitude e a longitude.`);
  onlyKeys(value, ["latitude", "longitude"], label);
  const { latitude, longitude } = value;
  // Só números: "38.7" em texto é recusado, para não aceitar formatos ambíguos.
  if (!isValidLatitude(latitude)) throw new ValidationError(`${label}: latitude inválida (entre -90 e 90).`);
  if (!isValidLongitude(longitude)) throw new ValidationError(`${label}: longitude inválida (entre -180 e 180).`);
  return { latitude, longitude };
}

export function straightDistanceKm(a: Coordinates, b: Coordinates): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// ~1 m de precisão: o que se envia ao fornecedor e o que forma a chave da cache.
const roundCoord = (value: number) => Math.round(value * 1e5) / 1e5;

export interface RouteRequest {
  origin: Coordinates;
  destination: Coordinates;
  avoidTolls: boolean;
}

export function parseRouteRequest(body: unknown): RouteRequest {
  if (!isRecord(body)) throw new ValidationError("Pedido inválido.");
  onlyKeys(body, ["origin", "destination", "avoidTolls"], "Pedido");
  const origin = parsePoint(body.origin, "Origem");
  const destination = parsePoint(body.destination, "Destino");
  if (body.avoidTolls !== undefined && typeof body.avoidTolls !== "boolean") {
    throw new ValidationError("avoidTolls tem de ser verdadeiro ou falso.");
  }

  const rounded = {
    origin: { latitude: roundCoord(origin.latitude), longitude: roundCoord(origin.longitude) },
    destination: { latitude: roundCoord(destination.latitude), longitude: roundCoord(destination.longitude) },
  };
  const km = straightDistanceKm(rounded.origin, rounded.destination);
  if (km * 1000 < MIN_STRAIGHT_M) throw new ValidationError("A origem e o destino são o mesmo local.");
  if (km > MAX_STRAIGHT_KM) throw new ValidationError(`A distância entre a origem e o destino ultrapassa ${MAX_STRAIGHT_KM} km.`);

  return { ...rounded, avoidTolls: body.avoidTolls === true };
}

// ── Resultado ──────────────────────────────────────────────────────────────

export type LimitationCode =
  | "NO_LIVE_TRAFFIC"
  | "NO_TOLL_PRICES"
  | "TOLLS_UNKNOWN"
  | "TOLLS_NOT_AVOIDED"
  | "ALTERNATIVES_NOT_AVAILABLE_FOR_DISTANCE"
  | "NO_ALTERNATIVES_FOUND";

const LIMITATION_MESSAGES: Record<LimitationCode, string> = {
  NO_LIVE_TRAFFIC: "As durações são estimativas e não têm em conta o trânsito em tempo real.",
  NO_TOLL_PRICES: "É indicado se o percurso tem portagens, mas não o preço.",
  TOLLS_UNKNOWN: "Não foi possível saber se algum dos percursos tem portagens.",
  TOLLS_NOT_AVOIDED: "Não foi possível evitar todas as portagens neste percurso.",
  ALTERNATIVES_NOT_AVAILABLE_FOR_DISTANCE: "Em percursos longos só é calculado o percurso principal.",
  NO_ALTERNATIVES_FOUND: "Não foram encontrados percursos alternativos.",
};

export interface Limitation {
  code: LimitationCode;
  message: string;
}

export interface RoutesResult {
  routes: RouteOption[];
  avoidTolls: boolean;
  limitations: Limitation[];
  cached: boolean;
}

export interface GeocodeResult {
  results: PlaceResult[];
  cached: boolean;
}

function limitationsFor(request: RouteRequest, alternativesRequested: boolean, routes: RouteOption[]): Limitation[] {
  const codes: LimitationCode[] = ["NO_LIVE_TRAFFIC", "NO_TOLL_PRICES"];
  if (!alternativesRequested) codes.push("ALTERNATIVES_NOT_AVAILABLE_FOR_DISTANCE");
  else if (routes.length < 2) codes.push("NO_ALTERNATIVES_FOUND");
  if (routes.some((route) => !route.tolls.available)) codes.push("TOLLS_UNKNOWN");
  if (request.avoidTolls && routes.some((route) => route.tolls.hasTolls === true)) codes.push("TOLLS_NOT_AVOIDED");
  return codes.map((code) => ({ code, message: LIMITATION_MESSAGES[code] }));
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// ── Serviço ────────────────────────────────────────────────────────────────

const MAX_MERGED_PLACES = 8;
// Troços da mesma rua chegam como resultados separados (um por código postal).
const SAME_NAME_M = 1500;

// Junta as duas fontes: primeiro os resultados cujo nome tem as palavras pesquisadas, depois os que as têm na
// morada; em empate, o OpenStreetMap/Nominatim (mais completo nas ruas). Sem repetidos.
export function mergePlaces(query: string, osm: PlaceResult[], ors: PlaceResult[]): PlaceResult[] {
  const ranked = [...osm, ...ors]
    .map((place, order) => ({ place, order, name: nameScore(query, place), full: matchScore(query, place) }))
    .sort((a, b) => b.name - a.name || b.full - a.full || a.order - b.order);

  // "Praceta São João 9" e "Praceta São João 6" são a mesma rua: o número de porta não conta na comparação.
  const baseName = (name: string) => name.toLowerCase().replace(/\s+\d+[a-z]?$/, "");
  const kept: PlaceResult[] = [];
  for (const { place } of ranked) {
    const duplicate = kept.some((other) =>
      other.address.toLowerCase() === place.address.toLowerCase() ||
      (baseName(other.name) === baseName(place.name) &&
        straightDistanceKm(other, place) * 1000 < SAME_NAME_M));
    if (duplicate) continue;
    kept.push({ ...place, id: `place-${kept.length + 1}` });
    if (kept.length >= MAX_MERGED_PLACES) break;
  }
  return kept;
}

export interface RouteGuardDeps {
  provider: RouteProvider;
  /** Segunda fonte de moradas (Nominatim). Opcional: sem ela, só o fornecedor principal. */
  places?: PlaceSearchProvider;
  cache: RouteGuardCache;
  quota: RouteGuardQuota;
  namespace: () => string;
}

export class RouteGuardService {
  private cacheWarnedAt = 0;

  constructor(private readonly deps: RouteGuardDeps) {}

  private cacheKey(kind: string, parts: string): string {
    return `${this.deps.namespace()}:routeguard:cache:${CACHE_VERSION}:${this.deps.provider.name}:${kind}:${hash(parts)}`;
  }

  // Sem cache não há erro para o utilizador: avisa-se nos registos, no máximo uma vez por minuto.
  private warnCache(error: unknown) {
    if (Date.now() - this.cacheWarnedAt < 60_000) return;
    this.cacheWarnedAt = Date.now();
    console.warn("[SentriX RouteGuard] cache indisponível, a continuar sem cache:", error instanceof Error ? error.name : "desconhecido");
  }

  private async readCache<T>(key: string, isValid: (value: unknown) => value is T): Promise<T | null> {
    try {
      const raw = await this.deps.cache.get(key);
      if (raw === null) return null;
      const value: unknown = JSON.parse(raw);
      return isValid(value) ? value : null;
    } catch (error) {
      this.warnCache(error);
      return null;
    }
  }

  private async writeCache(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const raw = JSON.stringify(value);
    if (Buffer.byteLength(raw) > MAX_CACHE_VALUE_BYTES) return;
    try {
      await this.deps.cache.set(key, raw, ttlSeconds);
    } catch (error) {
      this.warnCache(error);
    }
  }

  private async takeQuota(kind: QuotaKind): Promise<void> {
    let allowed: boolean;
    try {
      allowed = await this.deps.quota.take(kind);
    } catch (error) {
      console.error("[SentriX RouteGuard] contador de quota indisponível:", error instanceof Error ? error.name : "desconhecido");
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }
    if (!allowed) throw new RouteGuardError("ROUTEGUARD_QUOTA");
  }

  async geocode(rawQuery: unknown, rawLat?: unknown, rawLon?: unknown): Promise<GeocodeResult> {
    const query = parseGeocodeQuery(rawQuery);
    const near = parseNearPoint(rawLat, rawLon);
    const key = this.cacheKey(
      "geo",
      `v3|${this.deps.places ? "osm" : "-"}|${process.env.ROUTEGUARD_GEOCODE_COUNTRY ?? "PT"}|${near ? `${near.latitude},${near.longitude}` : "-"}|${query.toLowerCase()}`,
    );

    const cached = await this.readCache(key, isPlaceList);
    if (cached) return { results: cached, cached: true };

    // As duas fontes em paralelo: basta uma responder. Só falha se as duas falharem.
    const [ors, osm] = await Promise.allSettled([
      (async () => {
        await this.takeQuota("geocode");
        return this.deps.provider.geocode(query, near);
      })(),
      this.deps.places ? this.deps.places.search(query, near) : Promise.resolve<PlaceResult[]>([]),
    ]);
    if (ors.status === "rejected" && osm.status === "rejected") throw ors.reason;
    if (ors.status === "rejected" && !this.deps.places) throw ors.reason;

    const results = mergePlaces(query, osm.status === "fulfilled" ? osm.value : [], ors.status === "fulfilled" ? ors.value : []);
    // Uma fonte falhou: o resultado fica incompleto e não vai para a cache.
    if (ors.status === "fulfilled" && (osm.status === "fulfilled" || !this.deps.places)) {
      await this.writeCache(key, results, GEOCODE_TTL_S);
    }
    return { results, cached: false };
  }

  async routes(body: unknown): Promise<RoutesResult> {
    const request = parseRouteRequest(body);
    const alternatives = straightDistanceKm(request.origin, request.destination) <= ALTERNATIVES_MAX_STRAIGHT_KM;
    const { origin, destination, avoidTolls } = request;
    const key = this.cacheKey(
      "route",
      [origin.latitude, origin.longitude, destination.latitude, destination.longitude, avoidTolls, alternatives,
        process.env.ROUTEGUARD_LANGUAGE ?? "pt"].join("|"),
    );

    let routes = await this.readCache(key, isRouteList);
    const cached = routes !== null;
    if (!routes) {
      await this.takeQuota("routes");
      routes = await this.deps.provider.routes({ origin, destination, avoidTolls, alternatives });
      await this.writeCache(key, routes, ROUTES_TTL_S);
    }

    return { routes, avoidTolls, limitations: limitationsFor(request, alternatives, routes), cached };
  }
}

// O que vem da cache é verificado na forma básica: uma entrada estragada é tratada como inexistente.
function isPlaceList(value: unknown): value is PlaceResult[] {
  return Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.name === "string"
    && isValidLatitude(item.latitude) && isValidLongitude(item.longitude));
}

function isRouteList(value: unknown): value is RouteOption[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => isRecord(item)
    && typeof item.distanceM === "number" && typeof item.durationS === "number"
    && isRecord(item.geometry) && Array.isArray(item.geometry.coordinates)
    && Array.isArray(item.instructions) && isRecord(item.tolls));
}

export const routeGuardService = new RouteGuardService({
  provider: new OpenRouteServiceProvider(),
  places: new NominatimPlaceSearch(),
  cache: redisCache,
  quota: redisQuota,
  namespace: () => redisNamespace(),
});
