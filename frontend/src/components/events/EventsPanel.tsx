import { useCallback, useEffect, useState } from "react";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { getVehicleEvents } from "../../services/vehicles";
import {
  EVENT_SOURCE_LABELS,
  formatDateTime,
  getEventLabel,
} from "../../lib/eventLabels";
import { getVerificationStatus } from "../../lib/deviceStatus";
import type { VehicleEvent } from "../../types/vehicle";
import { readArchived, setArchived } from "../../lib/archive";
import Skeleton from "../common/Skeleton";
import SwipeRow from "../common/SwipeRow";

const VISIBLE_EVENTS = 50;
const EVENTS_POLL_MS = 15_000;

interface EventsPanelProps {
  vehicleId: number;
  refreshKey: number;
  isSimulated: boolean;
  /** Estado e data da última comparação do documento (o painel do veículo só mostra o estado). */
  documentStatus?: string | null;
  documentDate?: string | null;
}

export default function EventsPanel({ vehicleId, refreshKey, isSimulated, documentStatus, documentDate }: EventsPanelProps) {
  const [events, setEvents] = useState<VehicleEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [archived, setArchivedIds] = useState(() => readArchived(vehicleId));
  const [showArchived, setShowArchived] = useState(false);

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
    setArchivedIds(readArchived(vehicleId));
    setShowArchived(false);
    void load();
  }, [load, refreshKey, vehicleId]);

  useVisiblePolling(load, EVENTS_POLL_MS);

  const hidden = new Set(archived);
  const archivedCount = events.filter((event) => hidden.has(event.id)).length;
  // Sem nada arquivado para ver, volta sozinho à lista.
  const inArchive = showArchived && archivedCount > 0;
  const shown = events.filter((event) => hidden.has(event.id) === inArchive);

  return (
    <div className="tx-events">
      {documentDate && !inArchive && (
        <div className="cc-event tx-event-document">
          <span className="cc-event-type">{getVerificationStatus(documentStatus).label}</span>
          <span className="cc-event-meta">{formatDateTime(documentDate)} · Documento do veículo</span>
        </div>
      )}
      {loading && <Skeleton count={4} label="A carregar eventos…" />}
      {!loading && error && <p className="cc-error-text" role="alert">{error}</p>}
      {!loading && !error && events.length === 0 && <p className="cc-muted">Ainda não há eventos registados.</p>}

      {archivedCount > 0 && (
        <button type="button" className="cc-button tx-archive-toggle" aria-pressed={inArchive} onClick={() => setShowArchived(!inArchive)}>
          {inArchive ? "Voltar aos eventos" : `Ver arquivados (${archivedCount})`}
        </button>
      )}
      {shown.length > 0 && (
        <>
          <p className="sw-tip">
            {inArchive ? "Arquivados só neste aparelho. Arraste para a esquerda para repor." : "Arraste um evento para a esquerda para o arquivar."}
          </p>
          <ul className="cc-events">
            {shown.map((event) => (
              <li key={event.id}>
                <SwipeRow
                  action={{
                    label: inArchive ? "Repor" : "Arquivar",
                    doneLabel: inArchive ? "Evento reposto" : "Evento arquivado",
                    icon: "archive",
                    tone: "archive",
                    run: () => setArchivedIds(setArchived(vehicleId, event.id, !inArchive)),
                  }}
                >
                  <div className={event.type === "THEFT_BUTTON" ? "cc-event cc-event-alert" : "cc-event"}>
                    <span className="cc-event-type">{getEventLabel(event.type)}</span>
                    <span className="cc-event-meta">
                      {formatDateTime(event.occurredAt)} · {EVENT_SOURCE_LABELS[event.source] ?? event.source}
                      {isSimulated && event.source === "DEVICE" && " · simulação"}
                    </span>
                  </div>
                </SwipeRow>
              </li>
            ))}
          </ul>
        </>
      )}
      {!loading && !error && events.length > 0 && shown.length === 0 && <p className="cc-muted">Todos os eventos estão arquivados.</p>}
    </div>
  );
}
