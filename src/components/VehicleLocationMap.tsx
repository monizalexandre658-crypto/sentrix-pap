
import { useCallback, useEffect, useState } from "react";
import {
  CircleMarker,
  MapContainer,
  Popup,
  TileLayer,
  useMap,
} from "react-leaflet";
import { apiFetch } from "../services/api";
import "./VehicleLocationMap.css";
import "leaflet/dist/leaflet.css";

interface VehicleLocation {
  id: number;
  vehicleId: number;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  createdAt: string;
}

interface VehicleLocationResponse {
  success: boolean;
  location: VehicleLocation | null;
}

interface VehicleLocationMapProps {
  vehicleId: number;
}

interface MapCenterUpdaterProps {
  latitude: number;
  longitude: number;
}

type LocationStatus = "recent" | "stale" | "invalid";

function MapCenterUpdater({
  latitude,
  longitude,
}: MapCenterUpdaterProps) {
  const map = useMap();

  useEffect(() => {
    map.setView([latitude, longitude], map.getZoom(), {
      animate: true,
    });
  }, [map, latitude, longitude]);

  return null;
}

function formatDate(date: string): string {
  const parsed = new Date(date);

  if (Number.isNaN(parsed.getTime())) {
    return "Data indisponível";
  }

  return new Intl.DateTimeFormat("pt-PT", {
    dateStyle: "short",
    timeStyle: "medium",
  }).format(parsed);
}

