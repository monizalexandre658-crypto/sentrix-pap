import { useState, type FormEvent } from "react";
import { clearTheft } from "../../services/vehicles";
import type { Vehicle } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import { PinPrompt } from "../common/PinPad";

interface ClearTheftDialogProps {
  vehicle: Vehicle;
  onClose: () => void;
  onDone: () => void;
}

export default function ClearTheftDialog({ vehicle, onClose, onDone }: ClearTheftDialogProps) {
  const [askPin, setAskPin] = useState(false);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setAskPin(true);
  }

  return (
    <Dialog title="Terminar a declaração de roubo?" onClose={onClose}>
      <form className="cc-dialog-body" onSubmit={handleSubmit}>
        <p className="cc-dialog-lead">
          Confirme com o seu PIN que recuperou o veículo <strong>{vehicle.plate}</strong>. A declaração continua no histórico.
        </p>

        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cc-primary-button">
            Terminar declaração
          </button>
        </div>
      </form>
      {askPin && <PinPrompt hint="Para terminar a declaração de roubo." onPin={async (pin) => { await clearTheft(vehicle.id, pin); }} onDone={onDone} onCancel={() => setAskPin(false)} />}
    </Dialog>
  );
}
