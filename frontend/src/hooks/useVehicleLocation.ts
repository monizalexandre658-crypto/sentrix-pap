import { useCallback, useEffect, useRef, useState } from "react";
import { getLatestLocation } from "../services/vehicles";
import { DEFAULT_RECENT_MS, pickLatestLocation } from "../lib/locationStatus";
import type { VehicleLocation, VehicleLocationResponse } from "../types/vehicle";

const POLL_MS = 15_000;

// Aceita respostas de um backend ainda sem os novos campos temporais, sem assumir que uma posição é atual.
function normalize(raw: VehicleLocationResponse["location"]): VehicleLocation | null {
  if (!raw) return null;
  return {
    ...raw,
    measuredAt: raw.measuredAt ?? raw.createdAt,
    measuredAtSource: raw.measuredAtSource ?? "SERVER_RECEPTION",
    receivedAt: raw.receivedAt ?? raw.createdAt,
    source: raw.source ?? "DEVICE",
    delayedSync: raw.delayedSync ?? false,
  };
}

export interface VehicleLocationState {
  location: VehicleLocation | null;
  device: VehicleLocationResponse["device"];
  recentThresholdMs: number;
  /** Diferença entre o relógio do servidor e o do navegador. */
  clockOffsetMs: number;
  loading: boolean;
  refreshing: boolean;
  error: string;
  lastCheckedAt: number | null;
  refresh: () => Promise<void>;
}

export function useVehicleLocation(vehicleId: number | null): VehicleLocationState {
  const [location, setLocation] = useState<VehicleLocation | null>(null);
  const [device, setDevice] = useState<VehicleLocationResponse["device"]>(null);
  const [recentThresholdMs, setRecentThresholdMs] = useState(DEFAULT_RECENT_MS);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);

  const requestRef = useRef(0);

  const load = useCallback(async () => {
    if (vehicleId === null) return;
    const requestId = ++requestRef.current;

    try {
      const data = await getLatestLocation(vehicleId);
      if (requestId !== requestRef.current) return;

      // Em caso de falha mantém-se a última posição: a interface avisa que pode estar desatualizada.
      const incoming = normalize(data.location);
      const serverNow = data.serverTime ? new Date(data.serverTime).getTime() : Date.now();
      setLocation((current) => pickLatestLocation(current, incoming, serverNow));
      setDevice(data.device ?? null);
      if (data.recentThresholdMs) setRecentThresholdMs(data.recentThresholdMs);
      if (data.serverTime) setClockOffsetMs(new Date(data.serverTime).getTime() - Date.now());
      setLastCheckedAt(Date.now());
      setError("");
    } catch (err) {
      if (requestId !== requestRef.current) return;
      setError(err instanceof Error ? err.message : "Não foi possível obter a localização.");
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [vehicleId]);

  useEffect(() => {
    requestRef.current++;
    setLocation(null);
    setDevice(null);
    setError("");
    setLastCheckedAt(null);
    setLoading(vehicleId !== null);

    if (vehicleId === null) return;

    void load();

    const intervalId = window.setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);

    function handleVisibility() {
      if (!document.hidden) void load();
    }
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibility);
      requestRef.current++;
    };
  }, [vehicleId, load]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load();
  }, [load]);

  return {
    location,
    device,
    recentThresholdMs,
    clockOffsetMs,
    loading,
    refreshing,
    error,
    lastCheckedAt,
    refresh,
  };
}
