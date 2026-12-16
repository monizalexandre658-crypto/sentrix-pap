import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  formatTemp, getOccupantProtection, listOccupantAlerts, OUTCOME_LABELS, setOccupantProtection,
  type OccupantHistoryItem, type OccupantProtection,
} from "../../services/occupant";
import type { Vehicle } from "../../types/vehicle";
import "./occupant.css";

/** Painel "Ninguém fica para trás": o que é, ligar/desligar (desligar pede o PIN) e os últimos avisos. */
export default function OccupantProtectionPanel({ vehicle }: { vehicle: Vehicle }) {
  const [protection, setProtection] = useState<OccupantProtection | null>(null);
  const [history, setHistory] = useState<OccupantHistoryItem[]>([]);
  const [loadError, setLoadError] = useState("");
  const [askPin, setAskPin] = useState(false);
  const [pin, setPin] = useState("");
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

  async function turnOff(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(pin)) { setError("Indique o PIN de 6 dígitos."); return; }
    setBusy(true); setError("");
    try {
      setProtection(await setOccupantProtection(vehicle.id, false, pin));
      setAskPin(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível desligar a proteção.");
    } finally {
      setPin(""); setBusy(false);
    }
  }

  return (
    <div className="oc-panel">
      <p className="cc-dialog-lead">
        Se o carro sentir <strong>alguém lá dentro</strong> (uma criança, um idoso ou um animal) depois de desligar o motor e se
        afastar, o SentriX avisa-o logo. Se não responder, avisa os seus guardiões e, em perigo, pede a todos que liguem 112.
      </p>
      <ol className="oc-steps">
        <li><strong>Logo:</strong> aviso urgente no telemóvel e por email.</li>
        <li><strong>2 minutos sem resposta:</strong> guardiões e contacto de emergência.</li>
        <li><strong>5 minutos, ou calor perigoso:</strong> pedido para ligar 112, com a localização e o hospital mais próximo.</li>
      </ol>
      <p className="cc-field-help">
        Usa um radar que sente a respiração: <strong>sem câmara e sem microfone</strong>. Ajuda, mas não substitui o cuidado de quem
        conduz, e o SentriX não contacta as autoridades sozinho. Precisa do sensor de presença instalado no carro.
      </p>

      {loadError && (
        <div className="cc-dialog-error" role="alert">
          <p>{loadError}</p>
          <button type="button" className="cc-button" onClick={() => void load()}>Tentar novamente</button>
        </div>
      )}

      {protection && (
        <div className={`oc-state${protection.enabled ? " oc-state-on" : ""}`}>
          <span>{protection.enabled ? "Proteção ligada" : "Proteção desligada"}</span>
          {protection.enabled
            ? !askPin && <button type="button" className="cc-button" onClick={() => { setAskPin(true); setError(""); }} disabled={busy}>Desligar</button>
            : <button type="button" className="cc-primary-button" onClick={() => void turnOn()} disabled={busy}>Ligar</button>}
        </div>
      )}

      {askPin && protection?.enabled && (
        <form className="oc-pin" onSubmit={turnOff}>
          <p className="cc-field-warning">
            Com a proteção desligada, ninguém é avisado se ficar alguém no carro. Para confirmar, indique o seu PIN.
          </p>
          <label className="cc-field">
            <span>PIN de 6 dígitos</span>
            <input
              type="password" inputMode="numeric" autoComplete="off" pattern="\d{6}" maxLength={6}
              value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} disabled={busy}
            />
          </label>
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => { setAskPin(false); setPin(""); setError(""); }} disabled={busy}>Cancelar</button>
            <button type="submit" className="cc-theft-button" disabled={busy}>{busy ? "A desligar…" : "Desligar proteção"}</button>
          </div>
        </form>
      )}

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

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
