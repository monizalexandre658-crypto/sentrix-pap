import { useEffect, useRef, useState } from "react";
import { LngLatBounds, Map as MapLibreInstance, Marker, NavigationControl, Popup, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { DEFAULT_MAP_VIEW } from "../../lib/mapView";
import { formatAge } from "../../lib/locationStatus";
import { formatDate, type FleetVehicle } from "../../services/admin";
import { CATEGORY, POSITION_LABEL, TRUST_LABEL, vehicleCategory, type VehicleCategory } from "./fleetLabels";

// Mapa da frota com o mesmo motor e estilo do mapa SentriX da app (MapLibre, estilo escuro, edifícios em 3D).
setWorkerUrl(workerUrl);

// Estilo do mapa conforme o tema do admin (claro: positron; escuro: dark). VITE_MAP_STYLE_URL substitui os dois.
const STYLE_URL_LIGHT = import.meta.env.VITE_MAP_STYLE_URL ?? "https://tiles.openfreemap.org/styles/positron";
const STYLE_URL_DARK = import.meta.env.VITE_MAP_STYLE_URL ?? "https://tiles.openfreemap.org/styles/dark";
const BUILDINGS_LAYER = "sentrix-buildings-3d";
const VIEW_3D_PITCH = 58;
const MAX_PITCH_3D = 60;
const LOAD_TIMEOUT_MS = 12_000;

export type FleetDimension = "2d" | "3d";

const MAP_LOCALE = {
  "Map.Title": "Mapa",
  "NavigationControl.ZoomIn": "Aproximar",
  "NavigationControl.ZoomOut": "Afastar",
  "NavigationControl.ResetBearing": "Repor a orientação para norte",
  "AttributionControl.ToggleAttribution": "Mostrar ou ocultar a atribuição",
  "Popup.Close": "Fechar",
};

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function popupFor(v: FleetVehicle, nowMs: number, onOpen?: (v: FleetVehicle) => void): HTMLElement {
  const root = document.createElement("div");
  root.className = "adm-map-popup";
  const line = (text: string, strong = false) => {
    const el = document.createElement(strong ? "strong" : "span");
    el.textContent = text;
    root.append(el);
  };
  line(v.plate, true);
  line(`${v.brand} ${v.model}`);
  line(`Dono: ${v.owner.name}`);
  line(`Estado: ${TRUST_LABEL[v.trustState] ?? v.trustState}`);
  if (v.location) {
    line(`${POSITION_LABEL[v.positionState]} · ${formatAge(v.location.measuredAt, nowMs)}`);
    line(`Medida a ${formatDate(v.location.measuredAt)}`);
  }
  if (v.device) line(`Dispositivo ${v.device.serial} · ${v.device.online ? "ligado" : "sem contacto recente"}`);
  if (v.device && onOpen) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "adm-map-popup-open";
    btn.textContent = "Abrir dispositivo";
    btn.addEventListener("click", () => onOpen(v));
    root.append(btn);
  }
  return root;
}

function markerElement(v: FleetVehicle): HTMLDivElement {
  const el = document.createElement("div");
  el.className = "adm-fleet-marker";
  el.dataset.cat = vehicleCategory(v);
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", `${v.plate}: ${CATEGORY[vehicleCategory(v)].label}`);
  return el;
}

