import { useState, type FormEvent } from "react";
import { setStartLock } from "../../services/vehicles";
import type { Vehicle } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import { toast } from "../../lib/toast";

interface StartLockDialogProps {
  vehicle: Vehicle;
  lock: boolean;
  onClose: () => void;
  onDone: () => void;
}

// Imobilizador (só o arranque): pedir ou retirar o bloqueio, sempre com o PIN.
export default function StartLockDialog({ vehicle, lock, onClose, onDone }: StartLockDialogProps) {
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await setStartLock(vehicle.id, lock, pin);
      // Confirma que o pedido seguiu; o estado no painel só muda quando o dispositivo o aplicar.
      toast.success(lock ? "Bloqueio do arranque pedido." : "Desbloqueio do arranque pedido.");
      onDone();
    } catch (err) {
      setPin("");
      setError(err instanceof Error ? err.message : "Não foi possível enviar o pedido.");
      setSubmitting(false);
    }
  }

  return (
    <Dialog title={lock ? "Bloquear o arranque?" : "Desbloquear o arranque?"} onClose={onClose} busy={submitting}>
      <form className="cc-dialog-body" onSubmit={handleSubmit}>
        {lock ? (
          <>
            <p className="cc-dialog-lead">
              O dispositivo do <strong>{vehicle.plate}</strong> passa a impedir o motor de arranque.
            </p>
            <ul className="cc-dialog-list">
              <li>Nunca desliga o motor com o carro em andamento: só corta o arranque.</li>
              <li>
                Liga-se quando o carro estiver desligado e parado há 1 minuto e alguém abrir a porta, ou ao fim de
                5 minutos parado.
              </li>
              <li>Pode desbloquear aqui com o PIN, ou junto ao carro com a chave do telemóvel, mesmo sem rede.</li>
            </ul>
          </>
        ) : (
          <p className="cc-dialog-lead">
            O arranque do <strong>{vehicle.plate}</strong> volta a ficar livre na próxima ligação do dispositivo.
          </p>
        )}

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
            {submitting ? "A enviar..." : lock ? "Bloquear arranque" : "Desbloquear"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
