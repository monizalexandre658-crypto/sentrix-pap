import { useState } from "react";
import { getImmobilizerStatus, getVerificationStatus } from "../../lib/deviceStatus";
import { formatDateTime } from "../../lib/eventLabels";
import type { Vehicle, VehicleDevice } from "../../types/vehicle";
import DocumentCompareDialog from "./DocumentCompareDialog";
import StartLockDialog from "../security/StartLockDialog";

interface VehicleInfoPanelProps {
  vehicle: Vehicle;
  device: Pick<VehicleDevice, "lastContactAt" | "lastGnssAt"> | null;
  onVehicleChanged: () => void;
}

export default function VehicleInfoPanel({ vehicle, device, onVehicleChanged }: VehicleInfoPanelProps) {
  const [comparing, setComparing] = useState(false);
  const [startLock, setStartLock] = useState<boolean | null>(null);
  const immobilizer = getImmobilizerStatus(vehicle.immobilizerState);
  const verification = getVerificationStatus(vehicle.verificationStatus);
  const serial = vehicle.device?.serial ?? null;
  const isSimulated = serial?.startsWith("SIM-") ?? false;

  return (
    <div className="tx-info">
      <section className={`tx-info-block ${immobilizer.className}`} aria-label="Imobilizador">
        <h2>Imobilizador</h2>
        {/* Só o arranque: pedir com o carro parado é seguro; o dispositivo nunca corta o motor em andamento. */}
        {serial && (
          <button
            type="button"
            className="tx-info-action"
            onClick={() => setStartLock(!(vehicle.immobilizerState === "LOCKED" || vehicle.immobilizerState === "LOCK_PENDING"))}
          >
            {vehicle.immobilizerState === "LOCKED" || vehicle.immobilizerState === "LOCK_PENDING"
              ? "Desbloquear arranque"
              : "Bloquear arranque"}
          </button>
        )}
        {/* Com o arranque livre basta o botão; um pedido por confirmar, um bloqueio ou uma falha continuam escritos. */}
        {(!serial || vehicle.immobilizerState !== "UNLOCKED") && (
          <p className="tx-info-value tx-info-state" title={immobilizer.note}>{immobilizer.label}</p>
        )}
        {isSimulated && <p className="tx-info-warning">Simulação: não corresponde a hardware físico.</p>}
      </section>

      {/* Só o estado (a data está no Histórico); o cartão inteiro abre a comparação do documento. */}
      <button
        type="button"
        className={`tx-info-block tx-info-doc ${verification.className}`}
        onClick={() => setComparing(true)}
        aria-label={`Documentação: ${verification.label}. Abrir a comparação do documento.`}
      >
        <h2>Documentação</h2>
        <span className="tx-info-action">{verification.label}</span>
      </button>

      <section className="tx-info-block tx-info-wide" aria-label="Dispositivo">
        <h2>Dispositivo</h2>
        {serial ? (
          <dl className="tx-info-rows">
            <div>
              <dt>Número de série</dt>
              <dd className="cc-mono">
                {serial}
                {isSimulated && <span className="tx-info-sim">Simulação</span>}
              </dd>
            </div>
            <div>
              <dt>Último contacto</dt>
              <dd>{formatDateTime(device?.lastContactAt)}</dd>
            </div>
            <div>
              <dt>Último GNSS</dt>
              <dd>{formatDateTime(device?.lastGnssAt)}</dd>
            </div>
          </dl>
        ) : (
          <p className="tx-info-note">Sem dispositivo associado.</p>
        )}
      </section>

      {startLock !== null && (
        <StartLockDialog
          vehicle={vehicle}
          lock={startLock}
          onClose={() => setStartLock(null)}
          onDone={() => { setStartLock(null); onVehicleChanged(); }}
        />
      )}

      {comparing && (
        <DocumentCompareDialog
          vehicle={vehicle}
          onClose={() => setComparing(false)}
          onChanged={onVehicleChanged}
        />
      )}
    </div>
  );
}
