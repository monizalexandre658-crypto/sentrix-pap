import { lazy, Suspense, useCallback, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { resolveVehicleColor } from "../../lib/vehicleColor";
import { resolveVehicleModel } from "../../lib/vehicleModel";
import type { VehicleAnchor, VehicleAnchorPoint } from "../vehicle/Vehicle3DViewer";
import "./xray-car.css";

const Vehicle3DViewer = lazy(() => import("../vehicle/Vehicle3DViewer"));

// Carro em transparência com linhas das etiquetas até às peças. É o mesmo modelo 3D do painel do veículo, parado.
// Coordenadas no espaço 1100 × 800.
export type XraySpot = "device" | "power" | "radar" | "relay";
export type XraySpots = Record<XraySpot, [number, number]>;

export interface XrayPart {
  id: XraySpot;
  label: string;
  /** Centro da etiqueta. */
  at: [number, number];
}

/** O carro a desenhar; sem marca nem modelo, uma berlina genérica. */
export interface XrayVehicle {
  brand?: string | null;
  model?: string | null;
  year?: number | string | null;
  color?: string | null;
}

// Posições na imagem de reserva (sem WebGL); com o 3D, vêm do próprio modelo.
const IMAGE_SPOTS: XraySpots = { device: [421, 350], power: [290, 387], radar: [556, 248], relay: [407, 483] };
const ANCHORS: VehicleAnchor[] = (["device", "power", "radar", "relay"] as const).map((part) => ({ id: part, at: [0, 0, 0], part }));

interface XrayCarProps {
  label: string;
  vehicle?: XrayVehicle;
  parts: XrayPart[];
  selected?: string | null;
  onSelect?: (id: XraySpot) => void;
  /** Desenho extra por cima do carro, com a posição de cada peça. */
  children?: (spots: XraySpots) => ReactNode;
}

const pct = (value: number, total: number) => `${(value / total) * 100}%`;

// Sai a direito da etiqueta e dobra até à peça, como nos desenhos técnicos.
function leader(at: [number, number], to: [number, number]): string {
  const down = to[1] > at[1] ? 1 : -1;
  const elbow = at[1] + down * Math.min(95, Math.abs(to[1] - at[1]) / 2);
  return `M${at[0]} ${at[1]}V${elbow}L${to[0]} ${to[1]}`;
}

export default function XrayCar({ label, vehicle, parts, selected = null, onSelect, children }: XrayCarProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<XraySpots | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const handleUnavailable = useCallback(() => setUnavailable(true), []);

  const handleAnchors = useCallback((points: VehicleAnchorPoint[]) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const next = {} as XraySpots;
    for (const { id, x, y } of points) {
      next[id as XraySpot] = [Math.round(((x - rect.left) / rect.width) * 1100), Math.round(((y - rect.top) / rect.height) * 800)];
    }
    // Só volta a desenhar quando o carro mexeu mesmo.
    setLive((old) => (old && points.every(({ id }) => old[id as XraySpot].every((v, i) => v === next[id as XraySpot][i])) ? old : next));
  }, []);

  const info = resolveVehicleModel(vehicle?.brand ?? "", vehicle?.model ?? "", vehicle?.year ?? null);
  const spots = unavailable ? IMAGE_SPOTS : live;
  const focus = spots && parts.find((part) => part.id === selected);
  const focusStyle = focus && spots ? ({ "--x": pct(spots[focus.id][0], 1100), "--y": pct(spots[focus.id][1], 800) } as CSSProperties) : undefined;

  return (
    <div className="xc-stage" role="group" aria-label={label} ref={stageRef}>
      {/* Peça escolhida: o resto do carro esbate-se e ela fica nítida. */}
      <div className={`xc-car${unavailable ? " xc-car-image" : ""}`} data-focus={focus ? "" : undefined} style={focusStyle}>
        {!unavailable && (
          <Suspense fallback={null}>
            <Vehicle3DViewer
              modelUrl={info.url}
              shape={info.shape}
              label={info.label}
              color={resolveVehicleColor(vehicle?.color)}
              xray
              still
              onUnavailable={handleUnavailable}
              anchors={ANCHORS}
              onAnchors={handleAnchors}
            />
          </Suspense>
        )}
      </div>
      {spots && (
        <svg className="xc-lines" viewBox="0 0 1100 800" aria-hidden="true">
          {parts.map((part, index) => {
            const [x, y] = spots[part.id];
            return (
              <g key={part.id} className="xc-part" data-on={selected === part.id ? "" : undefined} style={{ "--i": index } as CSSProperties}>
                <path d={leader(part.at, spots[part.id])} pathLength={1} />
                <circle className="xc-pulse" cx={x} cy={y} r="22" />
                <circle className="xc-ring" cx={x} cy={y} r="22" />
                <circle className="xc-dot" cx={x} cy={y} r="8" />
              </g>
            );
          })}
          {children?.(spots)}
        </svg>
      )}
      {parts.map((part) => {
        const style = { left: pct(part.at[0], 1100), top: pct(part.at[1], 800) };
        return onSelect ? (
          <button key={part.id} type="button" className="xc-label" style={style} aria-pressed={selected === part.id} onClick={() => onSelect(part.id)}>
            {part.label}
          </button>
        ) : (
          <span key={part.id} className="xc-label" style={style}>{part.label}</span>
        );
      })}
    </div>
  );
}
