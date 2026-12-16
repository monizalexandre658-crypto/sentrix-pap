import { useCallback, useEffect, useRef, useState } from "react";
import { createEmergencyReport } from "../../services/vehicles";
import type { EmergencyReport } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import EmergencyReportView from "./EmergencyReportView";

interface SosDialogProps {
  vehicleId: number;
  emergencyPhone: string | null;
  /** true: já há um SOS ativo; mostra as chamadas e "Terminar SOS", sem criar outro relatório. */
  active?: boolean;
  /** O dono confirmou o SOS (o botão passa a pulsar). */
  onActivated?: () => void;
  /** O dono terminou o SOS (o botão deixa de pulsar). */
  onEnded?: () => void;
  onClose: () => void;
}

// Primeiro pede confirmação (um toque sem querer não dispara o SOS). Depois de confirmar, as chamadas
// aparecem primeiro e nunca ficam à espera do relatório, que é criado em segundo plano.
export default function SosDialog({ vehicleId, emergencyPhone, active = false, onActivated, onEnded, onClose }: SosDialogProps) {
  // Estado com que o diálogo abriu: confirmar aqui torna o SOS ativo no pai, mas este SOS ainda tem de criar o relatório.
  const [openedActive] = useState(active);
  const [confirmed, setConfirmed] = useState(active);
  const [report, setReport] = useState<EmergencyReport | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setReport(await createEmergencyReport(vehicleId, "SOS"));
    } catch {
      setFailed(true);
    }
  }, [vehicleId]);

  // Cada SOS confirmado cria um único relatório; reabrir um SOS já ativo não cria outro.
  const startedRef = useRef(false);
  useEffect(() => {
    if (!confirmed || openedActive || startedRef.current) return;
    startedRef.current = true;
    void load();
  }, [confirmed, openedActive, load]);

  function handleConfirm() {
    setConfirmed(true);
    onActivated?.();
  }

  if (!confirmed) {
    return (
      <Dialog title="Ativar o SOS?" onClose={onClose}>
        <div className="cc-dialog-body">
          <p className="cc-dialog-lead">
            Confirme que precisa de ajuda. O SentriX cria um relatório de SOS com a localização do veículo e
            mostra os números para ligar.
          </p>
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={onClose}>Cancelar</button>
            <button type="button" className="cc-theft-button" onClick={handleConfirm}>Sim, ativar SOS</button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="SOS: precisa de ajuda?" onClose={onClose}>
      <div className="cc-dialog-body">
        <p className="cc-dialog-lead">
          Em perigo, ligue já para o <strong>112</strong>.
        </p>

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

        {!report && !failed && (
          <p className="cc-document-progress" role="status">
            <span className="cc-spinner" aria-hidden="true" />
            A criar o relatório de SOS...
          </p>
        )}

        {failed && (
          <div className="cc-dialog-error" role="alert">
            <p>Não foi possível criar o relatório. As chamadas acima continuam disponíveis.</p>
            <button type="button" className="cc-button" onClick={() => void load()}>Tentar novamente</button>
          </div>
        )}

        {openedActive && !report && (
          <p className="cc-dialog-note">O SOS está ativo. O relatório já foi criado quando o confirmou.</p>
        )}

        {report && <EmergencyReportView report={report} />}

        <p className="cc-dialog-note">
          O SentriX <strong>não contacta o 112 nem os serviços de emergência</strong>. Se não conseguir ligar a partir daqui, marque o número no telefone.
        </p>

        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose}>Fechar</button>
          <button type="button" className="cc-button" onClick={() => { onEnded?.(); onClose(); }}>Terminar SOS</button>
        </div>
      </div>
    </Dialog>
  );
}
