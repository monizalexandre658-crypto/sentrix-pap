import type { StyleSpecification } from "maplibre-gl";

// Mapa de reserva, guardado no próprio site. Para mudar de zona, alterar estes limites
// e os de scripts/build-offline-map.mjs, e correr: npm run build:offline-map
const OFFLINE_TILES = "/maps/porto/{z}/{x}/{y}.mvt";
const OFFLINE_MAX_ZOOM = 15;
const OFFLINE_BOUNDS = { west: -8.72, south: 41.1, east: -8.54, north: 41.21 };

export const OFFLINE_SOURCE = "sentrix-offline";

// Sem posição, o mapa guardado mostra a zona que realmente cobre.
export const OFFLINE_MAP_VIEW = {
  center: [(OFFLINE_BOUNDS.west + OFFLINE_BOUNDS.east) / 2, (OFFLINE_BOUNDS.south + OFFLINE_BOUNDS.north) / 2] as [number, number],
  zoom: 11,
};

export function isInsideOfflineMap(latitude: number, longitude: number): boolean {
  return (
    latitude >= OFFLINE_BOUNDS.south &&
    latitude <= OFFLINE_BOUNDS.north &&
    longitude >= OFFLINE_BOUNDS.west &&
    longitude <= OFFLINE_BOUNDS.east
  );
}

// Sem nomes de ruas: precisariam de ficheiros de letras próprios, e este mapa é só uma reserva.
export function buildOfflineStyle(origin: string): StyleSpecification {
  return {
    version: 8,
    sources: {
      [OFFLINE_SOURCE]: {
        type: "vector",
        tiles: [`${origin}${OFFLINE_TILES}`],
        maxzoom: OFFLINE_MAX_ZOOM,
        // Evita pedir blocos que não foram guardados.
        bounds: [OFFLINE_BOUNDS.west, OFFLINE_BOUNDS.south, OFFLINE_BOUNDS.east, OFFLINE_BOUNDS.north],
        attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>',
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#0b0f17" } },
      { id: "earth", type: "fill", source: OFFLINE_SOURCE, "source-layer": "earth", paint: { "fill-color": "#11151d" } },
      {
        id: "parks",
        type: "fill",
        source: OFFLINE_SOURCE,
        "source-layer": "landuse",
        filter: ["in", ["get", "kind"], ["literal", ["park", "forest", "wood", "garden", "grass", "cemetery"]]],
        paint: { "fill-color": "#14211c" },
      },
      { id: "water", type: "fill", source: OFFLINE_SOURCE, "source-layer": "water", paint: { "fill-color": "#0d2138" } },
      {
        id: "roads-minor",
        type: "line",
        source: OFFLINE_SOURCE,
        "source-layer": "roads",
        filter: ["in", ["get", "kind"], ["literal", ["minor_road", "other", "path"]]],
        paint: { "line-color": "#2a303c", "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.5, 16, 3] },
      },
      {
        id: "roads-major",
        type: "line",
        source: OFFLINE_SOURCE,
        "source-layer": "roads",
        filter: ["in", ["get", "kind"], ["literal", ["major_road", "medium_road", "highway"]]],
        paint: { "line-color": "#3c4556", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.8, 16, 6] },
      },
      {
        id: "buildings-flat",
        type: "fill",
        source: OFFLINE_SOURCE,
        "source-layer": "buildings",
        minzoom: 14,
        paint: { "fill-color": "#1a2130" },
      },
    ],
  };
}
