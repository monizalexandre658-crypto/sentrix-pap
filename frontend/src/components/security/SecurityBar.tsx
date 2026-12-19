import { useCallback, useEffect, useState } from "react";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { getTheftStatus } from "../../services/vehicles";
import { formatDateTime } from "../../lib/eventLabels";
import { createEmergencyReport } from "../../services/vehicles";
import { listReports } from "../../services/reports";
import { hasTheftReport } from "../../lib/theftReport";
import type { EmergencyReport, TheftStatus, Vehicle } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import EmergencyReportView from "./EmergencyReportView";
import Icon from "../common/Icon";
import TheftDeclarationDialog from "./TheftDeclarationDialog";
import ClearTheftDialog from "./ClearTheftDialog";
import SosDialog from "./SosDialog";
import ReportDialog, { type TheftReportContext } from "./ReportDialog";
import ModeControl from "./ModeControl";
import { clearSosActive, markSosActive, readSosActive } from "../../lib/sosState";

const THEFT_POLL_MS = 15_000;

interface SecurityBarProps {
  vehicle: Vehicle;
  emergencyPhone: string | null;
  onChanged: () => void;
  /** false: o botão do modo aparece noutro sítio (mapa ampliado). */
  showMode?: boolean;
  /** false: o Relatório abre-se pelo menu (ver reportSignal), não por um botão aqui. */
  showReport?: boolean;
  /** Cada aumento abre o diálogo do relatório (pedido vindo do menu). */
  reportSignal?: number;
}

