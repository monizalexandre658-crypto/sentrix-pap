export type MapPhase = "loading" | "ready" | "failed";

interface MapStatusOverlayProps {
  phase: MapPhase;
  onRetry: () => void;
}

// Enquanto a cartografia não aparece, explica o que se passa em vez de deixar um ecrã escuro.
export default function MapStatusOverlay({ phase, onRetry }: MapStatusOverlayProps) {
  if (phase === "ready") return null;

  if (phase === "loading") {
    return (
      <div className="cc-map-overlay" role="status">
        <span className="cc-spinner" aria-hidden="true" />
        <p>A carregar o mapa...</p>
      </div>
    );
  }

  return (
    <div className="cc-map-overlay cc-map-overlay-failed" role="alert">
      <p><strong>Não foi possível carregar o mapa.</strong></p>
      <p>Verifique a ligação à Internet e tente novamente.</p>
      <button type="button" className="cc-map-retry" onClick={onRetry}>Tentar novamente</button>
    </div>
  );
}
