import { useEffect, useState } from "react";
import { formatDateTime } from "../../lib/eventLabels";
import type { HistoryPoint } from "../../lib/locationHistory";
import Icon from "../common/Icon";

const TICK_MS = 400;
// Qualquer percurso demora cerca de 30 segundos a reproduzir, por mais posições que tenha.
const TICKS_PER_RUN = 75;

interface HistoryPlaybackProps {
  points: HistoryPoint[];
  onCursor: (index: number) => void;
  onClose: () => void;
}

export default function HistoryPlayback({ points, onCursor, onClose }: HistoryPlaybackProps) {
  const [index, setIndex] = useState(0);
  const [wantsToPlay, setWantsToPlay] = useState(false);
  const lastIndex = points.length - 1;
  const step = Math.max(1, Math.ceil(points.length / TICKS_PER_RUN));
  // Ao chegar ao fim, a reprodução para sozinha.
  const playing = wantsToPlay && index < lastIndex;

  useEffect(() => {
    onCursor(index);
  }, [index, onCursor]);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setIndex((current) => Math.min(lastIndex, current + step));
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing, lastIndex, step]);

  function togglePlay() {
    if (playing) {
      setWantsToPlay(false);
      return;
    }
    if (index >= lastIndex) setIndex(0);
    setWantsToPlay(true);
  }

  return (
    <div className="tx-history-bar" role="group" aria-label="Reprodução do percurso">
      <button
        type="button"
        className="tx-map-tool"
        onClick={togglePlay}
        aria-label={playing ? "Pausar a reprodução" : "Reproduzir o percurso"}
        title={playing ? "Pausar" : "Reproduzir"}
      >
        <Icon name={playing ? "pause" : "play"} size={18} />
      </button>

      <div className="tx-history-progress">
        <input
          type="range"
          min={0}
          max={lastIndex}
          value={index}
          aria-label="Momento do percurso"
          aria-valuetext={formatDateTime(points[index]?.measuredAt)}
          onChange={(event) => {
            setWantsToPlay(false);
            setIndex(Number(event.target.value));
          }}
        />
        <span>{formatDateTime(points[index]?.measuredAt)}</span>
      </div>

      <button type="button" className="tx-history-exit" onClick={onClose}>
        Tempo real
      </button>
    </div>
  );
}
