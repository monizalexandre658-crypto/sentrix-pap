import { useSyncExternalStore } from "react";

/** Ecrã de telemóvel: vertical estreito, ou horizontal baixo num ecrã tátil. */
export const COMPACT_QUERY = "(max-width: 760px), (max-height: 540px) and (pointer: coarse)";

/** Acompanha uma media query (muda ao rodar o telemóvel ou ao redimensionar a janela). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
