import { lazy, Suspense, useCallback, useRef, useState } from "react";
import { getCommStatus, getGnssStatus, getImmobilizerStatus, type StatusBadge } from "../../lib/deviceStatus";
import { resolveVehicleColor } from "../../lib/vehicleColor";
import { resolveVehicleModel } from "../../lib/vehicleModel";
import type { TrustState, Vehicle, VehicleDevice } from "../../types/vehicle";
import BrandLogo from "./BrandLogo";
import VehicleInfoPanel from "./VehicleInfoPanel";
import type { VehicleAnchor, VehicleAnchorPoint } from "./Vehicle3DViewer";

const Vehicle3DViewer = lazy(() => import("./Vehicle3DViewer"));

export const TRUST_BADGES: Record<TrustState, StatusBadge> = {
  NORMAL: { label: "Normal", className: "security-ok" },
  SUSPEITO: { label: "Suspeito", className: "security-warn" },
  CRITICO: { label: "Crítico", className: "security-alert" },
  ROUBO_PROVAVEL: { label: "Roubo provável", className: "security-critical" },
};

// Alternativa estática: usada enquanto o 3D carrega, sem WebGL e quando o utilizador oculta o 3D.
export function StaticVehicle({ color }: { color: string }) {
  return (
    <svg className="cc-vehicle-static" viewBox="0 0 320 150" role="img" aria-label="Ilustração genérica de um automóvel">
      <defs>
        <linearGradient id="cc-body-shine" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.28" />
          <stop offset="0.55" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="1" stopColor="#000000" stopOpacity="0.3" />
        </linearGradient>
      </defs>
      <ellipse cx="160" cy="130" rx="136" ry="9" fill="#1e6bff" opacity="0.28" />
      <path
        d="M24 104c0-14 8-23 24-26l36-7 34-27c6-5 13-7 21-7h53c9 0 17 3 24 9l29 25 34 6c14 3 21 12 21 25v12c0 5-3 8-8 8H32c-5 0-8-3-8-8z"
        fill={color}
      />
      <path
        d="M24 104c0-14 8-23 24-26l36-7 34-27c6-5 13-7 21-7h53c9 0 17 3 24 9l29 25 34 6c14 3 21 12 21 25v12c0 5-3 8-8 8H32c-5 0-8-3-8-8z"
        fill="url(#cc-body-shine)"
      />
      <path d="M102 71l26-22c4-3 8-5 13-5h17v27zM168 44h24c6 0 11 2 16 6l24 21h-64z" fill="#0b1626" opacity="0.88" />
      <circle cx="84" cy="118" r="20" fill="#0a0f1c" />
      <circle cx="84" cy="118" r="9" fill="#8a94a6" />
      <circle cx="238" cy="118" r="20" fill="#0a0f1c" />
      <circle cx="238" cy="118" r="9" fill="#8a94a6" />
      <rect x="284" y="88" width="10" height="6" rx="2" fill="#dff3ff" />
      <rect x="27" y="90" width="8" height="6" rx="2" fill="#ff5a6a" />
    </svg>
  );
}

// Cada etiqueta liga-se à parte do carro a que diz respeito (as linhas acompanham o carro quando roda):
// o GNSS ao tejadilho, por onde a antena vê o céu; a Comunicação ao habitáculo, onde o dispositivo fica
// instalado; a Confiança ao carro como um todo. Frações do tamanho do modelo, a partir do centro.
// Pontos fora do eixo central, para que as linhas se mexam com o carro quando roda (e se veja que estão presas a ele).
const ANCHORS: VehicleAnchor[] = [
  { id: "a", at: [0.08, 0.14, 0], part: "device" },
  { id: "b", at: [-0.12, 0.5, 0] },
  { id: "c", at: [0, -0.2, 0] },
];

function Callout({ title, badge, position, calloutRef }: { title: string; badge: StatusBadge; position: string; calloutRef?: (el: HTMLDivElement | null) => void }) {
  return (
    <div ref={calloutRef} className={`tx-callout tx-callout-${position} ${badge.className}`} title={badge.note}>
      <span className="tx-callout-title">{title}</span>
      <strong className="tx-callout-value">{badge.label}</strong>
    </div>
  );
}

// Cadeado na base do carro: só aparece quando o dono pediu algo ao imobilizador (ou há uma falha),
// para que um carro com o arranque livre não tenha um símbolo a mais. A argola fecha quando o bloqueio
// fica ligado e abre-se enquanto o desbloqueio está pedido; tracejado enquanto espera pelo dispositivo.
const LOCK_SHOWN = new Set(["LOCK_PENDING", "LOCKED", "UNLOCK_PENDING", "FAULT"]);

function StartLockBadge({ state }: { state?: string | null }) {
  if (!state || !LOCK_SHOWN.has(state)) return null;
  const status = getImmobilizerStatus(state);
  const open = state === "UNLOCK_PENDING";
  return (
    <div className={`tx-startlock ${status.className}`} data-state={state} title={status.note}>
      <svg viewBox="0 0 16 18" width="14" height="16" aria-hidden="true">
        <path className="tx-startlock-shackle" d="M4.5 8V5.5a3.5 3.5 0 0 1 7 0V8" data-open={open ? "" : undefined} />
        <rect x="2" y="8" width="12" height="9" rx="2.2" />
      </svg>
      <span>{status.label}</span>
    </div>
  );
}