export default function FleetMapLibre({ vehicles, serverTime, dimension, fitSignal, visible, focus, onFailure, onOpenDevice, theme = "light" }: {
  /** Tema do admin: muda o estilo do mapa (o componente é recriado com key={theme}). */
  theme?: "light" | "dark";
  vehicles: FleetVehicle[];
  serverTime: string;
  dimension: FleetDimension;
  fitSignal: number;
  /** Estados visíveis (filtros da legenda). */
  visible: Set<VehicleCategory>;
  /** Veículo a mostrar (pesquisa, ou "Ver no mapa" no detalhe). n muda a cada pedido, mesmo para o mesmo veículo. */
  focus?: { id: number; n: number } | null;
  onFailure: () => void;
  onOpenDevice?: (v: FleetVehicle) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreInstance | null>(null);
  const markersRef = useRef(new Map<number, Marker>());
  const loadedRef = useRef(false);
  const fittedRef = useRef(false);
  // Último pedido de foco já tratado (a pesquisa ou "Ver no mapa").
  const focusedRef = useRef<number | null>(null);
  const latest = useRef({ vehicles, dimension, serverTime, onFailure, onOpenDevice });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    latest.current = { vehicles, dimension, serverTime, onFailure, onOpenDevice };
  });

  function located() {
    return latest.current.vehicles.filter((v) => v.location);
  }

  function fit(animate: boolean) {
    const map = mapRef.current;
    const list = located();
    if (!map || list.length === 0) return;
    if (list.length === 1) {
      map.easeTo({ center: [list[0].location!.longitude, list[0].location!.latitude], zoom: 14, duration: animate && !reducedMotion() ? 600 : 0 });
      return;
    }
    const bounds = new LngLatBounds();
    for (const v of list) bounds.extend([v.location!.longitude, v.location!.latitude]);
    map.fitBounds(bounds, { padding: 60, maxZoom: 14, duration: animate && !reducedMotion() ? 600 : 0 });
  }

  // Cria o mapa uma vez.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let map: MapLibreInstance;
    try {
      map = new MapLibreInstance({
        container,
        style: theme === "dark" ? STYLE_URL_DARK : STYLE_URL_LIGHT,
        center: DEFAULT_MAP_VIEW.center,
        zoom: DEFAULT_MAP_VIEW.zoom,
        maxPitch: latest.current.dimension === "3d" ? MAX_PITCH_3D : 0,
        locale: MAP_LOCALE,
        attributionControl: { compact: true },
        fadeDuration: reducedMotion() ? 0 : 200,
      });
    } catch {
      latest.current.onFailure();
      return;
    }
    mapRef.current = map;
    map.addControl(new NavigationControl({ visualizePitch: true }), "bottom-right");

    const timer = window.setTimeout(() => {
      if (!loadedRef.current && !document.hidden) latest.current.onFailure();
    }, LOAD_TIMEOUT_MS);

    map.on("load", () => {
      loadedRef.current = true;
      window.clearTimeout(timer);
      setLoading(false);
      map.addLayer({
        id: BUILDINGS_LAYER,
        type: "fill-extrusion",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 14,
        layout: { visibility: latest.current.dimension === "3d" ? "visible" : "none" },
        paint: {
          "fill-extrusion-color": theme === "dark" ? "#1b2a44" : "#dfe3ea",
          "fill-extrusion-height": ["coalesce", ["get", "render_height"], 6],
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-opacity": 0.9,
        },
      });
      if (latest.current.dimension === "3d") map.jumpTo({ pitch: VIEW_3D_PITCH });
    });
    map.on("error", () => {
      if (!loadedRef.current) {
        window.clearTimeout(timer);
        latest.current.onFailure();
      }
    });
    const canvas = map.getCanvas();
    const lost = () => latest.current.onFailure();
    canvas.addEventListener("webglcontextlost", lost);
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(container);

    const markers = markersRef.current;
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      for (const m of markers.values()) m.remove();
      markers.clear();
      map.remove();
      mapRef.current = null;
      loadedRef.current = false;
      // Um mapa novo volta a enquadrar e a focar (ex.: o React desmonta e volta a montar em desenvolvimento).
      fittedRef.current = false;
      focusedRef.current = null;
    };
  }, []);

  // Marcadores: cria, move ou remove conforme a frota muda (sem recriar o mapa).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const nowMs = new Date(serverTime).getTime();
    const seen = new Set<number>();
    for (const v of vehicles) {
      if (!v.location) continue;
      seen.add(v.id);
      let marker = markersRef.current.get(v.id);
      if (!marker) {
        marker = new Marker({ element: markerElement(v) })
          .setLngLat([v.location.longitude, v.location.latitude])
          .setPopup(new Popup({ offset: 14, closeButton: true }))
          .addTo(map);
        markersRef.current.set(v.id, marker);
      }
      marker.setLngLat([v.location.longitude, v.location.latitude]);
      const el = marker.getElement();
      const cat = vehicleCategory(v);
      el.dataset.cat = cat;
      el.setAttribute("aria-label", `${v.plate}: ${CATEGORY[cat].label}`);
      el.style.display = visible.has(cat) ? "" : "none";
      // Os de maior risco ficam por cima.
      el.style.zIndex = cat === "risk" ? "4" : cat === "suspect" ? "3" : cat === "live" ? "2" : "1";
      marker.getPopup()?.setDOMContent(popupFor(v, nowMs, latest.current.onOpenDevice));
    }
    for (const [id, marker] of markersRef.current) {
      if (!seen.has(id)) {
        marker.remove();
        markersRef.current.delete(id);
      }
    }
    if (!fittedRef.current && seen.size > 0 && !focus) {
      fittedRef.current = true;
      fit(false);
    }
  }, [vehicles, serverTime, visible]);

  // "Ver no mapa": leva até ao veículo e abre o cartão dele.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus || focusedRef.current === focus.n) return;
    const v = vehicles.find((x) => x.id === focus.id && x.location);
    const marker = markersRef.current.get(focus.id);
    if (!v || !marker) return;
    focusedRef.current = focus.n;
    // Um veículo escondido pelos filtros aparece na mesma quando é pedido.
    marker.getElement().style.display = "";
    fittedRef.current = true;
    map.flyTo({ center: [v.location!.longitude, v.location!.latitude], zoom: 16, duration: reducedMotion() ? 0 : 1200 });
    if (!marker.getPopup()?.isOpen()) marker.togglePopup();
  }, [focus, vehicles]);

  // 2D / 3D, como no mapa da app.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    const is3d = dimension === "3d";
    if (map.getLayer(BUILDINGS_LAYER)) map.setLayoutProperty(BUILDINGS_LAYER, "visibility", is3d ? "visible" : "none");
    if (is3d) map.setMaxPitch(MAX_PITCH_3D);
    map.easeTo({ pitch: is3d ? VIEW_3D_PITCH : 0, bearing: is3d ? map.getBearing() : 0, duration: reducedMotion() ? 0 : 600 });
    if (is3d) return;
    const lock = () => { if (latest.current.dimension === "2d") map.setMaxPitch(0); };
    map.once("moveend", lock);
    return () => { map.off("moveend", lock); };
  }, [dimension]);

  useEffect(() => {
    if (fitSignal > 0) fit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitSignal]);

  return (
    <>
      <div ref={containerRef} className="adm-maplibre" role="region" aria-label="Mapa da frota" />
      {loading && <div className="adm-map-loading-overlay">A carregar o mapa SentriX...</div>}
    </>
  );
}
