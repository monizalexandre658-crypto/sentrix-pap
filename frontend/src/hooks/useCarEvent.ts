import { useCallback, useState } from "react";
import { getVehicleEvents } from "../services/vehicles";
import { latestCarEvent, type CarEventGlyph } from "../lib/carEvent";
import { useVisiblePolling } from "./useVisiblePolling";

const POLL_MS = 15_000;

/** O último evento do carro com ícone (nos últimos 10 minutos), para o anel no mapa. Falhas: fica como estava. */
export function useCarEvent(vehicleId: number): CarEventGlyph | null {
  const [glyph, setGlyph] = useState<CarEventGlyph | null>(null);
  const refresh = useCallback(async () => {
    try {
      const events = await getVehicleEvents(vehicleId, 5);
      const next = latestCarEvent(events, Date.now());
      setGlyph((current) => (current?.key === next?.key ? current : next));
    } catch {
      /* sem ligação: o anel fica como estava */
    }
  }, [vehicleId]);
  useVisiblePolling(refresh, POLL_MS);
  return glyph;
}
