import { useEffect, useState } from "react";
import { getLatestLocation } from "../../services/vehicles";

// Mini-mapa da última posição de cada veículo na lista, para quem tem vários carros ver onde está cada um
// sem os abrir. Usa os mesmos mosaicos do mapa alternativo (OpenStreetMap), escurecidos para o tema,
// com o carro ao centro. Sem posição, mostra só o fundo e "Sem posição".
const ZOOM = 15;
const TILE = 256;
const TILE_URL = "https://tile.openstreetmap.org";

function tileOf(lat: number, lon: number) {
  const n = 2 ** ZOOM;
  const x = ((lon + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return { x, y };
}

export default function VehicleMiniMap({ vehicleId }: { vehicleId: number }) {
  const [point, setPoint] = useState<{ latitude: number; longitude: number } | null | undefined>(undefined);

  useEffect(() => {
    let active = true;
    getLatestLocation(vehicleId)
      .then((r) => { if (active) setPoint(r.location ? { latitude: r.location.latitude, longitude: r.location.longitude } : null); })
      .catch(() => { if (active) setPoint(null); });
    return () => { active = false; };
  }, [vehicleId]);

  if (!point) {
    return <span className="vm-map vm-map-empty" aria-hidden="true">{point === null ? "Sem posição" : ""}</span>;
  }

  // Quatro mosaicos à volta do ponto (2×2), deslocados para o carro ficar no centro da miniatura.
  const { x, y } = tileOf(point.latitude, point.longitude);
  const left = Math.floor(x - 0.5);
  const top = Math.floor(y - 0.5);
  const offsetX = (x - left) * TILE;
  const offsetY = (y - top) * TILE;
  const tiles = [0, 1].flatMap((dy) => [0, 1].map((dx) => ({ dx, dy })));

  return (
    <span className="vm-map" aria-hidden="true">
      <span className="vm-tiles" style={{ left: `calc(50% - ${offsetX.toFixed(1)}px)`, top: `calc(50% - ${offsetY.toFixed(1)}px)` }}>
        {tiles.map(({ dx, dy }) => (
          <img
            key={`${dx}-${dy}`}
            src={`${TILE_URL}/${ZOOM}/${left + dx}/${top + dy}.png`}
            alt=""
            loading="lazy"
            draggable={false}
            style={{ left: dx * TILE, top: dy * TILE }}
          />
        ))}
      </span>
      <span className="vm-car" />
    </span>
  );
}
