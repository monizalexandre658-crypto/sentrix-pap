import { useCallback, useEffect, useState } from "react";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { getVehicleEvents } from "../../services/vehicles";
import {
  EVENT_SOURCE_LABELS,
  formatDateTime,
  getEventLabel,
} from "../../lib/eventLabels";
import type { VehicleEvent } from "../../types/vehicle";
import Skeleton from "../common/Skeleton";

const VISIBLE_EVENTS = 50;
const EVENTS_POLL_MS = 15_000;

interface EventsPanelProps {
  vehicleId: number;
  refreshKey: number;
  isSimulated: boolean;
}

export default function EventsPanel({ vehicleId, refreshKey, isSimulated }: EventsPanelProps) {
  const [events, setEvents] = useState<VehicleEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setEvents(await getVehicleEvents(vehicleId, VISIBLE_EVENTS));
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível carregar o histórico.");
    } finally {
      setLoading(false);
    }
  }, [vehicleId]);

  useEffect(() => {
    setLoading(true);
    setEvents([]);
    void load();
  }, [load, refreshKey]);

  useVisiblePolling(load, EVENTS_POLL_MS);

  return (
    <div className="tx-events">
      {loading && <Skeleton count={4} label="A carregar eventos…" />}
      {!loading && error && <p className="cc-error-text" role="alert">{error}</p>}
      {!loading && !error && events.length === 0 && <p className="cc-muted">Ainda não há eventos registados.</p>}

      {events.length > 0 && (
        <ul className="cc-events">
          {events.map((event) => (
            <li key={event.id} className={event.type === "THEFT_BUTTON" ? "cc-event cc-event-alert" : "cc-event"}>
              <span className="cc-event-type">{getEventLabel(event.type)}</span>
              <span className="cc-event-meta">
                {formatDateTime(event.occurredAt)} · {EVENT_SOURCE_LABELS[event.source] ?? event.source}
                {isSimulated && event.source === "DEVICE" && " · simulação"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
