// RouteGuard — fornecedor de moradas e percursos.
//
// Só este ficheiro conhece o OpenRouteService (ORS). O resto do SentriX trabalha com o formato interno
// (PlaceResult, RouteOption), para que trocar de fornecedor não obrigue a mexer nas rotas nem na app.
//
// Regras do ORS (documentação oficial, consultada em 2026-11-29):
//   - a chave nunca pode ser usada do lado do cliente: só o backend a conhece (ORS_API_KEY);
//   - directions: 2000 pedidos por dia e 40 por minuto (403 quando acaba a quota diária, 429 por minuto);
//   - alternativas: no máximo 3, e só em percursos até 100 km;
//   - portagens: options.avoid_features ["tollways"] e extra_info "tollways" (0 = sem portagem, 1 = portagem),
//     só para perfis de condução. O ORS não dá preços de portagens.
//
// Nada do que chega do ORS é confiado sem validação: números finitos, coordenadas dentro dos limites,
// tamanhos máximos e textos cortados. Os registos nunca levam a chave, moradas nem coordenadas.

// Desde 2026-11-24 o endereço api.openrouteservice.org responde 410: os serviços passaram para api.heigit.org
// (anúncio oficial: ask.openrouteservice.org/t/7912). A mesma chave serve para os novos endereços.
const DIRECTIONS_URL = "https://api.heigit.org/openrouteservice/v2/directions";
const GEOCODE_URL = "https://api.heigit.org/pelias/v1/search";
const PROFILE = "driving-car";
const DEFAULT_TIMEOUT_MS = 8_000;
// Uma resposta maior do que isto não é um percurso razoável: é recusada antes de ser interpretada.
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_ROUTES = 3;
// Muitas ruas têm o mesmo nome em dezenas de localidades: pedem-se 10 e mostram-se até 8, sem repetidos.
const PLACES_REQUESTED = 10;
const MAX_PLACES = 8;
const MAX_STEPS_PER_ROUTE = 500;
const MAX_TEXT = 300;
// Linha reta acima da qual não se pedem alternativas: o ORS só as dá até 100 km de percurso, e um percurso
// por estrada é quase sempre mais longo do que a linha reta.
export const ALTERNATIVES_MAX_STRAIGHT_KM = 70;

export const ROUTEGUARD_ATTRIBUTION = "© openrouteservice.org by HeiGIT | © OpenStreetMap contributors";

// ── Formato interno ─────────────────────────────────────────────────────────

export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface PlaceResult {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  kind: string;
}

export type InstructionKind =
  | "left" | "right" | "sharp_left" | "sharp_right" | "slight_left" | "slight_right" | "straight"
  | "enter_roundabout" | "exit_roundabout" | "u_turn" | "arrive" | "depart" | "keep_left" | "keep_right"
  | "other";

export interface RouteInstruction {
  text: string;
  kind: InstructionKind;
  street: string | null;
  distanceM: number;
  durationS: number;
}

export interface TollInfo {
  /** O fornecedor disse se há portagens neste percurso. */
  available: boolean;
  hasTolls: boolean | null;
  tollDistanceM: number | null;
}

export interface RouteOption {
  id: string;
  distanceM: number;
  durationS: number;
  geometry: { type: "LineString"; coordinates: Array<[number, number]> };
  bbox: [number, number, number, number] | null;
  instructions: RouteInstruction[];
  tolls: TollInfo;
}

export interface RouteQuery {
  origin: Coordinates;
  destination: Coordinates;
  avoidTolls: boolean;
  alternatives: boolean;
}

export interface RouteProvider {
  readonly name: string;
  /** near: ponto de referência opcional (os resultados mais perto aparecem primeiro; nada é excluído). */
  geocode(text: string, near?: Coordinates | null): Promise<PlaceResult[]>;
  routes(query: RouteQuery): Promise<RouteOption[]>;
}

// ── Erros ──────────────────────────────────────────────────────────────────

export type RouteGuardErrorCode =
  | "ROUTEGUARD_NOT_CONFIGURED"
  | "ROUTEGUARD_QUOTA"
  | "ROUTEGUARD_TIMEOUT"
  | "ROUTEGUARD_UNAVAILABLE"
  | "ROUTEGUARD_NO_ROUTE";

