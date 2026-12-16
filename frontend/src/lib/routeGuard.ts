// RouteGuard — tipos do contrato do backend (/api/routeguard) e cálculos puros (sem React nem rede).

export type LonLat = [number, number];

export interface PlaceResult {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  kind: string;
}

export interface RouteInstruction {
  text: string;
  kind: string;
  street: string | null;
  distanceM: number;
  durationS: number;
}

export interface RouteTolls {
  available: boolean;
  hasTolls: boolean | null;
  tollDistanceM: number | null;
}

export interface RouteOption {
  id: string;
  distanceM: number;
  durationS: number;
  geometry: { type: "LineString"; coordinates: LonLat[] };
  bbox: [number, number, number, number] | null;
  instructions: RouteInstruction[];
  tolls: RouteTolls;
}

export interface RouteLimitation {
  code: string;
  message: string;
}

export interface RoutesResponse {
  routes: RouteOption[];
  avoidTolls: boolean;
  limitations: RouteLimitation[];
  cached: boolean;
  attribution: string;
}

export interface GeocodeResponse {
  results: PlaceResult[];
  cached: boolean;
  attribution: string;
}

/** Um ponto escolhido para a origem ou o destino. */
export interface RoutePoint {
  label: string;
  detail: string | null;
  latitude: number;
  longitude: number;
  /** A origem é a posição do veículo (não uma morada pesquisada). */
  fromVehicle?: boolean;
}

/** O que o mapa precisa para desenhar o percurso. */
export interface MapRoute {
  /** Muda quando há um novo cálculo: o mapa enquadra o percurso de novo. */
  key: string;
  selected: LonLat[];
  alternatives: LonLat[][];
  origin: LonLat;
  destination: LonLat;
}

const NUMBER = new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 1 });

export function formatRouteDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  return `${NUMBER.format(meters >= 100_000 ? Math.round(meters / 1000) : Math.round(meters / 100) / 10)} km`;
}

export function formatRouteDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, "0")} min`;
}

export function describeTolls(tolls: RouteTolls): string {
  if (!tolls.available || tolls.hasTolls === null) return "Portagens: sem informação";
  if (!tolls.hasTolls) return "Sem portagens";
  return tolls.tollDistanceM ? `Com portagens (${formatRouteDistance(tolls.tollDistanceM)})` : "Com portagens";
}

/** O percurso mais rápido (em empate, o primeiro, que o fornecedor considera melhor). */
export function fastestRouteId(routes: RouteOption[]): string | null {
  let best: RouteOption | null = null;
  for (const route of routes) {
    if (!best || route.durationS < best.durationS) best = route;
  }
  return best?.id ?? null;
}

/** Diferença para o mais rápido, para a comparação ("+4 min"). */
export function compareToFastest(route: RouteOption, routes: RouteOption[]): string | null {
  const fastest = routes.find((item) => item.id === fastestRouteId(routes));
  if (!fastest || fastest.id === route.id) return null;
  const minutes = Math.round((route.durationS - fastest.durationS) / 60);
  return minutes > 0 ? `+${minutes} min` : null;
}

export function buildMapRoute(key: string, routes: RouteOption[], selectedId: string | null): MapRoute | null {
  const selected = routes.find((route) => route.id === selectedId) ?? routes[0];
  if (!selected || selected.geometry.coordinates.length < 2) return null;
  const line = selected.geometry.coordinates;
  return {
    key,
    selected: line,
    alternatives: routes.filter((route) => route !== selected).map((route) => route.geometry.coordinates),
    origin: line[0],
    destination: line[line.length - 1],
  };
}

/** Limites [oeste, sul, este, norte] de todas as linhas. */
export function routeBounds(lines: LonLat[][]): [number, number, number, number] | null {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const line of lines) {
    for (const [lon, lat] of line) {
      west = Math.min(west, lon); east = Math.max(east, lon);
      south = Math.min(south, lat); north = Math.max(north, lat);
    }
  }
  return Number.isFinite(west) ? [west, south, east, north] : null;
}

// Projeção local em metros (equiretangular): exata o suficiente para distâncias de poucos quilómetros.
function toMeters([lon, lat]: LonLat, refLat: number): [number, number] {
  const k = 111_320;
  return [lon * k * Math.cos((refLat * Math.PI) / 180), lat * k];
}

/** Distância (m) de um ponto ao segmento mais próximo da linha. */
export function distanceToRouteMeters(point: LonLat, line: LonLat[]): number | null {
  if (line.length === 0) return null;
  const refLat = point[1];
  const [px, py] = toMeters(point, refLat);
  if (line.length === 1) {
    const [x, y] = toMeters(line[0], refLat);
    return Math.hypot(px - x, py - y);
  }
  let best = Infinity;
  for (let index = 1; index < line.length; index++) {
    const [ax, ay] = toMeters(line[index - 1], refLat);
    const [bx, by] = toMeters(line[index], refLat);
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}

// Margem para o erro normal do GNSS e para a largura da estrada.
export const ON_ROUTE_MARGIN_M = 60;

/** Texto sobre a posição do veículo em relação ao percurso escolhido. */
export function describeVehicleOnRoute(distanceM: number | null, accuracyM: number | null = null): string | null {
  if (distanceM === null) return null;
  const margin = ON_ROUTE_MARGIN_M + Math.max(0, accuracyM ?? 0);
  if (distanceM <= margin) return "Veículo no percurso";
  return `Veículo a ${formatRouteDistance(distanceM)} do percurso`;
}
