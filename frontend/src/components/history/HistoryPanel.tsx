import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDateTime } from "../../lib/eventLabels";
import {
  buildHistorySegments,
  dayRange,
  formatDuration,
  lastDaysRange,
  usableHistoryPoints,
  type HistoryPoint,
  type HistoryRange,
  type HistorySegment,
  type HistoryTrip,
} from "../../lib/locationHistory";
import { mapOverlay } from "../../lib/mapOverlay";
import { getLocationHistory } from "../../services/vehicles";
import Skeleton from "../common/Skeleton";

type RangeChoice = "today" | "yesterday" | "week" | "day";

const CHOICES: Array<[Exclude<RangeChoice, "day">, string]> = [
  ["today", "Hoje"],
  ["yesterday", "Ontem"],
  ["week", "7 dias"],
];

function inputDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function resolveRange(choice: RangeChoice, day: string): HistoryRange {
  const now = new Date();
  if (choice === "today") return dayRange(now);
  if (choice === "yesterday") return dayRange(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  if (choice === "week") return lastDaysRange(7, now);
  const [year, month, date] = day.split("-").map(Number);
  return dayRange(new Date(year, month - 1, date));
}

function segmentKey(segment: HistorySegment): string {
  return `${segment.type}-${segment.startedAt}`;
}

interface HistoryPanelProps {
  vehicleId: number;
}

function formatCoordinates(latitude: number, longitude: number): string {
  return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
}

export default function HistoryPanel({ vehicleId }: HistoryPanelProps) {
  const [choice, setChoice] = useState<RangeChoice>("today");
  const [today] = useState(() => inputDate(new Date()));
  const [day, setDay] = useState(today);
  const [points, setPoints] = useState<HistoryPoint[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError("");
    try {
      const result = await getLocationHistory(vehicleId, resolveRange(choice, day));
      if (requestId !== requestRef.current) return;
      setPoints(result.locations);
      setTruncated(result.truncated);
    } catch (err) {
      if (requestId !== requestRef.current) return;
      setPoints([]);
      setError(err instanceof Error ? err.message : "Não foi possível carregar o histórico.");
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [vehicleId, choice, day]);

  useEffect(() => {
    void load();
  }, [load]);

  const usable = useMemo(() => usableHistoryPoints(points), [points]);
  const segments = useMemo(() => buildHistorySegments(points), [points]);
  const ignored = points.length - usable.length;

  // O percurso escolhido desenha-se no mapa; ao abrir, mostra o mais recente (é o que se procura primeiro).
  const trips = useMemo(() => segments.filter((segment): segment is HistoryTrip => segment.type === "trip"), [segments]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const shownKey = selectedKey && trips.some((trip) => segmentKey(trip) === selectedKey)
    ? selectedKey
    : trips.length > 0 ? segmentKey(trips[trips.length - 1]) : null;

  useEffect(() => {
    const trip = trips.find((item) => segmentKey(item) === shownKey);
    if (!trip || trip.points.length < 2) {
      mapOverlay.showHistoryRoute(null);
      return;
    }
    const line = trip.points.map((point): [number, number] => [point.longitude, point.latitude]);
    mapOverlay.showHistoryRoute({ key: `history:${shownKey}`, selected: line, alternatives: [], origin: line[0], destination: line[line.length - 1] });
  }, [trips, shownKey]);

  // Ao fechar o Histórico, o mapa volta ao tempo real.
  useEffect(() => () => mapOverlay.showHistoryRoute(null), []);

  return (
    <div className="tx-history">
      <div className="tx-history-range" role="group" aria-label="Período do histórico">
        {CHOICES.map(([value, label]) => (
          <button type="button" key={value} aria-pressed={choice === value} onClick={() => setChoice(value)}>
            {label}
          </button>
        ))}
        <label className="tx-history-day">
          <span>Dia</span>
          <input
            type="date"
            value={day}
            max={today}
            onChange={(event) => {
              if (!event.target.value) return;
              setDay(event.target.value);
              setChoice("day");
            }}
          />
        </label>
      </div>

      {loading && <Skeleton count={3} label="A carregar o histórico…" />}

      {!loading && error && (
        <div className="cc-dialog-error" role="alert">
          <p>{error}</p>
          <button type="button" className="cc-button" onClick={() => void load()}>Tentar novamente</button>
        </div>
      )}

      {!loading && !error && usable.length === 0 && (
        <p className="cc-muted">Não há posições do dispositivo neste período.</p>
      )}

      {!loading && !error && usable.length > 0 && (
        <>
          {segments.length === 0 && (
            <p className="cc-muted">Só existe uma posição neste período, por isso não há um percurso para mostrar.</p>
          )}

          <ul className="tx-history-list">
            {segments.map((segment) => (
              <li key={segmentKey(segment)} data-kind={segment.type}>
                {segment.type === "trip" ? (
                  <button
                    type="button"
                    className="tx-history-trip"
                    aria-pressed={segmentKey(segment) === shownKey}
                    onClick={() => setSelectedKey(segmentKey(segment))}
                  >
                    <strong>Percurso</strong>
                    <span>{formatDateTime(segment.startedAt)}</span>
                    <span>
                      {segment.distanceKm.toLocaleString("pt-PT")} km · {formatDuration(segment.durationMs)}
                      {segment.hasGaps && " · com intervalos sem dados"}
                    </span>
                  </button>
                ) : (
                  <div className="tx-history-stop">
                    <strong>Paragem</strong>
                    <span>{formatDateTime(segment.startedAt)}</span>
                    <span>{formatDuration(segment.durationMs)}</span>
                    <span>{formatCoordinates(segment.latitude, segment.longitude)}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>

          <p className="cc-field-help">
            Percursos, paragens e distâncias são estimados a partir das posições recebidas.
            {truncated && " Este período tem mais posições do que as mostradas: escolha um período mais curto."}
            {ignored > 0 && ` Não incluímos ${ignored} ${ignored === 1 ? "posição inserida" : "posições inseridas"} manualmente.`}
          </p>
        </>
      )}
    </div>
  );
}