export default function SecurityBar({ vehicle, emergencyPhone, onChanged, showMode = true, showReport = true, reportSignal = 0 }: SecurityBarProps) {
  const [status, setStatus] = useState<TheftStatus | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [dialog, setDialog] = useState<"declare" | "clear" | "sos" | "report" | null>(null);
  // SOS confirmado neste telemóvel: o botão pulsa até o dono o terminar (ver lib/sosState).
  const [sosActive, setSosActive] = useState(() => readSosActive(vehicle.id) !== null);
  useEffect(() => { setSosActive(readSosActive(vehicle.id) !== null); }, [vehicle.id]);
  // Pedido do menu: abre o relatório (o 0 inicial não abre nada).
  useEffect(() => { if (reportSignal > 0) setDialog("report"); }, [reportSignal]);
  const [theftReport, setTheftReport] = useState<EmergencyReport | null>(null);
  const [reportError, setReportError] = useState(false);
  // Relatório verificável (QR) do roubo: contexto do diálogo e se já existe um desta declaração.
  const [theftQr, setTheftQr] = useState<TheftReportContext | null>(null);
  const [theftQrCheck, setTheftQrCheck] = useState<{ at: string; done: boolean | null } | null>(null);
  const declaredAt = status?.active ? status.declaration?.declaredAt ?? null : null;
  // Só vale a verificação feita para esta declaração (null = sem certeza: o aviso não aparece).
  const theftQrDone = theftQrCheck && theftQrCheck.at === declaredAt ? theftQrCheck.done : null;

  const checkTheftQr = useCallback(async (at: string | null) => {
    if (!at) return;
    try {
      setTheftQrCheck({ at, done: hasTheftReport(await listReports(vehicle.id), new Date(at)) });
    } catch {
      setTheftQrCheck({ at, done: null });
    }
  }, [vehicle.id]);

  useEffect(() => {
    if (!declaredAt) return;
    let active = true;
    listReports(vehicle.id)
      .then((r) => { if (active) setTheftQrCheck({ at: declaredAt, done: hasTheftReport(r, new Date(declaredAt)) }); })
      .catch(() => { if (active) setTheftQrCheck({ at: declaredAt, done: null }); });
    return () => { active = false; };
  }, [declaredAt, vehicle.id]);

  async function openTheftReport() {
    setReportError(false);
    try {
      setTheftReport(await createEmergencyReport(vehicle.id, "THEFT"));
    } catch {
      setReportError(true);
    }
  }

  const refresh = useCallback(async () => {
    try {
      setStatus(await getTheftStatus(vehicle.id));
      setStatusError(false);
    } catch {
      // Mantém o último estado conhecido e avisa: esconder uma declaração ativa seria pior.
      setStatusError(true);
    }
  }, [vehicle.id]);

  useVisiblePolling(refresh, THEFT_POLL_MS);

  useEffect(() => {
    let active = true;
    setStatus(null);
    setStatusError(false);
    getTheftStatus(vehicle.id)
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch(() => {
        if (active) setStatusError(true);
      });
    return () => {
      active = false;
    };
  }, [vehicle.id]);

  function handleDone() {
    setDialog(null);
    void refresh();
    onChanged();
  }

  function handleCleared() {
    const at = status?.declaration?.declaredAt;
    handleDone();
    // Veículo recuperado: propõe o relatório completo do roubo, para o seguro.
    if (at) setTheftQr({ declaredAt: at, stage: "recovered" });
  }

  return (
    <>
      <div className="tx-security" role="group" aria-label="Controlos de segurança">
        {status?.active && (
          <span className="tx-theft-alert" role="status">
            Roubo declarado a {formatDateTime(status.declaration?.declaredAt)}
            <button type="button" className="tx-theft-report" onClick={() => void openTheftReport()}>
              {reportError ? "Tentar abrir o relatório" : "Ver relatório"}
            </button>
            {theftQrDone === false && declaredAt && (
              <span className="tx-theft-pending">
                Falta o relatório verificável para a polícia.
                <button type="button" className="tx-theft-report" onClick={() => setTheftQr({ declaredAt, stage: "active" })}>
                  Gerar agora
                </button>
              </span>
            )}
          </span>
        )}
        {statusError && <span className="tx-theft-unknown">Estado da declaração por confirmar</span>}

        {showMode && <ModeControl key={vehicle.id} vehicle={vehicle} />}

        {showReport && (
          <button type="button" className="tx-round tx-round-report" onClick={() => setDialog("report")} aria-label="Relatório de ocorrência verificável">
            <span className="tx-round-text">Relatório</span>
          </button>
        )}

        <button
          type="button"
          className={`tx-round tx-round-sos${sosActive ? " tx-round-alarm" : ""}`}
          onClick={() => setDialog("sos")}
          aria-label={sosActive ? "SOS ativo: ver chamadas ou terminar" : "SOS: pedir ajuda"}
        >
          <span className="tx-round-sos-text">SOS</span>
        </button>

        {status?.active ? (
          <button type="button" className="tx-round tx-round-clear tx-round-alarm" onClick={() => setDialog("clear")} aria-label="Roubo declarado: terminar a declaração">
            <span className="tx-round-text">Terminar declaração</span>
          </button>
        ) : (
          <button type="button" className="tx-round tx-round-theft" onClick={() => setDialog("declare")} aria-label="Declarar roubo">
            <span className="tx-round-icon"><Icon name="shield" size={18} /></span>
            <span className="tx-round-text">Declarar roubo</span>
          </button>
        )}
      </div>

      {dialog === "report" && (
        <ReportDialog
          vehicle={vehicle}
          panel
          theft={declaredAt ? { declaredAt, stage: "active" } : undefined}
          onClose={() => setDialog(null)}
          onCreated={() => void checkTheftQr(declaredAt)}
        />
      )}
      {theftQr && (
        <ReportDialog
          vehicle={vehicle}
          theft={theftQr}
          onClose={() => setTheftQr(null)}
          onCreated={() => void checkTheftQr(declaredAt)}
        />
      )}
      {dialog === "sos" && (
        <SosDialog
          vehicleId={vehicle.id}
          emergencyPhone={emergencyPhone}
          active={sosActive}
          onActivated={() => { markSosActive(vehicle.id); setSosActive(true); }}
          onEnded={() => { clearSosActive(vehicle.id); setSosActive(false); }}
          onClose={() => setDialog(null)}
        />
      )}
      {theftReport && (
        <Dialog title={theftReport.title} onClose={() => setTheftReport(null)}>
          <div className="cc-dialog-body">
            <EmergencyReportView report={theftReport} vehicleId={vehicle.id} />
            <div className="cc-dialog-actions">
              <button type="button" className="cc-button" onClick={() => setTheftReport(null)}>Fechar</button>
            </div>
          </div>
        </Dialog>
      )}
      {dialog === "declare" && (
        <TheftDeclarationDialog
          vehicle={vehicle}
          onClose={() => setDialog(null)}
          onDone={handleDone}
          onCreateReport={(at) => { handleDone(); setTheftQr({ declaredAt: at, stage: "declared" }); }}
        />
      )}
      {dialog === "clear" && (
        <ClearTheftDialog vehicle={vehicle} onClose={() => setDialog(null)} onDone={handleCleared} />
      )}
    </>
  );
}
