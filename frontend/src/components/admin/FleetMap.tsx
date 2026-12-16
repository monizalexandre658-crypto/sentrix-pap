import { useEffect, useMemo, useRef } from "react";
import { CircleMarker, MapContainer, Popup, TileLayer, useMap } from "react-leaflet";
import { latLngBounds } from "leaflet";
import "leaflet/dist/leaflet.css";
import { DEFAULT_MAP_VIEW } from "../../lib/mapView";
import { formatAge } from "../../lib/locationStatus";
import { formatDate, type FleetVehicle } from "../../services/admin";
import { POSITION_LABEL, TRUST_LABEL } from "./fleetLabels";

// Mesmos tiles e atribuição do mapa do dono (política do OpenStreetMap). O tom escuro é só um filtro de CSS.
const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// A cor diz o estado de segurança; o preenchimento diz se a posição é de agora (cheio) ou antiga (vazio).
const TRUST_COLOR: Record<string, string> = {
  NORMAL: "#4f8df5", SUSPEITO: "#f2b43c", CRITICO: "#f0603f", ROUBO_PROVAVEL: "#ef4444",
};

function FitOnce({ points }: { points: [number, number][] }) {
  const map = useMap();
  const done = useRef(false);
  useEffect(() => {
    if (done.current || points.length === 0) return;
    done.current = true;
    if (points.length === 1) map.setView(points[0], 13, { animate: false });
    else map.fitBounds(latLngBounds(points), { padding: [40, 40], maxZoom: 14, animate: false });
  }, [map, points]);
  return null;
}

export default function FleetMap({ vehicles, serverTime, onSelect }: {
  vehicles: FleetVehicle[];
  serverTime: string;
  onSelect?: (v: FleetVehicle) => void;
}) {
  const located = useMemo(() => vehicles.filter((v) => v.location), [vehicles]);
  const points = useMemo(() => located.map((v) => [v.location!.latitude, v.location!.longitude] as [number, number]), [located]);
  const nowMs = new Date(serverTime).getTime();
  const [lng, lat] = DEFAULT_MAP_VIEW.center;

  // Os de maior risco ficam por cima.
  const ordered = [...located].sort((a, b) => Object.keys(TRUST_COLOR).indexOf(a.trustState) - Object.keys(TRUST_COLOR).indexOf(b.trustState));

  return (
    <div className="adm-map">
      <MapContainer center={[lat, lng]} zoom={6} minZoom={3} className="adm-map-canvas" attributionControl>
        <TileLayer url={TILE_URL} attribution={ATTRIBUTION} maxZoom={19} />
        <FitOnce points={points} />
        {ordered.map((v) => {
          const color = TRUST_COLOR[v.trustState] ?? TRUST_COLOR.NORMAL;
          const live = v.positionState === "REALTIME";
          const risky = v.trustState === "CRITICO" || v.trustState === "ROUBO_PROVAVEL";
          return (
            <CircleMarker
              key={v.id}
              center={[v.location!.latitude, v.location!.longitude]}
              radius={risky ? 10 : 8}
              pathOptions={{ color, weight: 2.5, fillColor: color, fillOpacity: live ? 0.9 : 0.15, dashArray: live ? undefined : "3 3" }}
              eventHandlers={onSelect ? { click: () => onSelect(v) } : undefined}
            >
              <Popup>
                <div className="adm-map-popup">
                  <strong>{v.plate}</strong>
                  <span>{v.brand} {v.model}</span>
                  <span>Dono: {v.owner.name}</span>
                  <span>Estado: {TRUST_LABEL[v.trustState] ?? v.trustState}</span>
                  <span>{POSITION_LABEL[v.positionState]} · {formatAge(v.location!.measuredAt, nowMs)}</span>
                  <span>Medida a {formatDate(v.location!.measuredAt)}</span>
                  {v.device && <span>Dispositivo {v.device.serial} · {v.device.online ? "ligado" : "sem contacto recente"}</span>}
                </div>
              </Popup>
            </CircleMarker>
          );
        })}
      </MapContainer>

      <ul className="adm-map-legend" aria-label="Legenda do mapa">
        <li><span className="adm-legend-dot adm-legend-live" />Tempo real</li>
        <li><span className="adm-legend-dot adm-legend-last" />Última posição</li>
        <li><span className="adm-legend-dot" style={{ background: TRUST_COLOR.SUSPEITO }} />Suspeito</li>
        <li><span className="adm-legend-dot" style={{ background: TRUST_COLOR.CRITICO }} />Crítico / roubo</li>
      </ul>

      {located.length === 0 && (
        <div className="adm-map-empty">Nenhum veículo enviou posição ainda.</div>
      )}
    </div>
  );
}
