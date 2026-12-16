export interface HistoryPoint {
  latitude: number;
  longitude: number;
  measuredAt: string;
  source?: string;
}

export interface HistoryTrip {
  type: "trip";
  points: HistoryPoint[];
  startedAt: string;
  endedAt: string;
  durationMs: number;
  distanceKm: number;
  hasGaps: boolean;
}

export interface HistoryStop {
  type: "stop";
  latitude: number;
  longitude: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
}

export type HistorySegment = HistoryTrip | HistoryStop;

// Considera-se paragem ficar 5 minutos num raio de 100 m, que absorve a imprecisão normal do GNSS.
const STOP_RADIUS_KM = 0.1;
const STOP_MIN_MS = 5 * 60 * 1000;
const GAP_MS = 10 * 60 * 1000;

const timeOf = (point: HistoryPoint) => new Date(point.measuredAt).getTime();

export function distanceBetweenKm(a: HistoryPoint, b: HistoryPoint): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function toTrip(points: HistoryPoint[]): HistoryTrip {
  let distanceKm = 0;
  let hasGaps = false;
  for (let index = 1; index < points.length; index++) {
    distanceKm += distanceBetweenKm(points[index - 1], points[index]);
    if (timeOf(points[index]) - timeOf(points[index - 1]) >= GAP_MS) hasGaps = true;
  }
  const first = points[0];
  const last = points[points.length - 1];
  return {
    type: "trip",
    points,
    startedAt: first.measuredAt,
    endedAt: last.measuredAt,
    durationMs: timeOf(last) - timeOf(first),
    distanceKm: Math.round(distanceKm * 10) / 10,
    hasGaps,
  };
}

// Só usa posições do dispositivo, por ordem de medição: uma posição inserida à mão não é um percurso real.
export function usableHistoryPoints(points: HistoryPoint[]): HistoryPoint[] {
  return points
    .filter((point) => point.source !== "MANUAL" && Number.isFinite(timeOf(point)))
    .sort((a, b) => timeOf(a) - timeOf(b));
}

export function buildHistorySegments(input: HistoryPoint[]): HistorySegment[] {
  const points = usableHistoryPoints(input);
  const segments: HistorySegment[] = [];
  let trip: HistoryPoint[] = [];

  function closeTrip() {
    if (trip.length >= 2) segments.push(toTrip(trip));
    trip = [];
  }

  let index = 0;
  while (index < points.length) {
    let end = index;
    while (end + 1 < points.length && distanceBetweenKm(points[index], points[end + 1]) <= STOP_RADIUS_KM) end++;

    const durationMs = timeOf(points[end]) - timeOf(points[index]);

    if (durationMs >= STOP_MIN_MS) {
      // O percurso termina onde a paragem começa, e o seguinte arranca onde ela acaba.
      trip.push(points[index]);
      closeTrip();
      segments.push({
        type: "stop",
        latitude: points[index].latitude,
        longitude: points[index].longitude,
        startedAt: points[index].measuredAt,
        endedAt: points[end].measuredAt,
        durationMs,
      });
      trip = [points[end]];
      index = end + 1;
    } else {
      trip.push(points[index]);
      index++;
    }
  }

  closeTrip();
  return segments;
}

export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export interface HistoryRange {
  from: Date;
  to: Date;
}

export function dayRange(day: Date): HistoryRange {
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const to = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  return { from, to };
}

export function lastDaysRange(days: number, now: Date): HistoryRange {
  const today = dayRange(now);
  return { from: new Date(today.from.getFullYear(), today.from.getMonth(), today.from.getDate() - (days - 1)), to: today.to };
}