function formatTimeAgo(date: string, now: number): string {
  const timestamp = new Date(date).getTime();

  if (Number.isNaN(timestamp)) {
    return "Data desconhecida";
  }

  const difference = now - timestamp;

  if (difference < 0) {
    return "Data no futuro";
  }

  const seconds = Math.floor(difference / 1000);

  if (seconds < 5) return "Há poucos segundos";
  if (seconds < 60) return `Há ${seconds} segundos`;

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) {
    return `Há ${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return `Há ${hours} ${hours === 1 ? "hora" : "horas"}`;
  }

  const days = Math.floor(hours / 24);

  return `Há ${days} ${days === 1 ? "dia" : "dias"}`;
}

function getLocationStatus(
  location: VehicleLocation,
  now: number,
): LocationStatus {
  const timestamp = new Date(location.createdAt).getTime();

  if (
    !Number.isFinite(timestamp) ||
    timestamp > now ||
    !Number.isFinite(location.latitude) ||
    !Number.isFinite(location.longitude) ||
    location.latitude < -90 ||
    location.latitude > 90 ||
    location.longitude < -180 ||
    location.longitude > 180
  ) {
    return "invalid";
  }

  return now - timestamp <= 60_000 ? "recent" : "stale";
}

function VehicleLocationMap({
  vehicleId,
}: VehicleLocationMapProps) {
  const [location, setLocation] =
    useState<VehicleLocation | null>(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [refreshMessage, setRefreshMessage] = useState("");
  const [lastCheckedAt, setLastCheckedAt] =
    useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  const loadLocation = useCallback(
    async (manual = false) => {
      if (manual) {
        setRefreshing(true);
        setRefreshMessage("");
      }

      setError("");

      try {
        const data = (await apiFetch(
          `/api/vehicles/${vehicleId}/location`,
        )) as VehicleLocationResponse;

        if (
          !data ||
          data.success !== true ||
          !("location" in data)
        ) {
          throw new Error(
            "O servidor devolveu uma resposta inválida.",
          );
        }

        if (data.location !== null) {
          const candidate = data.location;

          if (
            !candidate ||
            !Number.isFinite(candidate.latitude) ||
            !Number.isFinite(candidate.longitude) ||
            candidate.latitude < -90 ||
            candidate.latitude > 90 ||
            candidate.longitude < -180 ||
            candidate.longitude > 180 ||
            !Number.isFinite(
              new Date(candidate.createdAt).getTime(),
            )
          ) {
            throw new Error(
              "O servidor devolveu dados de localização inválidos.",
            );
          }

          setLocation(candidate);
        } else {
          setLocation(null);
        }

        setLastCheckedAt(Date.now());

        if (manual) {
          setRefreshMessage(
            "Consulta concluída. Os dados foram atualizados.",
          );
        }
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Não foi possível obter a localização.";

        setError(message);

        if (manual) {
          setRefreshMessage(
            "A atualização falhou. Consulta a mensagem de erro.",
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [vehicleId],
  );

  useEffect(() => {
    setLoading(true);
    setLocation(null);
    setError("");
    setRefreshMessage("");
    setLastCheckedAt(null);

    void loadLocation();

    const intervalId = window.setInterval(() => {
      void loadLocation();
    }, 15000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [loadLocation]);

  useEffect(() => {
    const clockIntervalId = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => {
      window.clearInterval(clockIntervalId);
    };
  }, []);

  const status = location
    ? getLocationStatus(location, now)
    : null;

  const statusLabel =
    status === "recent"
      ? "Localização recente"
      : status === "stale"
        ? "Localização desatualizada"
        : status === "invalid"
          ? "Dados de localização inválidos"
          : "Sem localização";

  return (
    <section className="vehicle-location-section">
      <div className="vehicle-location-heading">
        <div>
          <h2>Localização do veículo</h2>
          <p>
            Última posição registada pelo sistema SentriX.
          </p>
        </div>

        <button
          type="button"
          className="location-refresh-button"
          onClick={() => void loadLocation(true)}
          disabled={loading || refreshing}
          aria-label="Atualizar localização do veículo"
        >
          {refreshing
            ? "A consultar..."
            : loading
              ? "A carregar..."
              : "Atualizar"}
        </button>
      </div>

      {refreshMessage && (
        <div
          className={`location-refresh-feedback ${
            error
              ? "location-refresh-error"
              : "location-refresh-success"
          }`}
          role="status"
          aria-live="polite"
        >
          {refreshMessage}
        </div>
      )}

      {location && status && (
        <div
          className={`location-status location-status-${status}`}
          role="status"
        >
          <span className="location-status-indicator" />
          <div>
            <strong>{statusLabel}</strong>
            <p>
              Registada: {formatTimeAgo(location.createdAt, now)}
            </p>
          </div>
        </div>
      )}

      {loading && !location && !error && (
        <div className="location-message">
          A carregar a localização...
        </div>
      )}

      {error && (
        <div className="location-message location-error">
          <h3>Não foi possível atualizar</h3>
          <p>{error}</p>

          {location && (
            <p>
              A última posição recebida continua disponível,
              mas pode já não representar a posição atual.
            </p>
          )}

          <button
            type="button"
            className="location-retry-button"
            onClick={() => void loadLocation(true)}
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
            Ainda não existe uma posição guardada para este
            veículo. Quando o dispositivo enviar a primeira
            localização, esta será apresentada aqui.
          </p>
        </div>
      )}

      {location && status !== "invalid" && (
        <>
          <div className="vehicle-map-wrapper">
            <MapContainer
              key={vehicleId}
              center={[location.latitude, location.longitude]}
              zoom={15}
              scrollWheelZoom
              className="vehicle-location-map"
            >
              <MapCenterUpdater
                latitude={location.latitude}
                longitude={location.longitude}
              />

              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />

              <CircleMarker
                center={[location.latitude, location.longitude]}
                radius={9}
                pathOptions={{
                  color: "#ffffff",
                  weight: 3,
                  fillColor: "#1769ff",
                  fillOpacity: 1,
                }}
              >
                <Popup>
                  <strong>Última posição registada</strong>
                  <br />
                  Latitude: {location.latitude}
                  <br />
                  Longitude: {location.longitude}
                  <br />
                  Data: {formatDate(location.createdAt)}
                </Popup>
              </CircleMarker>
            </MapContainer>
          </div>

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
                {location.accuracy != null
                  ? `${location.accuracy} m`
                  : "Não disponível"}
              </strong>
            </div>

            <div className="location-data-item">
              <span>Velocidade reportada</span>
              <strong>
                {location.speed != null
                  ? `${location.speed}`
                  : "Não disponível"}
              </strong>
            </div>

            <div className="location-data-item">
              <span>Orientação</span>
              <strong>
                {location.heading != null
                  ? `${location.heading}°`
                  : "Não disponível"}
              </strong>
            </div>

            <div className="location-data-item location-data-updated">
              <span>Data e hora do registo</span>
              <strong>{formatDate(location.createdAt)}</strong>
            </div>

            <div className="location-data-item location-data-updated">
              <span>Última consulta ao servidor</span>
              <strong>
                {lastCheckedAt != null
                  ? formatTimeAgo(
                      new Date(lastCheckedAt).toISOString(),
                      now,
                    )
                  : "Ainda não consultado"}
              </strong>
            </div>
          </div>

          <div className="location-disclaimer">
            <strong>Importante:</strong> a aplicação consulta
            a API automaticamente a cada 15 segundos. O botão
            Atualizar permite fazer uma consulta manual. Nenhum
            destes pedidos garante que a posição física seja
            atualizada nesse intervalo.
          </div>

          <div className="location-test-notice">
            <strong>Estado da integração GPS</strong>
            <p>
              A integração com o hardware GPS ainda está
              pendente. Até essa integração ser concluída,
              as coordenadas podem ser dados de teste enviados
              manualmente para a API. Uma posição recente na
              base de dados não confirma, por si só, a posição
              real do veículo.
            </p>
          </div>
        </>
      )}

      {status === "invalid" && (
        <div className="location-message location-error">
          <h3>Dados de localização inválidos</h3>
          <p>
            A posição recebida tem coordenadas ou uma data
            inválidas. Verifica os dados enviados para a API.
          </p>
        </div>
      )}
    </section>
  );
}

export default VehicleLocationMap;