const ERROR_STATUS: Record<RouteGuardErrorCode, number> = {
  ROUTEGUARD_NOT_CONFIGURED: 503,
  ROUTEGUARD_QUOTA: 503,
  ROUTEGUARD_TIMEOUT: 504,
  ROUTEGUARD_UNAVAILABLE: 503,
  ROUTEGUARD_NO_ROUTE: 422,
};

const ERROR_MESSAGE: Record<RouteGuardErrorCode, string> = {
  ROUTEGUARD_NOT_CONFIGURED: "O serviço de percursos ainda não está configurado.",
  ROUTEGUARD_QUOTA: "O serviço de percursos atingiu o limite de pedidos. Tente novamente mais tarde.",
  ROUTEGUARD_TIMEOUT: "O serviço de percursos demorou demasiado a responder. Tente novamente.",
  ROUTEGUARD_UNAVAILABLE: "O serviço de percursos está temporariamente indisponível. Tente novamente mais tarde.",
  ROUTEGUARD_NO_ROUTE: "Não foi encontrado nenhum percurso entre estes dois pontos.",
};

export class RouteGuardError extends Error {
  readonly status: number;
  constructor(readonly code: RouteGuardErrorCode) {
    super(ERROR_MESSAGE[code]);
    this.name = "RouteGuardError";
    this.status = ERROR_STATUS[code];
  }
}

// Erro de forma da resposta: fica nos registos como "resposta inválida", sem o conteúdo.
class InvalidProviderResponse extends Error {}

// ── Validação dos dados do fornecedor ───────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finiteNonNegative = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function isValidLatitude(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -90 && value <= 90;
}

export function isValidLongitude(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= -180 && value <= 180;
}

// Pares [longitude, latitude] (ordem GeoJSON).
function lonLat(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const [lon, lat] = value;
  return isValidLongitude(lon) && isValidLatitude(lat) ? [lon, lat] : null;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Sem caracteres de controlo; o texto é sempre mostrado como texto, mas não se guarda lixo.
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text.length > 0 ? text.slice(0, MAX_TEXT) : null;
}

const round = (value: number, decimals: number) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

// Códigos de instrução do ORS (documentação "Instruction Types").
const INSTRUCTION_KINDS: Record<number, InstructionKind> = {
  0: "left", 1: "right", 2: "sharp_left", 3: "sharp_right", 4: "slight_left", 5: "slight_right",
  6: "straight", 7: "enter_roundabout", 8: "exit_roundabout", 9: "u_turn", 10: "arrive", 11: "depart",
  12: "keep_left", 13: "keep_right",
};

export function instructionKind(type: unknown): InstructionKind {
  return typeof type === "number" && Object.prototype.hasOwnProperty.call(INSTRUCTION_KINDS, type)
    ? INSTRUCTION_KINDS[type]
    : "other";
}

function convertInstructions(properties: Record<string, unknown>): RouteInstruction[] {
  const segments = Array.isArray(properties.segments) ? properties.segments : [];
  const instructions: RouteInstruction[] = [];

  for (const segment of segments) {
    if (!isRecord(segment) || !Array.isArray(segment.steps)) continue;
    for (const step of segment.steps) {
      if (instructions.length >= MAX_STEPS_PER_ROUTE) return instructions;
      if (!isRecord(step)) continue;
      const text = cleanText(step.instruction);
      // Uma instrução sem texto não serve ao condutor: é ignorada, em vez de mostrar um passo vazio.
      if (!text) continue;
      const street = cleanText(step.name);
      instructions.push({
        text,
        kind: instructionKind(step.type),
        // "-" é o que o ORS escreve quando a rua não tem nome.
        street: street && street !== "-" ? street : null,
        distanceM: finiteNonNegative(step.distance) ? round(step.distance, 1) : 0,
        durationS: finiteNonNegative(step.duration) ? round(step.duration, 1) : 0,
      });
    }
  }
  return instructions;
}

