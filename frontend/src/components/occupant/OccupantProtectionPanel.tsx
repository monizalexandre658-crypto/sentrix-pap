import { useCallback, useEffect, useState } from "react";
import {
  formatTemp, getOccupantProtection, listOccupantAlerts, OUTCOME_LABELS, setOccupantProtection,
  type OccupantHistoryItem, type OccupantProtection,
} from "../../services/occupant";
import type { Vehicle } from "../../types/vehicle";
import { PinPrompt } from "../common/PinPad";
import "./occupant.css";

/** Painel "Ninguém fica para trás": o que é, ligar/desligar (desligar pede o PIN) e os últimos avisos. */
export default function OccupantProtectionPanel({ vehicle }: { vehicle: Vehicle }) {
  const [protection, setProtection] = useState<OccupantProtection | null>(null);
  const [history, setHistory] = useState<OccupantHistoryItem[]>([]);
  const [loadError, setLoadError] = useState("");
  const [askPin, setAskPin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const [p, h] = await Promise.all([getOccupantProtection(vehicle.id), listOccupantAlerts(vehicle.id)]);
      setProtection(p);
      setHistory(h);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Não foi possível carregar a proteção.");
    }
  }, [vehicle.id]);

  useEffect(() => { void load(); }, [load]);

  async function turnOn() {
    setBusy(true); setError("");
    try { setProtection(await setOccupantProtection(vehicle.id, true)); }
    catch (err) { setError(err instanceof Error ? err.message : "Não foi possível ligar a proteção."); }
    finally { setBusy(false); }
  }

  async function turnOff(pin: string) {
    setProtection(await setOccupantProtection(vehicle.id, false, pin));
  }

  return (
    <div className="oc-panel">
      {loadError && (
        <div className="cc-dialog-error" role="alert">
          <p>{loadError}</p>
          <button type="button" className="cc-button" onClick={() => void load()}>Tentar novamente</button>
        </div>
      )}

      {protection && (
        <div className={`oc-state${protection.enabled ? " oc-state-on" : ""}`}>
          <span id="oc-switch-label">Avisar se ficar alguém no carro</span>
          {/* Desligar pede sempre o PIN: o interruptor só muda depois de confirmado. */}
          <button
            type="button"
            role="switch"
            className="oc-switch"
            aria-checked={protection.enabled}
            aria-labelledby="oc-switch-label"
            disabled={busy || askPin}
            onClick={() => { if (protection.enabled) { setAskPin(true); setError(""); } else void turnOn(); }}
          >
            <span className="oc-switch-text" aria-hidden="true">{protection.enabled ? "ON" : "OFF"}</span>
            <span className="oc-switch-knob" aria-hidden="true" />
          </button>
        </div>
      )}

      {askPin && (
        <PinPrompt
          hint="Para desligar a proteção. Desligada, ninguém é avisado."
          onPin={turnOff}
          onDone={() => setAskPin(false)}
          onCancel={() => setAskPin(false)}
        />
      )}

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      <ol className="oc-flow" aria-label="Quem é avisado">
        <li><strong>Logo</strong><span>Você</span></li>
        <li><strong>2 min</strong><span>Guardiões</span></li>
        <li className="oc-flow-danger"><strong>5 min ou calor</strong><span>Pedido para ligar 112</span></li>
      </ol>
      <p className="cc-field-help">Sem câmara nem microfone. Precisa do sensor instalado.</p>
      <details className="oc-more">
        <summary>Limites</summary>
        <p>Ajuda, mas não substitui o cuidado de quem conduz. O SentriX não contacta as autoridades sozinho: pede-lhe a si, aos guardiões e ao contacto de emergência que liguem 112.</p>
      </details>

      <h3 className="oc-subtitle">Últimos avisos</h3>
      {history.length === 0 ? (
        <p className="cc-field-help">Ainda não houve nenhum aviso neste veículo.</p>
      ) : (
        <ul className="oc-history">
          {history.map((h) => (
            <li key={h.id}>
              <span>{new Date(h.detectedAt).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" })}</span>
              <span>{h.outcome ? OUTCOME_LABELS[h.outcome] : "Terminado"}{h.step === "EMERGENCY" ? " · chegou a emergência" : h.step === "GUARDIANS" ? " · guardiões avisados" : ""}</span>
              {formatTemp(h.maxCabinTempC) && <span>máx. {formatTemp(h.maxCabinTempC)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
