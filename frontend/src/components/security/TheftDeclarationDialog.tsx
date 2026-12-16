import { useRef, useState } from "react";
import { ApiError } from "../../services/api";
import { declareTheft, type DeclareTheftResult } from "../../services/vehicles";
import { formatDateTime } from "../../lib/eventLabels";
import type { Vehicle } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import EmergencyReportView from "./EmergencyReportView";

function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface TheftDeclarationDialogProps {
  vehicle: Vehicle;
  onClose: () => void;
  onDone: () => void;
  /** Passo seguinte: o relatório verificável (QR) para a polícia, já com o período do roubo. */
  onCreateReport: (declaredAt: string) => void;
}

export default function TheftDeclarationDialog({ vehicle, onClose, onDone, onCreateReport }: TheftDeclarationDialogProps) {
  // A mesma chave em cada repetição: se a resposta se perder, o servidor não cria um segundo registo.
  const keyRef = useRef(newIdempotencyKey());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [result, setResult] = useState<DeclareTheftResult | null>(null);

  async function handleConfirm() {
    setSubmitting(true);
    setError("");
    setUncertain(false);

    try {
      setResult(await declareTheft(vehicle.id, keyRef.current));
    } catch (err) {
      const unknownOutcome = err instanceof ApiError && (err.status === 0 || err.status >= 500);
      setUncertain(unknownOutcome);
      setError(err instanceof Error ? err.message : "Não foi possível registar a declaração.");
    } finally {
      setSubmitting(false);
    }
  }

  if (result) {
    const place = result.declaration.lastKnownLocation;

    return (
      <Dialog title="Roubo registado no SentriX" onClose={onDone}>
        <div className="cc-dialog-body">
          <p className="cc-dialog-lead">{result.notice}</p>
          {result.report ? (
            <EmergencyReportView report={result.report} vehicleId={vehicle.id} />
          ) : (
          <dl className="cc-dialog-facts">
            <div>
              <dt>Registado a</dt>
              <dd>{formatDateTime(result.declaration.declaredAt)}</dd>
            </div>
            <div>
              <dt>Última posição conhecida</dt>
              <dd>
                {place
                  ? `${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)}${
                      place.measuredAt ? ` (medida a ${formatDateTime(place.measuredAt)})` : ""
                    }`
                  : "Não existe nenhuma posição registada"}
              </dd>
            </div>
          </dl>
          )}
          <p className="cc-dialog-note">
            Se o carro tiver o imobilizador instalado, o arranque fica bloqueado na próxima paragem (nunca com o carro
            em andamento).
          </p>
          <div className="rp-next-step" role="group" aria-label="Relatório verificável para a polícia">
            <p className="rp-next-title">Gerar já o relatório verificável para a polícia?</p>
            <p className="cc-dialog-note">
              Um QR que a polícia ou o seguro leem para confirmar que os eventos do roubo não foram alterados. Se
              escolher "Mais tarde", os eventos continuam a ser guardados e selados, e o aviso fica no painel.
            </p>
          </div>
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={onDone}>Mais tarde</button>
            <button type="button" className="cc-primary-button" onClick={() => onCreateReport(result.declaration.declaredAt)}>
              Gerar relatório (QR)
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Declarar roubo do veículo?" onClose={onClose} busy={submitting}>
      <div className="cc-dialog-body">
        <p className="cc-dialog-lead">
          Vai registar o roubo de <strong>{vehicle.brand} {vehicle.model}</strong>, matrícula{" "}
          <strong>{vehicle.plate}</strong>.
        </p>
        <ul className="cc-dialog-list">
          <li>O registo fica no histórico, com a hora e a última posição conhecida.</li>
          <li>É criado um relatório, enviado para o seu email, com a esquadra mais próxima.</li>
          <li>O SentriX <strong>não contacta as autoridades</strong>: terá de o fazer diretamente.</li>
          <li>
            Se o carro tiver o imobilizador, o <strong>arranque fica bloqueado na próxima paragem</strong>: o motor
            nunca é desligado com o carro em andamento.
          </li>
        </ul>

        {error && (
          <div className="cc-dialog-error" role="alert">
            <p>{error}</p>
            {uncertain && <p>Não foi possível confirmar o registo. Pode repetir sem criar um duplicado.</p>}
          </div>
        )}

        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={submitting}>Cancelar</button>
          <button type="button" className="cc-theft-button" onClick={() => void handleConfirm()} disabled={submitting}>
            {submitting ? "A registar..." : error ? "Repetir" : "Confirmar declaração"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