export function convertTolls(properties: Record<string, unknown>): TollInfo {
  const unknown: TollInfo = { available: false, hasTolls: null, tollDistanceM: null };
  const extras = properties.extras;
  if (!isRecord(extras) || !isRecord(extras.tollways) || !Array.isArray(extras.tollways.summary)) return unknown;

  let tollDistance = 0;
  for (const entry of extras.tollways.summary) {
    if (!isRecord(entry) || !finiteNonNegative(entry.distance)) return unknown;
    if (entry.value === 1) tollDistance += entry.distance;
    else if (entry.value !== 0) return unknown;
  }
  return { available: true, hasTolls: tollDistance > 0, tollDistanceM: round(tollDistance, 1) };
}

function convertBbox(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [minLon, minLat, maxLon, maxLat] = value;
  if (!isValidLongitude(minLon) || !isValidLongitude(maxLon) || !isValidLatitude(minLat) || !isValidLatitude(maxLat)) return null;
  return [minLon, minLat, maxLon, maxLat];
}

// Converte o GeoJSON de /v2/directions/{perfil}/geojson. Lança InvalidProviderResponse se a forma não servir.
export function convertOrsRoutes(data: unknown): RouteOption[] {
  if (!isRecord(data) || !Array.isArray(data.features)) throw new InvalidProviderResponse("sem features");

  const routes: RouteOption[] = [];
  for (const feature of data.features.slice(0, MAX_ROUTES)) {
    if (!isRecord(feature) || !isRecord(feature.geometry) || !isRecord(feature.properties)) {
      throw new InvalidProviderResponse("feature sem geometria ou propriedades");
    }
    const { geometry, properties } = feature;
    if (geometry.type !== "LineString" || !Array.isArray(geometry.coordinates)) {
      throw new InvalidProviderResponse("geometria não é LineString");
    }

    const coordinates: Array<[number, number]> = [];
    for (const point of geometry.coordinates) {
      const pair = lonLat(point);
      if (!pair) throw new InvalidProviderResponse("coordenada inválida");
      // Precisão de cerca de 1 m: chega para desenhar e deixa a resposta mais leve.
      coordinates.push([round(pair[0], 6), round(pair[1], 6)]);
    }
    if (coordinates.length < 2) throw new InvalidProviderResponse("percurso com menos de 2 pontos");

    const summary = isRecord(properties.summary) ? properties.summary : {};
    // O ORS omite distance/duration quando valem 0; qualquer outro valor tem de ser um número válido.
    const distance = summary.distance ?? 0;
    const duration = summary.duration ?? 0;
    if (!finiteNonNegative(distance) || !finiteNonNegative(duration)) {
      throw new InvalidProviderResponse("resumo inválido");
    }

    const route: RouteOption = {
      id: `route-${routes.length + 1}`,
      distanceM: round(distance, 1),
      durationS: round(duration, 1),
      geometry: { type: "LineString", coordinates },
      bbox: convertBbox(feature.bbox),
      instructions: convertInstructions(properties),
      tolls: convertTolls(properties),
    };
    // O ORS devolve por vezes alternativas praticamente iguais (ex.: Lisboa → Cascais, 36,76 km com 39,1 e
    // 39,5 min). Mostrar as duas não ajuda a escolher: fica a primeira, que o ORS considera melhor.
    if (!routes.some((kept) => isNearDuplicate(kept, route))) routes.push(route);
  }

  return routes;
}

// Mesma distância (±0,5 %), mesma duração (±3 %) e a mesma situação de portagens.
export function isNearDuplicate(a: RouteOption, b: RouteOption): boolean {
  const close = (x: number, y: number, tolerance: number) => Math.abs(x - y) <= Math.max(x, y) * tolerance;
  return (
    close(a.distanceM, b.distanceM, 0.005) &&
    close(a.durationS, b.durationS, 0.03) &&
    a.tolls.hasTolls === b.tolls.hasTolls
  );
}

const PLACE_KINDS = new Set([
  "venue", "address", "street", "neighbourhood", "borough", "localadmin", "locality", "county",
  "macrocounty", "region", "macroregion", "country", "postalcode",
]);

