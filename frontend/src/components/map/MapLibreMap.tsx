import { useEffect, useRef, useState } from "react";
import {
  Map as MapLibreInstance,
  Marker,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type GeoJSONSource,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { formatDateTime } from "../../lib/eventLabels";
import { getTheme } from "../../lib/theme";
import { DEFAULT_MAP_VIEW, VEHICLE_ZOOM } from "../../lib/mapView";
import type { LocationStateKind } from "../../lib/locationStatus";
import { buildOfflineStyle, OFFLINE_MAP_VIEW, OFFLINE_SOURCE } from "../../lib/offlineMap";
import { routeBounds, type MapRoute } from "../../lib/routeGuard";
import type { VehicleLocation } from "../../types/vehicle";
import { applyCarPin, type CarEventGlyph } from "../../lib/carEvent";
import { placePinElement } from "../../lib/placePin";
import type { MapPlace } from "../../lib/mapOverlay";

// Um percurso novo desenha-se do início para o fim, como se fosse traçado à mão: mostra a ordem do caminho.
const ROUTE_DRAW_MS = 1100;

function partialRoute(route: MapRoute, progress: number): MapRoute {
  if (progress >= 1) return route;
  const count = Math.max(2, Math.ceil(route.selected.length * progress));
  const selected = route.selected.slice(0, count);
  // A ponta do traço leva o ponto de chegada; as alternativas só aparecem no fim.
  return { ...route, selected, alternatives: [], destination: selected[selected.length - 1] };
}
import { COMPACT_QUERY } from "../../hooks/useMediaQuery";
import MapStatusOverlay, { type MapPhase } from "./MapStatusOverlay";

// O Vite empacota a biblioteca e o caminho automático do worker deixaria de existir.
setWorkerUrl(workerUrl);

// Estilo público do OpenFreeMap: sem chave, com atribuição incluída pelo próprio estilo.
const STYLE_URL = import.meta.env.VITE_MAP_STYLE_URL ?? "https://tiles.openfreemap.org/styles/dark";
// Tema claro: o Positron, do mesmo fornecedor. É o par claro do estilo escuro: poucas cores, ruas em cinzento,
// para o carro e os percursos continuarem a ser o que mais se vê.
const STYLE_URL_LIGHT = import.meta.env.VITE_MAP_STYLE_URL_LIGHT ?? "https://tiles.openfreemap.org/styles/positron";
const LIGHT = () => getTheme() === "light";
const LOAD_TIMEOUT_MS = 12_000;
const TILES_TIMEOUT_MS = 20_000;
const BUILDINGS_LAYER = "sentrix-buildings-3d";
const ACCURACY_SOURCE = "sentrix-accuracy";
const ROUTE_SOURCE = "sentrix-route";
const VIEW_3D_PITCH = 58;
const MAX_PITCH_3D = 60;

export type MapDimension = "2d" | "3d";
export type MapFailure = "network" | "webgl";

// As duas fontes organizam os edifícios de forma diferente.
const BUILDINGS = {
  online: { source: "openmaptiles", layer: "building", height: "render_height", base: "render_min_height" },
  offline: { source: OFFLINE_SOURCE, layer: "buildings", height: "height", base: "min_height" },
};

const MAP_LOCALE = {
  "Map.Title": "Mapa",
  "NavigationControl.ZoomIn": "Aproximar",
  "NavigationControl.ZoomOut": "Afastar",
  "NavigationControl.ResetBearing": "Repor a orientação para norte",
  "AttributionControl.ToggleAttribution": "Mostrar ou ocultar a atribuição",
  "Popup.Close": "Fechar",
};

const MARKER_COLORS: Partial<Record<LocationStateKind, string>> = {
  recent: "#1e6bff",
  stale: "#f59e0b",
};

const EMPTY_ACCURACY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function accuracyData(location: VehicleLocation | null): GeoJSON.Feature<GeoJSON.Polygon> | GeoJSON.FeatureCollection {
  if (!location?.accuracy) return EMPTY_ACCURACY;

  const radiusMeters = location.accuracy;
  const points = 48;
  const latRadius = radiusMeters / 111_320;
  const lonRadius = radiusMeters / (111_320 * Math.cos((location.latitude * Math.PI) / 180));
  const ring: Array<[number, number]> = [];

  for (let i = 0; i <= points; i++) {
    const angle = (i / points) * Math.PI * 2;
    ring.push([location.longitude + lonRadius * Math.cos(angle), location.latitude + latRadius * Math.sin(angle)]);
  }

  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } };
}

