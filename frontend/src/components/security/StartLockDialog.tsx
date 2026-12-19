import { useState, type FormEvent } from "react";
import { setStartLock } from "../../services/vehicles";
import type { Vehicle } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import { PinPrompt } from "../common/PinPad";
import { toast } from "../../lib/toast";

interface StartLockDialogProps {
  vehicle: Vehicle;
  lock: boolean;
  onClose: () => void;
  onDone: () => void;
}

// Imobilizador (só o arranque): pedir ou retirar o bloqueio, sempre com o PIN.
export default function StartLockDialog({ vehicle, lock, onClose, onDone }: StartLockDialogProps) {
  const [askPin, setAskPin] = useState(false);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setAskPin(true);
  }

  function handleDone() {
    // Confirma que o pedido seguiu; o estado no painel só muda quando o dispositivo o aplicar.
    toast.success(lock ? "Bloqueio do arranque pedido." : "Desbloqueio do arranque pedido.");
    onDone();
  }

  return (
    <Dialog title={lock ? "Bloquear o arranque?" : "Desbloquear o arranque?"} onClose={onClose}>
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

        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cc-primary-button">
            {lock ? "Bloquear arranque" : "Desbloquear"}
          </button>
        </div>
      </form>
      {askPin && <PinPrompt hint={lock ? "Para bloquear o arranque." : "Para desbloquear o arranque."} onPin={async (pin) => { await setStartLock(vehicle.id, lock, pin); }} onDone={handleDone} onCancel={() => setAskPin(false)} />}
    </Dialog>
  );
}
