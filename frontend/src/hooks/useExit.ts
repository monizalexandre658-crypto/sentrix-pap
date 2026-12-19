import { useEffect, useState } from "react";

/** Mantém um elemento no ecrã durante a animação de saída. `mounted`: desenhar; `leaving`: está a sair. */
export function useExit(show: boolean, ms: number): { mounted: boolean; leaving: boolean } {
  const [mounted, setMounted] = useState(show);
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setMounted(show), show || reduced ? 0 : ms);
    return () => window.clearTimeout(timer);
  }, [show, ms]);
  return { mounted: show || mounted, leaving: !show && mounted };
}