// Converte a resposta de /geocode/search (Pelias). Resultados com coordenadas inválidas são ignorados.
export function convertOrsPlaces(data: unknown): PlaceResult[] {
  if (!isRecord(data) || !Array.isArray(data.features)) throw new InvalidProviderResponse("sem features");

  const places: PlaceResult[] = [];
  for (const feature of data.features) {
    if (places.length >= MAX_PLACES) break;
    if (!isRecord(feature) || !isRecord(feature.geometry) || !isRecord(feature.properties)) continue;
    if (feature.geometry.type !== "Point") continue;
    const pair = lonLat(feature.geometry.coordinates);
    if (!pair) continue;

    const properties = feature.properties;
    const address = cleanText(properties.label);
    const name = cleanText(properties.name) ?? address;
    if (!name || !address) continue;
    const layer = typeof properties.layer === "string" && PLACE_KINDS.has(properties.layer) ? properties.layer : "place";
    // Troços diferentes da mesma rua chegam com a mesma morada: só o primeiro (o mais relevante) fica.
    if (places.some((place) => place.address.toLowerCase() === address.toLowerCase())) continue;

    places.push({
      id: `place-${places.length + 1}`,
      name,
      address,
      latitude: round(pair[1], 6),
      longitude: round(pair[0], 6),
      kind: layer,
    });
  }
  return places;
}

// ── Cliente ORS ─────────────────────────────────────────────────────────────

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface OrsOptions {
  fetch?: FetchLike;
  /** Lido em cada pedido (por omissão, do ambiente): a chave nunca fica guardada noutro sítio. */
  apiKey?: () => string | undefined;
  timeoutMs?: () => number;
  language?: () => string;
  geocodeCountry?: () => string;
}

