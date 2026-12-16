import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNow } from "../../hooks/useNow";
import { useCarEvent } from "../../hooks/useCarEvent";
import { useTheme } from "../../lib/theme";
import { mapOverlay, useMapOverlay } from "../../lib/mapOverlay";
import { placeLabel } from "../../lib/placePin";
import type { VehicleLocationState } from "../../hooks/useVehicleLocation";
import { getLocationState } from "../../lib/locationStatus";
import { isInsideOfflineMap } from "../../lib/offlineMap";
import type { MapRoute } from "../../lib/routeGuard";
import Icon from "../common/Icon";
import type { MapDimension, MapFailure } from "./MapLibreMap";
import LocationStatusBadge from "./LocationStatusBadge";
import MapStatusOverlay from "./MapStatusOverlay";

const MapLibreMap = lazy(() => import("./MapLibreMap"));
const LeafletMap = lazy(() => import("./LeafletMap"));

type MapEngine = "maplibre" | "offline" | "leaflet";

const CLOCK_FORMAT = new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", minute: "2-digit" });

interface SentrixMapPanelProps {
  vehicleId: number;
  tracking: VehicleLocationState;
  userName: string;
  expanded: boolean;
  expandLabel: string;
  onToggleExpanded: () => void;
  /** Por baixo dos botões do mapa (ex.: o modo do veículo com o mapa ampliado). */
  belowTools?: ReactNode;
  /** RouteGuard: percurso a desenhar e o resumo que aparece no cartão do mapa. */
  route?: MapRoute | null;
  routeInfo?: ReactNode;
}