// RouteGuard: alternativas, percurso escolhido e os dois extremos numa só fonte.
function routeData(route: MapRoute | null): GeoJSON.FeatureCollection {
  if (!route) return EMPTY_ACCURACY;
  const line = (coordinates: Array<[number, number]>, role: string): GeoJSON.Feature => ({
    type: "Feature",
    properties: { role },
    geometry: { type: "LineString", coordinates },
  });
  const point = (coordinates: [number, number], role: string): GeoJSON.Feature => ({
    type: "Feature",
    properties: { role },
    geometry: { type: "Point", coordinates },
  });
  return {
    type: "FeatureCollection",
    features: [
      ...route.alternatives.map((coordinates) => line(coordinates, "alt")),
      line(route.selected, "selected"),
      point(route.origin, "origin"),
      point(route.destination, "destination"),
    ],
  };
}

function addRouteLayers(map: MapLibreInstance, route: MapRoute | null) {
  map.addSource(ROUTE_SOURCE, { type: "geojson", data: routeData(route) });
  const lineLayout = { "line-join": "round", "line-cap": "round" } as const;
  map.addLayer({
    id: `${ROUTE_SOURCE}-alt`,
    type: "line",
    source: ROUTE_SOURCE,
    filter: ["==", ["get", "role"], "alt"],
    layout: lineLayout,
    paint: { "line-color": "#8fa3bf", "line-width": 4, "line-opacity": 0.55 },
  });
  map.addLayer({
    id: `${ROUTE_SOURCE}-casing`,
    type: "line",
    source: ROUTE_SOURCE,
    filter: ["==", ["get", "role"], "selected"],
    layout: lineLayout,
    paint: { "line-color": LIGHT() ? "#ffffff" : "#06101f", "line-width": 9, "line-opacity": 0.85 },
  });
  map.addLayer({
    id: `${ROUTE_SOURCE}-line`,
    type: "line",
    source: ROUTE_SOURCE,
    filter: ["==", ["get", "role"], "selected"],
    layout: lineLayout,
    paint: { "line-color": LIGHT() ? "#1e6bff" : "#38bdf8", "line-width": 5 },
  });
  map.addLayer({
    id: `${ROUTE_SOURCE}-points`,
    type: "circle",
    source: ROUTE_SOURCE,
    filter: ["==", ["geometry-type"], "Point"],
    paint: {
      "circle-radius": 7,
      "circle-color": ["match", ["get", "role"], "origin", "#ffffff", LIGHT() ? "#1e6bff" : "#38bdf8"],
      "circle-stroke-color": LIGHT() ? "#1e6bff" : "#06101f",
      "circle-stroke-width": 3,
    },
  });
}

// O marcador é um "pino": o anel do estado, o carro (com máscara própria) e o ícone do último evento.
function createMarkerElement(): HTMLDivElement {
  const element = document.createElement("div");
  element.className = "cc-car-pin";
  element.setAttribute("role", "img");
  return element;
}

function popupContent(location: VehicleLocation, state: LocationStateKind): HTMLElement {
  const root = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = state === "recent" ? "Posição recente" : "Última posição conhecida";
  const measured = document.createElement("div");
  measured.textContent = `Medida em: ${formatDateTime(location.measuredAt)}`;
  const received = document.createElement("div");
  received.textContent = `Recebida em: ${formatDateTime(location.receivedAt)}`;
  root.append(title, measured, received);
  return root;
}

interface MapLibreMapProps {
  location: VehicleLocation | null;
  state: LocationStateKind;
  dimension: MapDimension;
  recenterSignal: number;
  offline: boolean;
  /** Percurso do RouteGuard a desenhar (ou null). */
  route?: MapRoute | null;
  /** O que aconteceu ao carro há pouco (ícone junto ao carro; o anel pulsa uma vez). */
  carEvent?: CarEventGlyph | null;
  /** Esquadra ou hospital de um relatório, com a distância ao carro. */
  place?: MapPlace | null;
  onDetached: (detached: boolean) => void;
  onFailure: (failure: MapFailure) => void;
  onRetry: () => void;
}