interface VehicleViewerPanelProps {
  vehicle: Vehicle;
  device: Pick<VehicleDevice, "lastContactAt" | "lastGnssAt"> | null;
  show3d: boolean;
  onVehicleChanged: () => void;
}

export default function VehicleViewerPanel({ vehicle, device, show3d, onVehicleChanged }: VehicleViewerPanelProps) {
  const [unavailable, setUnavailable] = useState(false);
  const handleUnavailable = useCallback(() => setUnavailable(true), []);
  const stageRef = useRef<HTMLDivElement>(null);
  const leadersRef = useRef<SVGSVGElement>(null);
  const callouts = useRef<Record<string, HTMLDivElement | null>>({});

  // Desenha as linhas diretamente no SVG (sem estado do React), porque mudam a cada imagem do 3D.
  const handleAnchors = useCallback((points: VehicleAnchorPoint[]) => {
    const stage = stageRef.current;
    const svg = leadersRef.current;
    if (!stage || !svg) return;
    const s = stage.getBoundingClientRect();
    for (const point of points) {
      const callout = callouts.current[point.id];
      const path = svg.querySelector<SVGPathElement>(`path[data-id="${point.id}"]`);
      const dot = svg.querySelector<SVGCircleElement>(`circle[data-id="${point.id}"]`);
      if (!callout || !path || !dot) continue;
      const r = callout.getBoundingClientRect();
      const startX = (point.id === "a" ? r.left + 6 : point.id === "c" ? r.right - 6 : r.left + r.width / 2) - s.left;
      const startY = r.bottom + 5 - s.top;
      const x = point.x - s.left;
      const y = point.y - s.top;
      // Desce a direito a partir da etiqueta e depois segue em linha reta até à parte do carro
      // (sem passar abaixo do ponto, quando a parte fica logo por baixo da etiqueta).
      const elbowY = Math.min(startY + 14, Math.max(startY, y));
      path.setAttribute("d", `M${startX.toFixed(1)} ${startY.toFixed(1)}V${elbowY.toFixed(1)}L${x.toFixed(1)} ${y.toFixed(1)}`);
      dot.setAttribute("cx", x.toFixed(1));
      dot.setAttribute("cy", y.toFixed(1));
    }
    if (!svg.hasAttribute("data-on")) svg.setAttribute("data-on", "");
  }, []);
  const leadersVisible = show3d && !unavailable;

  const color = resolveVehicleColor(vehicle.color);
  const vehicleModel = resolveVehicleModel(vehicle.brand, vehicle.model, vehicle.year);
  const trust = vehicle.trustState
    ? TRUST_BADGES[vehicle.trustState]
    : { label: "Desconhecido", className: "security-unknown" };
  const details = [vehicle.year, vehicle.color].filter(Boolean).join(" · ");

  return (
    <div className="tx-vehicle">
      <div className="tx-stage" data-radar-anchor ref={stageRef}>
        <Callout title="Comunicação" badge={getCommStatus(device?.lastContactAt)} position="a" calloutRef={(el) => { callouts.current.a = el; }} />
        <Callout title="GNSS" badge={getGnssStatus(device?.lastGnssAt, device?.lastContactAt)} position="b" calloutRef={(el) => { callouts.current.b = el; }} />
        <Callout title="Confiança" badge={trust} position="c" calloutRef={(el) => { callouts.current.c = el; }} />
        {leadersVisible && (
          <svg className="tx-leaders" ref={leadersRef} aria-hidden="true">
            <path data-id="a" className={getCommStatus(device?.lastContactAt).className} />
            <path data-id="b" className={getGnssStatus(device?.lastGnssAt, device?.lastContactAt).className} />
            <path data-id="c" className={trust.className} />
            <circle data-id="a" r="2.5" />
            <circle data-id="b" r="2.5" />
            <circle data-id="c" r="2.5" className={trust.className} />
          </svg>
        )}

        <div className="tx-car">
          {show3d && !unavailable ? (
            <Suspense fallback={<StaticVehicle color={color} />}>
              <Vehicle3DViewer modelUrl={vehicleModel.url} shape={vehicleModel.shape} label={vehicleModel.label} color={color} xray onUnavailable={handleUnavailable} anchors={ANCHORS} onAnchors={handleAnchors} />
            </Suspense>
          ) : (
            <StaticVehicle color={color} />
          )}
        </div>

        <StartLockBadge state={vehicle.immobilizerState} />

        <p className="tx-model-note">
          {unavailable || !show3d ? "Ilustração genérica: representa a cor, não o veículo real." : vehicleModel.note}
        </p>
      </div>

      <div className="tx-identity">
        <div className="tx-identity-main">
          <span className="tx-identity-brand">{vehicle.brand}</span>
          <BrandLogo brand={vehicle.brand} />
          <h1 className="tx-identity-name">{vehicle.nickname || vehicle.model}</h1>
          {(vehicle.nickname || details) && (
            <span className="tx-identity-sub">
              {[vehicle.nickname ? vehicle.model : null, details || null].filter(Boolean).join(" · ")}
            </span>
          )}
        </div>
        <div className="tx-identity-side">
          <strong className="cc-plate">{vehicle.plate}</strong>
        </div>
      </div>

      <VehicleInfoPanel vehicle={vehicle} device={device} onVehicleChanged={onVehicleChanged} />
    </div>
  );
}
