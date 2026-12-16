export type LocationStateKind = "unavailable" | "invalid" | "recent" | "stale";

export interface LocationLike {
  latitude: number;
  longitude: number;
  measuredAt: string;
}

export const DEFAULT_RECENT_MS = 2 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

export function hasValidCoordinates(location: { latitude: number; longitude: number }): boolean {
  return (
    Number.isFinite(location.latitude) &&
    Number.isFinite(location.longitude) &&
    location.latitude >= -90 &&
    location.latitude <= 90 &&
    location.longitude >= -180 &&
    location.longitude <= 180
  );
}

export function getLocationState(
  location: LocationLike | null,
  serverNowMs: number,
  recentThresholdMs: number = DEFAULT_RECENT_MS,
): LocationStateKind {
  if (!location) return "unavailable";

  const measuredMs = new Date(location.measuredAt).getTime();

  if (
    !hasValidCoordinates(location) ||
    !Number.isFinite(measuredMs) ||
    measuredMs - serverNowMs > FUTURE_TOLERANCE_MS
  ) {
    return "invalid";
  }

  return serverNowMs - measuredMs <= recentThresholdMs ? "recent" : "stale";
}

export function formatAge(fromIso: string, serverNowMs: number): string {
  const seconds = Math.floor((serverNowMs - new Date(fromIso).getTime()) / 1000);

  if (!Number.isFinite(seconds)) return "em data desconhecida";
  if (seconds < 5) return "há poucos segundos";
  if (seconds < 60) return `há ${seconds} segundos`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `há ${minutes} ${minutes === 1 ? "minuto" : "minutos"}`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} ${hours === 1 ? "hora" : "horas"}`;

  const days = Math.floor(hours / 24);
  return `há ${days} ${days === 1 ? "dia" : "dias"}`;
}

// A posição apresentada só avança: uma resposta antiga ou inválida não apaga a melhor posição conhecida.
export function pickLatestLocation<T extends LocationLike>(
  current: T | null,
  incoming: T | null,
  serverNowMs: number,
): T | null {
  if (!incoming || !current) return incoming;

  const incomingInvalid = getLocationState(incoming, serverNowMs) === "invalid";
  const currentInvalid = getLocationState(current, serverNowMs) === "invalid";

  if (incomingInvalid) return currentInvalid ? incoming : current;
  if (currentInvalid) return incoming;

  return new Date(incoming.measuredAt).getTime() < new Date(current.measuredAt).getTime() ? current : incoming;
}

export type LocationStatusKind = "loading" | "recent" | "stale" | "unavailable" | "invalid" | "error";

export interface LocationStatusText {
  kind: LocationStatusKind;
  title: string;
  detail: string;
}

export function describeLocationStatus({
  location,
  state,
  loading,
  hasError,
  now,
}: {
  location: (LocationLike & { delayedSync?: boolean; source?: string }) | null;
  state: LocationStateKind;
  loading: boolean;
  hasError: boolean;
  now: number;
}): LocationStatusText {
  const hasPosition = location !== null && state !== "invalid";

  if (loading && !location) {
    return { kind: "loading", title: "A carregar a localização", detail: "A consultar a última posição do veículo." };
  }

  if (hasError) {
    return {
      kind: "error",
      title: "Erro de comunicação",
      detail: hasPosition
        ? `Sem ligação ao servidor. A posição no mapa foi medida ${formatAge(location.measuredAt, now)} e pode não ser a atual.`
        : "Sem ligação ao servidor. O SentriX volta a tentar automaticamente.",
    };
  }

  if (state === "invalid") {
    return {
      kind: "invalid",
      title: "Dados de localização inválidos",
      detail: "A posição recebida tem dados errados e não é mostrada no mapa.",
    };
  }

  if (!hasPosition) {
    return {
      kind: "unavailable",
      title: "Sem localização disponível",
      detail: "",
    };
  }

  const notes = [
    location.delayedSync ? "recebida com atraso" : null,
    location.source === "MANUAL" ? "inserida manualmente, não vem do dispositivo" : null,
  ].filter(Boolean);
  const suffix = notes.length > 0 ? ` · ${notes.join(" · ")}` : "";

  if (state === "recent") {
    return { kind: "recent", title: "Localização atualizada", detail: `Medida ${formatAge(location.measuredAt, now)}${suffix}` };
  }

  return {
    kind: "stale",
    title: "Localização desatualizada",
    detail: `Última posição conhecida, medida ${formatAge(location.measuredAt, now)}${suffix}. Pode não ser a posição atual.`,
  };
}
