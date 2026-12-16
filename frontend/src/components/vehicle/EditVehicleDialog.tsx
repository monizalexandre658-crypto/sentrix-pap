import { useState, type FormEvent } from "react";
import { updateVehicle } from "../../services/vehicles";
import type { Vehicle, VehicleFormValues } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import VehicleFields from "./VehicleFields";

interface EditVehicleDialogProps {
  vehicle: Vehicle;
  onClose: () => void;
  onSaved: () => void;
}

export default function EditVehicleDialog({ vehicle, onClose, onSaved }: EditVehicleDialogProps) {
  const [values, setValues] = useState<VehicleFormValues>({
    brand: vehicle.brand,
    model: vehicle.model,
    plate: vehicle.plate,
    color: vehicle.color ?? "",
    nickname: vehicle.nickname ?? "",
    year: vehicle.year ? String(vehicle.year) : "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");

    try {
      await updateVehicle(vehicle.id, values);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível guardar as alterações.");
      setSubmitting(false);
    }
  }

  return (
    <Dialog title="Editar veículo" onClose={onClose} busy={submitting}>
      <form className="cc-dialog-body" onSubmit={handleSubmit}>
        <VehicleFields values={values} onChange={setValues} disabled={submitting} />

        <p className="cc-field-help">
          Dispositivo associado: <span className="cc-mono">{vehicle.device?.serial ?? "nenhum"}</span>. O número de série não é editável.
        </p>

        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={submitting}>Cancelar</button>
          <button type="submit" className="cc-primary-button" disabled={submitting}>
            {submitting ? "A guardar..." : "Guardar alterações"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