export default function MapLibreMap({
  location,
  state,
  dimension,
  recenterSignal,
  offline,
  route = null,
  carEvent = null,
  place = null,
  onDetached,
  onFailure,
  onRetry,
}: MapLibreMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreInstance | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const loadedRef = useRef(false);
  const followRef = useRef(true);
  const latest = useRef({ location, state, dimension, route });
  // Último percurso enquadrado: escolher outra alternativa muda o destaque sem mexer na vista.
  const fittedRouteRef = useRef<string | null>(null);
  const drawFrameRef = useRef(0);
  const placeMarkerRef = useRef<Marker | null>(null);
  const onFailureRef = useRef(onFailure);
  const onDetachedRef = useRef(onDetached);
  const [phase, setPhase] = useState<MapPhase>("loading");
  const [routeSignal, setRouteSignal] = useState(0);

  // Mantém os valores atuais acessíveis aos eventos do mapa, sem o recriar.
  useEffect(() => {
    latest.current = { location, state, dimension, route };
    onFailureRef.current = onFailure;
    onDetachedRef.current = onDetached;
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initial = latest.current.location;
    const fallbackView = offline ? OFFLINE_MAP_VIEW : DEFAULT_MAP_VIEW;

    const compactAttribution = window.matchMedia(`(max-width: 700px), ${COMPACT_QUERY}`).matches;
    let map: MapLibreInstance;
    try {
      map = new MapLibreInstance({
        container,
        style: offline ? buildOfflineStyle(window.location.origin) : LIGHT() ? STYLE_URL_LIGHT : STYLE_URL,
        center: initial ? [initial.longitude, initial.latitude] : fallbackView.center,
        zoom: initial ? VEHICLE_ZOOM : fallbackView.zoom,
        // Em 2D o mapa não inclina: o estado visual fica sempre igual ao modo escolhido.
        maxPitch: latest.current.dimension === "3d" ? MAX_PITCH_3D : 0,
        locale: MAP_LOCALE,
        attributionControl: { compact: compactAttribution },
        fadeDuration: prefersReducedMotion() ? 0 : 200,
      });
    } catch {
      onFailureRef.current("webgl");
      return;
    }

    mapRef.current = map;
    // Sem + e −: o zoom faz-se com os dedos (ou a roda do rato). Fica só a bússola para repor o norte.
    map.addControl(new NavigationControl({ showZoom: false, visualizePitch: true }), "bottom-right");
    // Telemóvel: a atribuição começa fechada (fica o botão "i", que a abre), para não atravessar o mapa.
    if (compactAttribution) {
      map.once("load", () => {
        map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      });
    }

    const buildings = offline ? BUILDINGS.offline : BUILDINGS.online;
    let loadTimer = 0;
    let tilesTimer = 0;
    let tileLoaded = false;
    let tileFailed = false;

    // Num separador escondido o mapa não desenha: esperar não é o mesmo que falhar.
    function armLoadTimer() {
      loadTimer = window.setTimeout(() => {
        if (loadedRef.current) return;
        if (document.hidden) armLoadTimer();
        else onFailureRef.current("network");
      }, LOAD_TIMEOUT_MS);
    }
    armLoadTimer();

    function settleTiles() {
      window.clearTimeout(tilesTimer);
      setPhase(tileFailed && !tileLoaded ? "failed" : "ready");
    }

    function armTilesTimer() {
      tilesTimer = window.setTimeout(() => {
        if (document.hidden) armTilesTimer();
        else settleTiles();
      }, TILES_TIMEOUT_MS);
    }

    map.on("load", () => {
      loadedRef.current = true;
      window.clearTimeout(loadTimer);
      armTilesTimer();

      map.addSource(ACCURACY_SOURCE, { type: "geojson", data: accuracyData(latest.current.location) });
      map.addLayer({
        id: `${ACCURACY_SOURCE}-fill`,
        type: "fill",
        source: ACCURACY_SOURCE,
        paint: { "fill-color": "#1e6bff", "fill-opacity": 0.14 },
      });

      map.addLayer({
        id: BUILDINGS_LAYER,
        type: "fill-extrusion",
        source: buildings.source,
        "source-layer": buildings.layer,
        minzoom: 14,
        layout: { visibility: latest.current.dimension === "3d" ? "visible" : "none" },
        paint: {
          "fill-extrusion-color": LIGHT() ? "#dfe3ea" : "#1b2a44",
          "fill-extrusion-height": ["coalesce", ["get", buildings.height], 6],
          "fill-extrusion-base": ["coalesce", ["get", buildings.base], 0],
          "fill-extrusion-opacity": 0.9,
        },
      });

      addRouteLayers(map, latest.current.route);

      if (latest.current.dimension === "3d") {
        map.setMaxPitch(MAX_PITCH_3D);
        map.jumpTo({ pitch: VIEW_3D_PITCH });
      } else {
        map.setMaxPitch(0);
      }
      // Um percurso escolhido antes de o mapa carregar (ex.: mapa recriado) é enquadrado agora.
      setRouteSignal((value) => value + 1);
    });

    map.on("data", (event) => {
      if (event.dataType === "source" && "tile" in event && event.tile) tileLoaded = true;
    });

    map.on("idle", settleTiles);

    // Antes de carregar, um erro significa que o estilo não está disponível; depois, só conta se nada aparecer.
    map.on("error", () => {
      if (loadedRef.current) {
        tileFailed = true;
        return;
      }
      window.clearTimeout(loadTimer);
      onFailureRef.current("network");
    });

    map.on("dragstart", () => {
      followRef.current = false;
      onDetachedRef.current(true);
    });

    const canvas = map.getCanvas();
    function handleContextLost() {
      onFailureRef.current("webgl");
    }
    canvas.addEventListener("webglcontextlost", handleContextLost);

    const resizeObserver = new ResizeObserver(() => map.resize());
    resizeObserver.observe(container);

    return () => {
      window.clearTimeout(loadTimer);
      window.clearTimeout(tilesTimer);
      resizeObserver.disconnect();
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      markerRef.current?.remove();
      markerRef.current = null;
      map.remove();
      mapRef.current = null;
      loadedRef.current = false;
    };
    // O modo é fixo: o painel recria o mapa com outra chave quando muda de fonte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (loadedRef.current) {
      (map.getSource(ACCURACY_SOURCE) as GeoJSONSource | undefined)?.setData(accuracyData(location));
    }

    if (!location) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }

    const lngLat: [number, number] = [location.longitude, location.latitude];
    let marker = markerRef.current;

    if (!marker) {
      marker = new Marker({ element: createMarkerElement() })
        .setLngLat(lngLat)
        .setPopup(new Popup({ offset: 14 }))
        .addTo(map);
      markerRef.current = marker;

      // A primeira posição leva o mapa até ao veículo, mesmo que antes tenha sido explorado.
      followRef.current = true;
      onDetachedRef.current(false);
      map.jumpTo({ center: lngLat, zoom: Math.max(map.getZoom(), VEHICLE_ZOOM) });
    }

    marker.setLngLat(lngLat);
    const element = marker.getElement();
    element.style.setProperty("--cc-marker-color", MARKER_COLORS[state] ?? "#6b7482");
    element.dataset.state = state;
    applyCarPin(element, state, carEvent);
    marker.getPopup()?.setDOMContent(popupContent(location, state));

    if (followRef.current) {
      map.easeTo({ center: lngLat, duration: prefersReducedMotion() ? 0 : 400 });
    }
  }, [location, state, carEvent]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;

    const is3d = dimension === "3d";
    if (map.getLayer(BUILDINGS_LAYER)) {
      map.setLayoutProperty(BUILDINGS_LAYER, "visibility", is3d ? "visible" : "none");
    }

    if (is3d) map.setMaxPitch(MAX_PITCH_3D);

    map.easeTo({
      pitch: is3d ? VIEW_3D_PITCH : 0,
      bearing: is3d ? map.getBearing() : 0,
      duration: prefersReducedMotion() ? 0 : 600,
    });

    if (is3d) return;

    // Só depois de endireitar: baixar o limite antes cortaria a animação.
    function lockPitch() {
      if (latest.current.dimension === "2d") map?.setMaxPitch(0);
    }
    map.once("moveend", lockPitch);
    return () => {
      map.off("moveend", lockPitch);
    };
  }, [dimension]);

  // RouteGuard: atualiza a linha e, num percurso novo, enquadra-o (o mapa deixa de seguir o veículo).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const source = map.getSource(ROUTE_SOURCE) as GeoJSONSource | undefined;
    cancelAnimationFrame(drawFrameRef.current);
    if (route && fittedRouteRef.current !== route.key && route.selected.length > 2 && !prefersReducedMotion()) {
      const started = performance.now();
      const draw = (now: number) => {
        const t = Math.min(1, (now - started) / ROUTE_DRAW_MS);
        source?.setData(routeData(partialRoute(route, 1 - Math.pow(1 - t, 3))));
        if (t < 1) drawFrameRef.current = requestAnimationFrame(draw);
      };
      drawFrameRef.current = requestAnimationFrame(draw);
    } else {
      source?.setData(routeData(route));
    }

    if (!route) {
      fittedRouteRef.current = null;
      return;
    }
    if (fittedRouteRef.current === route.key) return;
    fittedRouteRef.current = route.key;

    const bounds = routeBounds([route.selected, ...route.alternatives]);
    if (!bounds) return;
    followRef.current = false;
    onDetachedRef.current(true);
    // Margens à medida do mapa: em cima fica o cartão do estado, em baixo os botões de segurança.
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    // No telemóvel, o Histórico fica numa folha na metade de baixo: o percurso enquadra-se por cima dela.
    const underSheet = route.key.startsWith("history:") && window.matchMedia(COMPACT_QUERY).matches;
    map.fitBounds(bounds, {
      padding: {
        top: Math.min(160, Math.round(height * 0.3)),
        bottom: underSheet ? Math.round(height * 0.6) : Math.min(130, Math.round(height * 0.22)),
        left: Math.min(48, Math.round(width * 0.08)),
        right: Math.min(72, Math.round(width * 0.12)),
      },
      maxZoom: 16,
      pitch: latest.current.dimension === "3d" ? VIEW_3D_PITCH : 0,
      duration: prefersReducedMotion() ? 0 : 600,
    });
  }, [route, routeSignal]);

  useEffect(() => () => cancelAnimationFrame(drawFrameRef.current), []);

  // Local de socorro de um relatório: um pino com o nome e a distância; o mapa enquadra o carro e o local.
  useEffect(() => {
    const map = mapRef.current;
    placeMarkerRef.current?.remove();
    placeMarkerRef.current = null;
    if (!map || !place) return;
    placeMarkerRef.current = new Marker({ element: placePinElement(place), anchor: "bottom" })
      .setLngLat([place.longitude, place.latitude])
      .addTo(map);
    const car = latest.current.location;
    const points: Array<[number, number]> = [[place.longitude, place.latitude]];
    if (car) points.push([car.longitude, car.latitude]);
    const bounds = routeBounds([points]);
    if (!bounds) return;
    followRef.current = false;
    onDetachedRef.current(true);
    // As mesmas margens do percurso: em cima o cartão do estado, em baixo os botões de segurança.
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    map.fitBounds(bounds, {
      padding: {
        top: Math.min(170, Math.round(height * 0.32)),
        bottom: Math.min(150, Math.round(height * 0.26)),
        left: Math.min(90, Math.round(width * 0.15)),
        right: Math.min(110, Math.round(width * 0.18)),
      },
      maxZoom: 15,
      duration: prefersReducedMotion() ? 0 : 600,
    });
  }, [place]);

  useEffect(() => () => { placeMarkerRef.current?.remove(); }, []);

  useEffect(() => {
    if (recenterSignal === 0) return;
    followRef.current = true;
    onDetachedRef.current(false);
    const { location: current } = latest.current;
    if (current) {
      mapRef.current?.easeTo({
        center: [current.longitude, current.latitude],
        duration: prefersReducedMotion() ? 0 : 400,
      });
    }
  }, [recenterSignal]);

  return (
    <>
      <div ref={containerRef} className="cc-maplibre" role="region" aria-label="Mapa do veículo" />
      <MapStatusOverlay phase={phase} onRetry={onRetry} />
    </>
  );
}
