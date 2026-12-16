import { useCallback, useEffect, useRef, useState } from "react";
import Dialog from "../common/Dialog";
import { useNow } from "../../hooks/useNow";
import {
  formatTemp, getActiveOccupantAlert, respondOccupantAlert, type OccupantAlert,
} from "../../services/occupant";
import type { Vehicle } from "../../types/vehicle";
import "./occupant.css";

const POLL_MS = 10_000;

function countdown(targetIso: string, now: number): string {
  const s = Math.max(0, Math.round((new Date(targetIso).getTime() - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * "Ninguém fica para trás": verifica de 10 em 10 s se o carro sente alguém lá dentro depois de o dono sair.
 * Se houver um alerta aberto, mostra-o por cima de tudo, com as duas respostas e o 112.
 * Fechar sem responder esconde-o só até a situação subir de degrau.
 */
export default function OccupantAlertDialog({ vehicle, emergencyPhone }: { vehicle: Vehicle; emergencyPhone?: string | null }) {
  const [alert, setAlert] = useState<OccupantAlert | null>(null);
  const [hiddenKey, setHiddenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState<"RESCUED" | "FALSE_ALARM" | null>(null);
  const [error, setError] = useState("");
  const [confirmFalse, setConfirmFalse] = useState(false);
  const activeRef = useRef(true);
  const now = useNow(1_000);

  const load = useCallback(async () => {
    try {
      const a = await getActiveOccupantAlert(vehicle.id);
      if (activeRef.current) setAlert(a);
    } catch {
      // Sem rede: tenta outra vez no próximo ciclo; os avisos por push e email seguem pelo servidor.
    }
  }, [vehicle.id]);

  useEffect(() => {
    activeRef.current = true;
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => { activeRef.current = false; clearInterval(t); };
  }, [load]);

  if (!alert) return null;
  const key = `${alert.id}:${alert.step}`;
  if (hiddenKey === key) return null;

  async function respond(outcome: "RESCUED" | "FALSE_ALARM") {
    if (!alert) return;
    setBusy(outcome);
    setError("");
    try {
      await respondOccupantAlert(vehicle.id, alert.id, outcome);
      setAlert(null);
      setConfirmFalse(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível registar a resposta. Tente outra vez.");
      void load();
    } finally {
      setBusy(null);
    }
  }

  const temp = formatTemp(alert.cabinTempC);
  const name = vehicle.nickname || `${vehicle.brand} ${vehicle.model}`;
  const danger = alert.step === "EMERGENCY";

  return (
    <Dialog
      title={danger ? "Emergência: ligue 112" : "Pode ter ficado alguém no carro"}
      onClose={() => setHiddenKey(key)}
      busy={busy !== null}
    >
      <div className={`cc-dialog-body oc-alert${danger ? " oc-alert-danger" : ""}`}>
        <p className="cc-dialog-lead">
          O SentriX sente <strong>alguém dentro do {name}</strong> ({vehicle.plate}) desde as{" "}
          {new Date(alert.detectedAt).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" })}, com o carro desligado
          e o seu telemóvel afastado.
        </p>

        {temp && (
          <div className="oc-temp" role="status">
            <span>Temperatura no interior</span>
            <strong>{temp}</strong>
          </div>
        )}

        {alert.late ? (
          <p className="cc-field-warning">Este aviso chegou atrasado porque o dispositivo esteve sem rede. Confirme que está tudo bem.</p>
        ) : danger ? (
          <p className="cc-dialog-lead"><strong>Ligue já para o 112.</strong> Os seus guardiões e o contacto de emergência também foram avisados.</p>
        ) : alert.step === "GUARDIANS" ? (
          <p className="cc-dialog-note">
            Os seus guardiões já foram avisados. Pedido de 112 a todos daqui a <strong>{countdown(alert.emergencyAt, now)}</strong>.
          </p>
        ) : (
          <p className="cc-dialog-note">
            <strong>Volte ao carro já, ou peça a alguém que vá.</strong> Se não responder, os seus guardiões são avisados daqui
            a <strong>{countdown(alert.guardiansAt, now)}</strong>.
          </p>
        )}

        <div className="cc-sos-calls">
          <a className="cc-sos-call" href="tel:112">
            <span>Número europeu de emergência</span>
            <strong>112</strong>
          </a>
          {emergencyPhone && (
            <a className="cc-sos-call" href={`tel:${emergencyPhone}`}>
              <span>O seu contacto de emergência</span>
              <strong>{emergencyPhone}</strong>
            </a>
          )}
        </div>

        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

        {confirmFalse ? (
          <div className="oc-confirm">
            <p className="cc-dialog-lead">Tem a certeza de que <strong>não está ninguém</strong> no carro? Os avisos param.</p>
            <div className="cc-dialog-actions">
              <button type="button" className="cc-button" onClick={() => setConfirmFalse(false)} disabled={busy !== null}>Voltar</button>
              <button type="button" className="cc-button" onClick={() => void respond("FALSE_ALARM")} disabled={busy !== null}>
                {busy === "FALSE_ALARM" ? "A registar…" : "Sim, não está ninguém"}
              </button>
            </div>
          </div>
        ) : (
          <div className="cc-dialog-actions oc-actions">
            <button type="button" className="cc-button" onClick={() => setConfirmFalse(true)} disabled={busy !== null}>
              Não está ninguém
            </button>
            <button type="button" className="cc-primary-button" onClick={() => void respond("RESCUED")} disabled={busy !== null}>
              {busy === "RESCUED" ? "A registar…" : "Já fui buscar"}
            </button>
          </div>
        )}

        <p className="cc-dialog-note">
          O SentriX avisa, mas <strong>não contacta o 112</strong> nem substitui o cuidado de quem conduz.
        </p>
      </div>
    </Dialog>
  );
}