export default function SentrixMapPanel({
  vehicleId,
  tracking,
  userName,
  expanded,
  expandLabel,
  onToggleExpanded,
  belowTools,
  route = null,
  routeInfo,
}: SentrixMapPanelProps) {
  // A posição atualiza-se sozinha (a cada 15 s), por isso não há botão "Atualizar".
  const { location, loading, error, recentThresholdMs, clockOffsetMs } = tracking;
  // Atualiza a cor do marcador sem recriar o mapa, com um ritmo mais lento do que o relógio do estado.
  const clock = useNow(15_000);
  const now = clock + clockOffsetMs;
  const state = getLocationState(location, now, recentThresholdMs);
  const carEvent = useCarEvent(vehicleId);
  // O Histórico e os relatórios pedem coisas ao mapa; o percurso do Histórico passa à frente do RouteGuard.
  const overlay = useMapOverlay();
  const theme = useTheme();
  const shownRoute = overlay.historyRoute ?? route;
  // Outro veículo: o local de socorro do anterior deixa de fazer sentido.
  useEffect(() => () => mapOverlay.showPlace(null), [vehicleId]);
  // Uma posição inválida nunca chega ao mapa: o cartão de estado explica o que se passa.
  const mapLocation = location && state !== "invalid" ? location : null;

  const [engine, setEngine] = useState<MapEngine>("maplibre");
  const [attempt, setAttempt] = useState(0);
  const [dimension, setDimension] = useState<MapDimension>("2d");
  const [detached, setDetached] = useState(false);
  const [recenterSignal, setRecenterSignal] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  // Sem posição não há para onde centrar: diz-se porquê, em vez de um botão desativado sem explicação.
  function handleRecenterTool() {
    if (mapLocation) {
      setRecenterSignal((value) => value + 1);
      setNotice(null);
      return;
    }
    setNotice(location ? "A posição do veículo não é válida: não é possível centrar." : "Sem posição do veículo para centrar.");
  }

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Uma falha do mapa principal pode ser passageira (rede lenta ao arrancar, contexto WebGL perdido com o 3D
  // do veículo aberto): tenta-se outra vez uma única vez, 3 s depois, antes de passar ao mapa guardado.
  // Sem rede, o mapa guardado mantém o 2D e o 3D. Sem WebGL, ou sem esse ficheiro, resta o Leaflet.
  const autoRetried = useRef(false);
  const handleFailure = useCallback((failure: MapFailure) => {
    setDetached(false);
    if (!autoRetried.current) {
      autoRetried.current = true;
      console.warn(`[SentriX Mapa] o mapa principal falhou (${failure}); nova tentativa em 3 s.`);
      window.setTimeout(() => setAttempt((value) => value + 1), 3000);
      return;
    }
    console.warn(`[SentriX Mapa] o mapa falhou outra vez (${failure}): a usar a alternativa.`);
    setEngine((current) => (failure === "network" && current === "maplibre" ? "offline" : "leaflet"));
  }, []);

  // Cada tentativa cria o mapa de raiz, e só acontece a pedido: assim uma falha nunca entra em ciclo.
  const retryPrimary = useCallback(() => {
    setDetached(false);
    setAttempt((value) => value + 1);
    setEngine("maplibre");
  }, []);

  // Quando a rede volta, regressa ao mapa online.
  useEffect(() => {
    function handleOnline() {
      setDetached(false);
      setEngine((current) => (current === "offline" ? "maplibre" : current));
    }
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, []);

  const usesMapLibre = engine !== "leaflet";
  const outsideOfflineMap =
    engine === "offline" && mapLocation !== null && !isInsideOfflineMap(mapLocation.latitude, mapLocation.longitude);
  // O tema muda o estilo do mapa: um mapa novo é mais simples e seguro do que trocar o estilo e repor as camadas.
  const mapKey = `${vehicleId}-${engine}-${attempt}-${theme}`;

  return (
    <section className="tx-map" aria-label="SentriX Map">
      <div className="cc-map-body">
        <Suspense fallback={<MapStatusOverlay phase="loading" onRetry={retryPrimary} />}>
          {usesMapLibre ? (
            <MapLibreMap
              key={mapKey}
              offline={engine === "offline"}
              location={mapLocation}
              state={state}
              dimension={dimension}
              recenterSignal={recenterSignal}
              route={shownRoute}
              carEvent={carEvent}
              place={overlay.place}
              onDetached={setDetached}
              onFailure={handleFailure}
              onRetry={retryPrimary}
            />
          ) : (
            <LeafletMap key={mapKey} location={mapLocation} state={state} recenterSignal={recenterSignal} route={shownRoute} carEvent={carEvent} place={overlay.place} onRetry={retryPrimary} />
          )}
        </Suspense>
        {usesMapLibre && detached && mapLocation && (
          <button type="button" className="cc-map-recenter" onClick={() => setRecenterSignal((value) => value + 1)}>
            Centrar no veículo
          </button>
        )}
      </div>

      <div className="tx-map-card">
        <LocationStatusBadge
          location={location}
          recentThresholdMs={recentThresholdMs}
          clockOffsetMs={clockOffsetMs}
          loading={loading}
          hasError={Boolean(error)}
        />
        {routeInfo}
        {overlay.place && (
          <div className="rg-map-info" role="status">
            <span><strong>{placeLabel(overlay.place)}</strong> {overlay.place.name}</span>
            <span className="rg-map-info-actions">
              <button type="button" className="cc-map-retry-link" onClick={() => mapOverlay.showPlace(null)}>Ocultar</button>
            </span>
          </div>
        )}
        {engine !== "maplibre" && (
          <div className="tx-map-fallback" role="status">
            <p>
              {engine === "leaflet" && "Mapa principal indisponível: a usar o alternativo, sem 3D."}
              {engine === "offline" && !outsideOfflineMap && "Sem mapa online: a usar o mapa guardado, sem nomes de ruas."}
              {outsideOfflineMap && "Sem mapa online, e o mapa guardado não cobre a posição do veículo."}
            </p>
            <button type="button" className="cc-map-retry-link" onClick={retryPrimary}>
              Tentar o mapa principal
            </button>
          </div>
        )}
      </div>

      <div className="tx-map-top">
        <span className="tx-map-status">
          <span>{userName}</span>
          <strong>{CLOCK_FORMAT.format(clock)}</strong>
        </span>

        <div className="tx-map-tools">
          {usesMapLibre && (
            <div className="cc-segmented" role="group" aria-label="Vista do mapa">
              <button type="button" aria-pressed={dimension === "2d"} onClick={() => setDimension("2d")}>2D</button>
              <button type="button" aria-pressed={dimension === "3d"} onClick={() => setDimension("3d")}>3D</button>
            </div>
          )}
          <button
            type="button"
            className="tx-map-tool"
            onClick={handleRecenterTool}
            aria-label="Centrar no veículo"
            title="Centrar no veículo"
          >
            <Icon name="locate" size={18} />
          </button>
          <button
            type="button"
            className="tx-map-tool"
            onClick={onToggleExpanded}
            aria-pressed={expanded}
            aria-label={expandLabel}
            title={expandLabel}
          >
            <Icon name={expanded ? "collapse" : "expand"} size={18} />
          </button>
        </div>
        {notice && <p className="tx-map-notice" role="status">{notice}</p>}
        {belowTools}
      </div>
    </section>
  );
}
