import { useEffect, useRef } from "react";
import { isSessionLocked } from "../services/api";

const VISIBLE_REFRESH_MIN_GAP_MS = 5_000;

// Repete uma consulta enquanto a página está visível e volta a consultar ao regressar a ela.
export function useVisiblePolling(callback: () => unknown, intervalMs: number, enabled = true) {
  const latest = useRef(callback);

  useEffect(() => {
    latest.current = callback;
  });

  useEffect(() => {
    if (!enabled) return;

    // Com a sessão bloqueada, não acumula consultas: retoma ao ritmo normal depois do PIN.
    const intervalId = window.setInterval(() => {
      if (!document.hidden && !isSessionLocked()) void latest.current();
    }, intervalMs);

    // Ao voltar à página consulta logo, mas no máximo uma vez a cada 5 s: trocar várias vezes de separador
    // (ou um painel que esconde e mostra a página) não pode esgotar o limite de pedidos do servidor.
    let lastVisibleRunMs = 0;
    function handleVisibility() {
      if (document.hidden || isSessionLocked()) return;
      const now = Date.now();
      if (now - lastVisibleRunMs < VISIBLE_REFRESH_MIN_GAP_MS) return;
      lastVisibleRunMs = now;
      void latest.current();
    }
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [intervalMs, enabled]);
}
