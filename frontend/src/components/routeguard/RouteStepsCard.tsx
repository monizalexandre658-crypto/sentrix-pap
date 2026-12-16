import { useState } from "react";
import { formatRouteDistance, formatRouteDuration, type RouteOption } from "../../lib/routeGuard";

// Setas das manobras (viewBox 0 0 24 24, traço). Iguais em espírito às de qualquer navegação:
// quem segue um percurso precisa de ver o mapa e o passo seguinte ao mesmo tempo.
const ARROWS: Record<string, string> = {
  left: "M15 19V11a3 3 0 0 0-3-3H6M9 5L6 8l3 3",
  right: "M9 19V11a3 3 0 0 1 3-3h6M15 5l3 3-3 3",
  sharp_left: "M16 19V9L7 16M7 11v5h5",
  sharp_right: "M8 19V9l9 7M17 11v5h-5",
  slight_left: "M14 19v-6L8 6M8 11V6h5",
  slight_right: "M10 19v-6l6-7M16 11V6h-5",
  keep_left: "M14 19v-6L8 6M8 11V6h5",
  keep_right: "M10 19v-6l6-7M16 11V6h-5",
  straight: "M12 19V5M8 9l4-4 4 4",
  u_turn: "M8 19V9a4 4 0 0 1 8 0v4M13 10l3 3 3-3",
  enter_roundabout: "M12 19v-4M12 15a4 4 0 1 1 3.5-6M15.5 5v4h-4",
  exit_roundabout: "M12 19v-4M12 15a4 4 0 1 1 3.5-6M15.5 5v4h-4",
  depart: "M12 19V7M8 11l4-4 4 4M7 19h10",
  arrive: "M12 3a5 5 0 0 1 5 5c0 4-5 10-5 10S7 12 7 8a5 5 0 0 1 5-5zM12 9.5v.01",
  other: "M12 19V5M8 9l4-4 4 4",
};

interface RouteStepsCardProps {
  route: RouteOption;
  vehicleOnRoute: string | null;
  onDetails: () => void;
  onClear: () => void;
}

/** Cartão do percurso sobre o mapa: o total, um passo de cada vez (‹ ›) e as ações. */
export default function RouteStepsCard({ route, vehicleOnRoute, onDetails, onClear }: RouteStepsCardProps) {
  const steps = route.instructions;
  const [index, setIndex] = useState(0);
  const current = steps[Math.min(index, Math.max(steps.length - 1, 0))];

  return (
    <div className="rg-map-info rg-nav" role="status">
      <span>
        <strong>Percurso</strong> {formatRouteDuration(route.durationS)} · {formatRouteDistance(route.distanceM)}
      </span>
      {current && (
        <div className="rg-nav-step">
          <svg className="rg-nav-arrow" viewBox="0 0 24 24" aria-hidden="true">
            <path d={ARROWS[current.kind] ?? ARROWS.other} />
          </svg>
          <div className="rg-nav-text" key={index}>
            <strong>{current.text}</strong>
            {current.distanceM > 0 && <span>depois, {formatRouteDistance(current.distanceM)}</span>}
          </div>
          {steps.length > 1 && (
            <div className="rg-nav-stepper">
              <button type="button" aria-label="Passo anterior" disabled={index === 0} onClick={() => setIndex((i) => Math.max(0, i - 1))}>‹</button>
              <span aria-live="polite">{index + 1}/{steps.length}</span>
              <button type="button" aria-label="Passo seguinte" disabled={index >= steps.length - 1} onClick={() => setIndex((i) => Math.min(steps.length - 1, i + 1))}>›</button>
            </div>
          )}
        </div>
      )}
      {vehicleOnRoute && <span className="rg-map-info-vehicle">{vehicleOnRoute}</span>}
      <span className="rg-map-info-actions">
        <button type="button" className="cc-map-retry-link" onClick={onDetails}>Detalhes</button>
        <button type="button" className="cc-map-retry-link" onClick={onClear}>Limpar</button>
      </span>
    </div>
  );
}
