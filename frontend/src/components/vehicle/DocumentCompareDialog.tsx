import { useCallback, useState } from "react";
import { compareVehicleDocument } from "../../services/vehicles";
import type { Vehicle, VehicleDocumentComparison } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import ComparisonTable from "./ComparisonTable";
import DocumentReader, { type DocumentReadOptions } from "./DocumentReader";

const OUTCOME_CLASSES: Record<VehicleDocumentComparison["outcome"], string> = {
  verified: "is-ok",
  rejected: "is-alert",
  inconclusive: "is-warn",
};

interface DocumentCompareDialogProps {
  vehicle: Vehicle;
  onClose: () => void;
  onChanged: () => void;
}

export default function DocumentCompareDialog({ vehicle, onClose, onChanged }: DocumentCompareDialogProps) {
  const [comparison, setComparison] = useState<VehicleDocumentComparison | null>(null);
  const [changed, setChanged] = useState(false);
  const [reading, setReading] = useState(false);

  const read = useCallback(
    (file: File, options: DocumentReadOptions) => compareVehicleDocument(vehicle.id, file, options),
    [vehicle.id],
  );

  const handleResult = useCallback((result: VehicleDocumentComparison) => {
    setComparison(result);
    setChanged(true);
  }, []);

  // Só atualiza ao fechar: recarregar o veículo agora podia fechar o resultado antes de ser lido.
  function close() {
    onClose();
    if (changed) onChanged();
  }

  return (
    <Dialog title="Comparar com o documento" onClose={close} busy={reading}>
      {comparison ? (
        <div className="cc-dialog-body">
          <p className={`cc-compare-outcome ${OUTCOME_CLASSES[comparison.outcome]}`} role="status">
            {comparison.message}
          </p>

          {comparison.rows.length > 0 && <ComparisonTable rows={comparison.rows} />}

          <p className="cc-field-help">
            A comparação indica se os dados coincidem com este PDF. Não prova que o PDF é autêntico.
          </p>

          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => setComparison(null)}>Comparar outro PDF</button>
            <button type="button" className="cc-primary-button" onClick={close}>Fechar</button>
          </div>
        </div>
      ) : (
        <DocumentReader
          intro={`Carregue o PDF do documento de ${vehicle.plate}. Vamos comparar a matrícula, a marca, o modelo e, se existirem, a cor, o ano e o país. O PDF não é guardado.`}
          actionLabel="Comparar"
          secondary={{ label: "Cancelar", onClick: close }}
          read={read}
          onResult={handleResult}
          onBusyChange={setReading}
        />
      )}
    </Dialog>
  );
}