function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export class OpenRouteServiceProvider implements RouteProvider {
  readonly name = "openrouteservice";
  private readonly fetchImpl: FetchLike;
  private readonly apiKey: () => string | undefined;
  private readonly timeoutMs: () => number;
  private readonly language: () => string;
  private readonly geocodeCountry: () => string;

  constructor(options: OrsOptions = {}) {
    // globalThis.fetch é lido em cada chamada: os testes podem substituí-lo depois de criar o fornecedor.
    this.fetchImpl = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.apiKey = options.apiKey ?? (() => process.env.ORS_API_KEY?.trim() || undefined);
    this.timeoutMs = options.timeoutMs ?? (() => envNumber("ROUTEGUARD_TIMEOUT_MS", DEFAULT_TIMEOUT_MS));
    this.language = options.language ?? (() => process.env.ROUTEGUARD_LANGUAGE?.trim() || "pt");
    this.geocodeCountry = options.geocodeCountry ?? (() => process.env.ROUTEGUARD_GEOCODE_COUNTRY?.trim() || "PT");
  }

  private requireKey(): string {
    const key = this.apiKey();
    if (!key) throw new RouteGuardError("ROUTEGUARD_NOT_CONFIGURED");
    return key;
  }

  // Faz o pedido e devolve o JSON. A chave vai no cabeçalho, nunca no endereço (os endereços acabam em registos).
  private async request(url: string, init: RequestInit, label: string): Promise<{ status: number; data: unknown }> {
    const key = this.requireKey();
    const headers = new Headers(init.headers);
    headers.set("Authorization", key);
    headers.set("Accept", "application/json, application/geo+json");

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.timeoutMs()),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "desconhecido";
      console.error(`[SentriX RouteGuard] ${label}: falha ao contactar o fornecedor (${name}).`);
      throw new RouteGuardError(name === "TimeoutError" || name === "AbortError" ? "ROUTEGUARD_TIMEOUT" : "ROUTEGUARD_UNAVAILABLE");
    }

    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
      console.error(`[SentriX RouteGuard] ${label}: resposta demasiado grande.`);
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      const name = error instanceof Error ? error.name : "desconhecido";
      console.error(`[SentriX RouteGuard] ${label}: a resposta não chegou completa (${name}).`);
      throw new RouteGuardError(name === "TimeoutError" || name === "AbortError" ? "ROUTEGUARD_TIMEOUT" : "ROUTEGUARD_UNAVAILABLE");
    }
    if (text.length > MAX_RESPONSE_BYTES) {
      console.error(`[SentriX RouteGuard] ${label}: resposta demasiado grande.`);
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }

    let data: unknown = null;
    try {
      data = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: response.status, data };
  }

  // Estados do ORS que não dependem do pedido: quota, chave recusada ou falha do serviço.
  private failOnServiceStatus(status: number, label: string): void {
    if (status === 429 || status === 403) {
      // 429: limite por minuto; 403: quota diária esgotada (ou chave sem acesso a este serviço).
      console.error(`[SentriX RouteGuard] ${label}: o fornecedor recusou por quota (${status}).`);
      throw new RouteGuardError("ROUTEGUARD_QUOTA");
    }
    if (status === 401) {
      console.error(`[SentriX RouteGuard] ${label}: o fornecedor recusou a chave (401).`);
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }
    if (status >= 500 || status < 200) {
      console.error(`[SentriX RouteGuard] ${label}: o fornecedor respondeu ${status}.`);
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }
  }

  async geocode(text: string, near: Coordinates | null = null): Promise<PlaceResult[]> {
    const params = new URLSearchParams({ text, size: String(PLACES_REQUESTED) });
    // Sem ponto de referência o fornecedor ordena por importância e Lisboa fica sempre à frente.
    if (near) {
      params.set("focus.point.lat", String(near.latitude));
      params.set("focus.point.lon", String(near.longitude));
    }
    const country = this.geocodeCountry();
    if (/^[A-Za-z]{2,3}(,[A-Za-z]{2,3})*$/.test(country)) params.set("boundary.country", country);
    // Nomes na língua da app quando o OpenStreetMap os tem ("Lisboa" e não "Lisbon").
    const language = this.language();
    if (/^[a-z]{2}$/.test(language)) params.set("lang", language);

    const { status, data } = await this.request(`${GEOCODE_URL}?${params}`, { method: "GET" }, "geocodificação");
    this.failOnServiceStatus(status, "geocodificação");
    if (status >= 400) {
      console.error(`[SentriX RouteGuard] geocodificação: o fornecedor respondeu ${status}.`);
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }

    try {
      return convertOrsPlaces(data);
    } catch {
      console.error("[SentriX RouteGuard] geocodificação: resposta inválida do fornecedor.");
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }
  }

  private directionsBody(query: RouteQuery, alternatives: boolean): string {
    const body: Record<string, unknown> = {
      coordinates: [
        [query.origin.longitude, query.origin.latitude],
        [query.destination.longitude, query.destination.latitude],
      ],
      instructions: true,
      language: this.language(),
      units: "m",
      extra_info: ["tollways"],
    };
    if (alternatives) body.alternative_routes = { target_count: MAX_ROUTES, share_factor: 0.6, weight_factor: 1.4 };
    if (query.avoidTolls) body.options = { avoid_features: ["tollways"] };
    return JSON.stringify(body);
  }

  async routes(query: RouteQuery): Promise<RouteOption[]> {
    const send = (alternatives: boolean) =>
      this.request(
        `${DIRECTIONS_URL}/${PROFILE}/geojson`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: this.directionsBody(query, alternatives) },
        "percursos",
      );

    let { status, data } = await send(query.alternatives);
    this.failOnServiceStatus(status, "percursos");

    // Só 400 e 404 dizem respeito aos pontos pedidos; outro erro (ex.: 410 de um endereço desativado) é uma falha
    // do serviço, e não "sem percurso".
    const failOnOtherClientError = () => {
      if (status >= 400 && status !== 400 && status !== 404) {
        console.error(`[SentriX RouteGuard] percursos: o fornecedor respondeu ${status}.`);
        throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
      }
    };
    failOnOtherClientError();

    // O ORS recusa alternativas acima de 100 km de percurso: tenta-se uma única vez só com o percurso principal.
    if (status >= 400 && query.alternatives) {
      ({ status, data } = await send(false));
      this.failOnServiceStatus(status, "percursos");
      failOnOtherClientError();
    }
    if (status >= 400) {
      // 400/404: pontos sem estrada próxima ou sem ligação entre eles.
      console.error(`[SentriX RouteGuard] percursos: sem percurso (${status}).`);
      throw new RouteGuardError("ROUTEGUARD_NO_ROUTE");
    }

    let routes: RouteOption[];
    try {
      routes = convertOrsRoutes(data);
    } catch {
      console.error("[SentriX RouteGuard] percursos: resposta inválida do fornecedor.");
      throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE");
    }
    if (routes.length === 0) throw new RouteGuardError("ROUTEGUARD_NO_ROUTE");
    return routes;
  }
}
