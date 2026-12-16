import { useEffect, useState } from "react";

// Só o componente que mostra a idade da posição volta a desenhar a cada segundo, não o mapa.
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);

  return now;
}
