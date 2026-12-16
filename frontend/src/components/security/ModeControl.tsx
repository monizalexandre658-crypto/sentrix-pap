import { useCallback, useEffect, useRef, useState } from "react";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { useNow } from "../../hooks/useNow";
import { getVehicleMode } from "../../services/vehicles";
import { describeMode } from "../../lib/vehicleMode";
import type { Vehicle, VehicleModeName, VehicleModeView } from "../../types/vehicle";
import ModeDialog from "./ModeDialog";
import { toast } from "../../lib/toast";

const MODE_POLL_MS = 15_000;
const MODES: VehicleModeName[] = ["PROTECTED", "WORKSHOP", "LONG_ABSENCE"];
// Curtos para caberem no botão; o diálogo mostra o nome completo.
const SHORT_LABEL: Record<VehicleModeName, string> = { PROTECTED: "Protegido", WORKSHOP: "Oficina", LONG_ABSENCE: "Ausência" };

interface ModeControlProps {
  vehicle: Vehicle;
  className?: string;
}

// Botão com o modo atual do veículo e o diálogo para o mudar. Usado na barra de segurança e,
// com o mapa ampliado, no canto superior direito do mapa.
export default function ModeControl({ vehicle, className }: ModeControlProps) {
  const [mode, setMode] = useState<VehicleModeView | null>(null);
  const [modeError, setModeError] = useState(false);
  const [open, setOpen] = useState(false);
  const now = useNow(30_000);

  const refresh = useCallback(async () => {
    try {
      setMode(await getVehicleMode(vehicle.id));
      setModeError(false);
    } catch {
      setModeError(true);
    }
  }, [vehicle.id]);

  useVisiblePolling(refresh, MODE_POLL_MS);

  useEffect(() => {
    let active = true;
    getVehicleMode(vehicle.id)
      .then((next) => { if (active) { setMode(next); setModeError(false); } })
      .catch(() => { if (active) setModeError(true); });
    return () => { active = false; };
  }, [vehicle.id]);

  // Quem usa este componente dá-lhe key={vehicle.id}: ao mudar de veículo começa do zero.
  const view = mode ? describeMode(mode, now) : null;
  const [initial, setInitial] = useState<VehicleModeName | undefined>(undefined);

  function handleDone(next: VehicleModeView) {
    toast.success(`${describeMode(next, Date.now()).chip}.`);
    setMode(next);
    setOpen(false);
    void refresh();
  }

  function openFor(next: VehicleModeName) {
    setInitial(next);
    setOpen(true);
  }

  // Um só botão com o modo atual (ocupa pouco mapa). Ao tocar, os outros dois modos descem em escada,
  // um a seguir ao outro; tocar num deles abre o diálogo já nesse modo. Fecha ao tocar fora ou com Esc.
  const [expanded, setExpanded] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const onDown = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setExpanded(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(false); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [expanded]);

  const currentName: VehicleModeName | null = mode?.mode ?? null;
  const others = MODES.filter((name) => name !== currentName);
  // Prazo e zona continuam visíveis por baixo (antes iam no texto do botão e na dica).
  const extra = view ? view.detail.split(" · ").filter((part) => !part.startsWith("aplicado") && !part.startsWith("à espera")).join(" · ") : "";

  return (
    <>
      <div ref={wrapRef} className={`tx-mode-seg-wrap tx-mode-cascade${expanded ? " is-open" : ""}${className ? ` ${className}` : ""}`}>
        <button
          type="button"
          className={`tx-mode-pill tx-mode-${view?.tone ?? "unknown"}${view?.pending ? " tx-mode-pending" : ""}`}
          aria-expanded={expanded}
          aria-haspopup="true"
          aria-label={view ? `${view.chip}. ${view.detail}. Mudar o modo` : "Mudar o modo do veículo"}
          title={view?.detail}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className="tx-mode-pill-dot" aria-hidden="true" />
          <span>{currentName ? SHORT_LABEL[currentName] : modeError ? "Modo por confirmar" : "Modo…"}</span>
          <span className="tx-mode-pill-caret" aria-hidden="true" />
        </button>
        {expanded && (
          <div className="tx-mode-steps" role="group" aria-label="Mudar para">
            {others.map((name, i) => (
              <button
                key={name}
                type="button"
                className={`tx-mode-step tx-mode-step-${name.toLowerCase()}`}
                style={{ ["--step" as string]: String(i + 1) }}
                onClick={() => { setExpanded(false); openFor(name); }}
              >
                <span className="tx-mode-pill-dot" aria-hidden="true" />
                {SHORT_LABEL[name]}
              </button>
            ))}
          </div>
        )}
        {!expanded && extra && <span className="tx-mode-seg-note">{extra}</span>}
      </div>
      {open && (
        <ModeDialog vehicle={vehicle} current={mode} initial={initial} onClose={() => setOpen(false)} onDone={handleDone} />
      )}
    </>
  );
}
