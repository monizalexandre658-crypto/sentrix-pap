import { useEffect, useMemo, useRef, useState } from "react";
import {
  CircleMarker,
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import { divIcon } from "leaflet";
import "leaflet/dist/leaflet.css";
import { formatDateTime } from "../../lib/eventLabels";
import { DEFAULT_MAP_VIEW, VEHICLE_ZOOM } from "../../lib/mapView";
import type { LocationStateKind } from "../../lib/locationStatus";
import { routeBounds, type LonLat, type MapRoute } from "../../lib/routeGuard";
import type { VehicleLocation } from "../../types/vehicle";
import { carPinHtml, type CarEventGlyph } from "../../lib/carEvent";
import { placeLabel, placePinHtml } from "../../lib/placePin";
import type { MapPlace } from "../../lib/mapOverlay";
import MapStatusOverlay, { type MapPhase } from "./MapStatusOverlay";

// URL exigido pela política de tiles do OpenStreetMap, sem subdomínios.
const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const TILES_TIMEOUT_MS = 15_000;

function ViewController({
  latitude,
  longitude,
  followSignal,
  onUserMove,
  followRef,
}: {
  latitude: number | null;
  longitude: number | null;
  followSignal: number;
  onUserMove: () => void;
  followRef: React.RefObject<boolean>;
}) {
  const map = useMap();
  const hadPosition = useRef(latitude !== null);

  useMapEvents({ dragstart: onUserMove });

  // Uma nova posição só recentra o mapa se o utilizador não o tiver movido; a primeira leva sempre até ao veículo.
  useEffect(() => {
    if (latitude === null || longitude === null) return;

    if (!hadPosition.current) {
      hadPosition.current = true;
      followRef.current = true;
      map.setView([latitude, longitude], Math.max(map.getZoom(), VEHICLE_ZOOM), { animate: false });
      return;
    }

    if (followRef.current) {
      map.setView([latitude, longitude], map.getZoom(), { animate: true });
    }
  }, [map, latitude, longitude, followRef]);

  useEffect(() => {
    if (followSignal > 0 && latitude !== null && longitude !== null) {
      map.setView([latitude, longitude], map.getZoom(), { animate: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followSignal]);

  // O Leaflet não deteta sozinho mudanças de tamanho, como expandir o mapa.
  useEffect(() => {
    const container = map.getContainer();
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  return null;
}

// O Leaflet usa [latitude, longitude]; o RouteGuard guarda [longitude, latitude] (GeoJSON).
const toLatLng = ([lon, lat]: LonLat): [number, number] => [lat, lon];

// RouteGuard: enquadra cada percurso novo (escolher outra alternativa não mexe na vista).
function RouteFitter({ route, onFit }: { route: MapRoute | null; onFit: () => void }) {
  const map = useMap();
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (!route) {
      fitted.current = null;
      return;
    }
    if (fitted.current === route.key) return;
    fitted.current = route.key;
    const bounds = routeBounds([route.selected, ...route.alternatives]);
    if (!bounds) return;
    onFit();
    // Margens à medida do mapa: em cima fica o cartão do estado, em baixo os botões de segurança.
    const { x: width, y: height } = map.getSize();
    map.fitBounds([[bounds[1], bounds[0]], [bounds[3], bounds[2]]], {
      paddingTopLeft: [Math.min(48, Math.round(width * 0.08)), Math.min(160, Math.round(height * 0.3))],
      paddingBottomRight: [Math.min(72, Math.round(width * 0.12)), Math.min(130, Math.round(height * 0.22))],
      maxZoom: 16,
    });
  }, [map, route, onFit]);
  return null;
}

interface LeafletMapProps {
  location: VehicleLocation | null;
  state: LocationStateKind;
  /** Sobe a cada pedido de "Centrar no veículo" vindo dos botões do mapa. */
  recenterSignal?: number;
  /** Percurso do RouteGuard a desenhar (ou null). */
  route?: MapRoute | null;
  /** O que aconteceu ao carro há pouco (ícone junto ao carro; o anel pulsa uma vez). */
  carEvent?: CarEventGlyph | null;
  /** Esquadra ou hospital de um relatório, com a distância ao carro. */
  place?: MapPlace | null;
  onRetry: () => void;
}

export default function LeafletMap({ location, state, recenterSignal = 0, route = null, carEvent = null, place = null, onRetry }: LeafletMapProps) {
  const followRef = useRef(true);
  const tileLoadedRef = useRef(false);
  const [followSignal, setFollowSignal] = useState(0);
  const [detached, setDetached] = useState(false);
  const [phase, setPhase] = useState<MapPhase>("loading");

  function settleTiles() {
    setPhase(tileLoadedRef.current ? "ready" : "failed");
  }

  // Garante um fim para o carregamento, mesmo que os tiles nunca respondam.
  useEffect(() => {
    if (phase !== "loading") return;
    const timer = window.setTimeout(settleTiles, TILES_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  function handleUserMove() {
    followRef.current = false;
    setDetached(true);
  }

  function handleRecenter() {
    followRef.current = true;
    setDetached(false);
    setFollowSignal((value) => value + 1);
  }

  // Pedido vindo do botão fixo do mapa (o mesmo que o botão que aparece depois de arrastar).
  const lastSignal = useRef(recenterSignal);
  useEffect(() => {
    if (recenterSignal === lastSignal.current) return;
    lastSignal.current = recenterSignal;
    handleRecenter();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recenterSignal]);

  // O veículo é desenhado como um carro visto de cima (classe partilhada com o mapa MapLibre):
  // a cor vem do estado de confiança e fica esbatida quando a posição é antiga.
  const carIcon = useMemo(
    () =>
      divIcon({
        className: `cc-car-icon cc-car-pin${carEvent ? " is-pulsing" : ""}`,
        html: carPinHtml(state, carEvent),
        iconSize: [22, 40],
        iconAnchor: [11, 20],
        popupAnchor: [0, -20],
      }),
    [state, carEvent],
  );
  const center: [number, number] = location
    ? [location.latitude, location.longitude]
    : [DEFAULT_MAP_VIEW.center[1], DEFAULT_MAP_VIEW.center[0]];

  return (
    <div className="vehicle-map-wrapper cc-map-surface">
      <MapContainer
        center={center}
        zoom={location ? VEHICLE_ZOOM : Math.round(DEFAULT_MAP_VIEW.zoom)}
        scrollWheelZoom
        className="vehicle-location-map"
      >
        <ViewController
          latitude={location?.latitude ?? null}
          longitude={location?.longitude ?? null}
          followSignal={followSignal}
          onUserMove={handleUserMove}
          followRef={followRef}
        />

        <TileLayer
          attribution={ATTRIBUTION}
          url={TILE_URL}
          eventHandlers={{
            tileload: () => {
              tileLoadedRef.current = true;
            },
            load: settleTiles,
          }}
        />

        <RouteFitter route={route} onFit={handleUserMove} />
        {route?.alternatives.map((line, index) => (
          <Polyline key={`alt-${index}`} positions={line.map(toLatLng)} pathOptions={{ color: "#8fa3bf", weight: 4, opacity: 0.55 }} />
        ))}
        {route && (
          <>
            <Polyline positions={route.selected.map(toLatLng)} pathOptions={{ color: "#06101f", weight: 9, opacity: 0.85 }} />
            <Polyline positions={route.selected.map(toLatLng)} pathOptions={{ color: "#38bdf8", weight: 5, opacity: 1 }} />
            <CircleMarker center={toLatLng(route.origin)} radius={7} pathOptions={{ color: "#06101f", weight: 3, fillColor: "#ffffff", fillOpacity: 1 }} />
            <CircleMarker center={toLatLng(route.destination)} radius={7} pathOptions={{ color: "#06101f", weight: 3, fillColor: "#38bdf8", fillOpacity: 1 }} />
          </>
        )}

        {place && (
          <Marker
            position={[place.latitude, place.longitude]}
            title={placeLabel(place)}
            icon={divIcon({ className: `cc-place-pin cc-place-${place.kind}`, html: placePinHtml(place), iconSize: [0, 0], iconAnchor: [0, 0] })}
          />
        )}
        {location && (
          <Marker position={[location.latitude, location.longitude]} icon={carIcon}>
            <Popup>
              <strong>{state === "recent" ? "Posição recente" : "Última posição conhecida"}</strong>
              <br />
              Medida em: {formatDateTime(location.measuredAt)}
              <br />
              Recebida em: {formatDateTime(location.receivedAt)}
            </Popup>
          </Marker>
        )}
      </MapContainer>

      {detached && location && (
        <button type="button" className="cc-map-recenter" onClick={handleRecenter}>
          Centrar no veículo
        </button>
      )}

      <MapStatusOverlay phase={phase} onRetry={onRetry} />
    </div>
  );
}
