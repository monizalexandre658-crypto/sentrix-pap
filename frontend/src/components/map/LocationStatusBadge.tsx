import { useNow } from "../../hooks/useNow";
import { formatDateTime } from "../../lib/eventLabels";
import { describeLocationStatus, getLocationState } from "../../lib/locationStatus";
import type { VehicleLocation } from "../../types/vehicle";

interface LocationStatusBadgeProps {
  location: VehicleLocation | null;
  recentThresholdMs: number;
  clockOffsetMs: number;
  loading: boolean;
  hasError: boolean;
}

export default function LocationStatusBadge({
  location,
  recentThresholdMs,
  clockOffsetMs,
  loading,
  hasError,
}: LocationStatusBadgeProps) {
  const now = useNow() + clockOffsetMs;
  const state = getLocationState(location, now, recentThresholdMs);
  const status = describeLocationStatus({ location, state, loading, hasError, now });
  const showTimes = location !== null && state !== "invalid";

  return (
    <div className={`cc-location-status cc-location-${status.kind}`} role="status">
      <span className="cc-location-dot" aria-hidden="true" />
      <div className="cc-location-text">
        <strong>{status.title}</strong>
        {status.detail && <span>{status.detail}</span>}
        {showTimes && (
          <details className="cc-location-times">
            <summary>Ver horas</summary>
            <dl>
              <div>
                <dt>{location.measuredAtSource === "DEVICE" ? "Medida" : "Medida (hora do servidor)"}</dt>
                <dd>{formatDateTime(location.measuredAt)}</dd>
              </div>
              <div>
                <dt>Recebida</dt>
                <dd>{formatDateTime(location.receivedAt)}</dd>
              </div>
              <div>
                <dt>Guardada</dt>
                <dd>{formatDateTime(location.createdAt)}</dd>
              </div>
            </dl>
          </details>
        )}
      </div>
    </div>
  );
}
