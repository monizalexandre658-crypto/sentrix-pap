import { useState, type FormEvent } from "react";
import { clearTheft } from "../../services/vehicles";
import type { Vehicle } from "../../types/vehicle";
import Dialog from "../common/Dialog";

interface ClearTheftDialogProps {
  vehicle: Vehicle;
  onClose: () => void;
  onDone: () => void;
}

export default function ClearTheftDialog({ vehicle, onClose, onDone }: ClearTheftDialogProps) {
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");

    try {
      await clearTheft(vehicle.id, pin);
      onDone();
    } catch (err) {
      setPin("");
      setError(err instanceof Error ? err.message : "Não foi possível terminar a declaração.");
      setSubmitting(false);
    }
  }

  return (
    <Dialog title="Terminar a declaração de roubo?" onClose={onClose} busy={submitting}>
      <form className="cc-dialog-body" onSubmit={handleSubmit}>
        <p className="cc-dialog-lead">
          Confirme com o seu PIN que recuperou o veículo <strong>{vehicle.plate}</strong>. A declaração continua no histórico.
        </p>

        <label className="cc-field">
          <span>PIN de 6 dígitos</span>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            pattern="\d{6}"
            maxLength={6}
            required
            autoFocus
            value={pin}
            onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
            disabled={submitting}
          />
        </label>

        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={submitting}>Cancelar</button>
          <button type="submit" className="cc-primary-button" disabled={submitting || pin.length !== 6}>
            {submitting ? "A confirmar..." : "Terminar declaração"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
