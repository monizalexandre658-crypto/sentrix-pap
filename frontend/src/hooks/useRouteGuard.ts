import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildMapRoute, type MapRoute, type RoutePoint, type RoutesResponse } from "../lib/routeGuard";
import { calculateRoutes } from "../services/routeguard";
import type { VehicleLocation } from "../types/vehicle";

export interface RouteGuardState {
  /** Posição do veículo como origem possível (null se não houver posição válida). */
  vehicleOrigin: RoutePoint | null;
  useVehicleOrigin: boolean;
  setUseVehicleOrigin: (value: boolean) => void;
  origin: RoutePoint | null;
  setOrigin: (point: RoutePoint | null) => void;
  destination: RoutePoint | null;
  setDestination: (point: RoutePoint | null) => void;
  avoidTolls: boolean;
  setAvoidTolls: (value: boolean) => void;
  result: RoutesResponse | null;
  selectedId: string | null;
  select: (id: string) => void;
  calculating: boolean;
  error: string;
  /** Origem efetivamente usada no cálculo (veículo ou morada). */
  effectiveOrigin: RoutePoint | null;
  canCalculate: boolean;
  calculate: (to?: RoutePoint) => Promise<void>;
  clear: () => void;
  mapRoute: MapRoute | null;
}

// O estado vive no Centro de Controlo: o percurso continua no mapa com o painel fechado.
export function useRouteGuard(vehicleId: number, location: VehicleLocation | null, locationValid: boolean): RouteGuardState {
  const [useVehicleOrigin, setUseVehicleOrigin] = useState(true);
  const [origin, setOrigin] = useState<RoutePoint | null>(null);
  const [destination, setDestination] = useState<RoutePoint | null>(null);
  const [avoidTolls, setAvoidTolls] = useState(false);
  const [result, setResult] = useState<RoutesResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [calculating, setCalculating] = useState(false);
  const [error, setError] = useState("");
  const [resultKey, setResultKey] = useState(0);
  const requestRef = useRef(0);

  // Outro veículo: começa do zero (o percurso era do veículo anterior).
  useEffect(() => {
    requestRef.current += 1;
    setUseVehicleOrigin(true);
    setOrigin(null);
    setDestination(null);
    setResult(null);
    setSelectedId(null);
    setCalculating(false);
    setError("");
  }, [vehicleId]);

  const vehicleOrigin = useMemo<RoutePoint | null>(() => {
    if (!location || !locationValid) return null;
    return {
      label: "Posição do veículo",
      detail: null,
      latitude: location.latitude,
      longitude: location.longitude,
      fromVehicle: true,
    };
  }, [location, locationValid]);

  const effectiveOrigin = useVehicleOrigin ? vehicleOrigin : origin;
  const canCalculate = Boolean(effectiveOrigin && destination) && !calculating;

  // to: destino escolhido agora (ex.: atalho "Casa"), sem esperar que o estado seja atualizado.
  const calculate = useCallback(async (to?: RoutePoint) => {
    const target = to ?? destination;
    if (to) setDestination(to);
    if (!effectiveOrigin || !target) {
      if (to && !effectiveOrigin) setError("Escolha primeiro o ponto de partida.");
      return;
    }
    const requestId = ++requestRef.current;
    setCalculating(true);
    setError("");
    try {
      const response = await calculateRoutes(effectiveOrigin, target, avoidTolls);
      if (requestId !== requestRef.current) return;
      setResult(response);
      setSelectedId(response.routes[0]?.id ?? null);
      setResultKey((value) => value + 1);
    } catch (err) {
      if (requestId !== requestRef.current) return;
      setResult(null);
      setSelectedId(null);
      setError(err instanceof Error ? err.message : "Não foi possível calcular o percurso.");
    } finally {
      if (requestId === requestRef.current) setCalculating(false);
    }
  }, [effectiveOrigin, destination, avoidTolls]);

  const clear = useCallback(() => {
    requestRef.current += 1;
    setResult(null);
    setSelectedId(null);
    setCalculating(false);
    setError("");
  }, []);

  const mapRoute = useMemo(
    () => (result ? buildMapRoute(`${vehicleId}-${resultKey}`, result.routes, selectedId) : null),
    [result, selectedId, vehicleId, resultKey],
  );

  return {
    vehicleOrigin,
    useVehicleOrigin,
    setUseVehicleOrigin,
    origin,
    setOrigin,
    destination,
    setDestination,
    avoidTolls,
    setAvoidTolls,
    result,
    selectedId,
    select: setSelectedId,
    calculating,
    error,
    effectiveOrigin,
    canCalculate,
    calculate,
    clear,
    mapRoute,
  };
}
