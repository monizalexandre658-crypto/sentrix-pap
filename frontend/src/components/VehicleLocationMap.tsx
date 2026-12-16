import { useNow } from "../hooks/useNow";
import { useVehicleLocation } from "../hooks/useVehicleLocation";
import { formatDateTime } from "../lib/eventLabels";
import { formatAge, getLocationState } from "../lib/locationStatus";
import LeafletMap from "./map/LeafletMap";
import LocationStatusBadge from "./map/LocationStatusBadge";
import "./VehicleLocationMap.css";

interface VehicleLocationMapProps {
  vehicleId: number;
}

function VehicleLocationMap({ vehicleId }: VehicleLocationMapProps) {
  const {
    location,
    device,
    recentThresholdMs,
    clockOffsetMs,
    loading,
    refreshing,
    error,
    lastCheckedAt,
    refresh,
  } = useVehicleLocation(vehicleId);

  const now = useNow() + clockOffsetMs;
  const state = getLocationState(location, now, recentThresholdMs);

  return (
    <section className="vehicle-location-section">
      <div className="vehicle-location-heading">
        <div>
          <h2>Localização do veículo</h2>
          <p>Última posição registada pelo sistema SentriX.</p>
        </div>

        <button
          type="button"
          className="location-refresh-button"
          onClick={() => void refresh()}
          disabled={loading || refreshing}
          aria-label="Atualizar localização do veículo"
        >
          {refreshing ? "A consultar..." : loading ? "A carregar..." : "Atualizar"}
        </button>
      </div>

      {location && (
        <div className="vehicle-location-state">
          <LocationStatusBadge
            location={location}
            recentThresholdMs={recentThresholdMs}
            clockOffsetMs={clockOffsetMs}
            loading={loading}
            hasError={Boolean(error)}
          />
        </div>
      )}

      {loading && !location && !error && (
        <div className="location-message">A carregar a localização...</div>
      )}

      {error && (
        <div className="location-message location-error">
          <h3>Não foi possível atualizar</h3>
          <p>{error}</p>

          {location && (
            <p>
              A última posição recebida continua disponível, mas pode já não
              representar a posição atual.
            </p>
          )}

          <button
            type="button"
            className="location-retry-button"
            onClick={() => void refresh()}
            disabled={refreshing}
          >
            {refreshing ? "A consultar..." : "Tentar novamente"}
          </button>
        </div>
      )}

      {!loading && !error && !location && (
        <div className="location-message">
          <h3>Sem localização registada</h3>
          <p>
            Ainda não existe uma posição guardada para este veículo. Quando o
            dispositivo enviar a primeira localização, esta será apresentada aqui.
          </p>
        </div>
      )}

      {location && state !== "invalid" && (
        <>
          <LeafletMap key={vehicleId} location={location} state={state} onRetry={() => void refresh()} />

          <div className="vehicle-location-data">
            <div className="location-data-item">
              <span>Latitude</span>
              <strong>{location.latitude}</strong>
            </div>

            <div className="location-data-item">
              <span>Longitude</span>
              <strong>{location.longitude}</strong>
            </div>

            <div className="location-data-item">
              <span>Precisão reportada</span>
              <strong>
                {location.accuracy != null ? `${location.accuracy} m` : "Não disponível"}
              </strong>
            </div>

            <div className="location-data-item">
              <span>Velocidade reportada</span>
              <strong>
                {location.speed != null ? `${location.speed} km/h` : "Não disponível"}
              </strong>
            </div>

            <div className="location-data-item">
              <span>Orientação</span>
              <strong>
                {location.heading != null ? `${location.heading}°` : "Não disponível"}
              </strong>
            </div>

            <div className="location-data-item">
              <span>Origem</span>
              <strong>{location.source === "MANUAL" ? "Inserida manualmente" : "Dispositivo"}</strong>
            </div>

            <div className="location-data-item location-data-updated">
              <span>Medida em</span>
              <strong>{formatDateTime(location.measuredAt)}</strong>
            </div>

            <div className="location-data-item location-data-updated">
              <span>Recebida pelo servidor em</span>
              <strong>{formatDateTime(location.receivedAt)}</strong>
            </div>

            {device?.lastSyncAt && (
              <div className="location-data-item location-data-updated">
                <span>Última sincronização do dispositivo</span>
                <strong>{formatDateTime(device.lastSyncAt)}</strong>
              </div>
            )}

            <div className="location-data-item location-data-updated">
              <span>Última consulta ao servidor</span>
              <strong>
                {lastCheckedAt != null
                  ? formatAge(new Date(lastCheckedAt).toISOString(), Date.now())
                  : "Ainda não consultado"}
              </strong>
            </div>
          </div>

          <div className="location-disclaimer">
            <strong>Importante:</strong> a aplicação consulta a API automaticamente
            a cada 15 segundos. Nenhum destes pedidos garante que a posição física
            seja atualizada nesse intervalo.
          </div>

          <div className="location-test-notice">
            <strong>Estado da integração GPS</strong>
            <p>
              A integração com o hardware GPS ainda está pendente. Até essa
              integração ser concluída, as coordenadas podem ser dados de teste.
              Uma posição recente na base de dados não confirma, por si só, a
              posição real do veículo.
            </p>
          </div>
        </>
      )}

      {state === "invalid" && (
        <div className="location-message location-error">
          <h3>Dados de localização inválidos</h3>
          <p>
            A posição recebida tem coordenadas ou uma data inválidas e não é
            apresentada no mapa.
          </p>
        </div>
      )}
    </section>
  );
}

export default VehicleLocationMap;
