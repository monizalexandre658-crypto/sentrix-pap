import "../occupant/occupant.css";
import { lazy, Suspense, useState, type FormEvent } from "react";
import {
  buildDocumentReview,
  countIdentified,
  formatDocumentDate,
  needsExplicitConfirmation,
  type FieldFlags,
} from "../../lib/documentExtraction";
import { checkDocumentFile } from "../../lib/documentExtraction";
import { ApiError } from "../../services/api";
import { createVehicle, extractVehicleDocument } from "../../services/vehicles";
import type { ClaimPayload } from "../../lib/claimPayload";
import type { ComparisonRow, Vehicle, VehicleDocumentExtraction, VehicleFormValues } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import ComparisonTable from "./ComparisonTable";
import DocumentReader, { type DocumentReadOptions } from "./DocumentReader";
import VehicleFields from "./VehicleFields";

const QrScanner = lazy(() => import("./QrScanner"));

const EMPTY: VehicleFormValues = { brand: "", model: "", plate: "", color: "", nickname: "", year: "" };

type Mode = "choose" | "document" | "form";

async function readDocument(file: File, options: DocumentReadOptions) {
  const extraction = await extractVehicleDocument(file, options);
  if (!extraction.recognized) {
    throw new Error("Lemos o documento, mas não encontrámos matrícula, marca nem modelo. Confirme que é o documento do veículo ou preencha os dados manualmente.");
  }
  return { extraction, file };
}

interface AddVehicleDialogProps {
  onClose: () => void;
  onCreated: (vehicle: Vehicle) => void;
}

export default function AddVehicleDialog({ onClose, onCreated }: AddVehicleDialogProps) {
  const [mode, setMode] = useState<Mode>("choose");
  const [values, setValues] = useState<VehicleFormValues>(EMPTY);
  const [extraction, setExtraction] = useState<VehicleDocumentExtraction | null>(null);
  const [flags, setFlags] = useState<FieldFlags>({});
  const [confirmed, setConfirmed] = useState(false);
  const [reading, setReading] = useState(false);
  const [serial, setSerial] = useState("");
  const [claimCode, setClaimCode] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [differences, setDifferences] = useState<ComparisonRow[]>([]);

  function chooseDocument(file: File | undefined) {
    if (!file) return;
    const problem = checkDocumentFile(file);
    setError(problem ?? "");
    setDifferences([]);
    if (!problem) setDocumentFile(file);
  }

  function handleScan(payload: ClaimPayload) {
    setSerial(payload.serial);
    setClaimCode(payload.code);
    setScanned(true);
    setScanning(false);
    setError("");
  }

  function startManual() {
    setExtraction(null);
    setFlags({});
    setValues(EMPTY);
    setConfirmed(false);
    setDocumentFile(null);
    setDifferences([]);
    setError("");
    setMode("form");
  }

  function handleExtracted({ extraction: result, file }: { extraction: VehicleDocumentExtraction; file: File }) {
    const review = buildDocumentReview(result);
    setExtraction(result);
    setDocumentFile(file);
    setDifferences([]);
    setValues(review.values);
    setFlags(review.flags);
    setConfirmed(false);
    setError("");
    setMode("form");
  }

  function handleFieldEdited(key: keyof VehicleFormValues) {
    setFlags((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  const mustConfirm = needsExplicitConfirmation(flags);
  const vin = extraction?.fields.vin;
  const firstRegistration = extraction?.fields.firstRegistrationDate;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!documentFile) {
      setError("Adicione o PDF do documento do veículo. Sem ele não é possível registar.");
      return;
    }
    setSubmitting(true);
    setError("");
    setDifferences([]);

    try {
      const created = await createVehicle({
        brand: values.brand,
        model: values.model,
        plate: values.plate,
        color: values.color || undefined,
        nickname: values.nickname || undefined,
        year: values.year ? Number(values.year) : undefined,
        country: extraction?.fields.country.value ?? undefined,
        deviceSerial: serial.trim().toUpperCase(),
        claimCode,
      }, documentFile);
      onCreated(created);
    } catch (err) {
      if (err instanceof ApiError && Array.isArray(err.rows)) {
        setDifferences(err.rows as ComparisonRow[]);
      }
      setError(err instanceof Error ? err.message : "Não foi possível adicionar o veículo.");
      setSubmitting(false);
    }
  }

  return (
    <Dialog title="Adicionar veículo" onClose={onClose} busy={submitting || reading}>
      {mode === "choose" && (
        <div className="cc-dialog-body">
          <p className="cc-field-help">Como quer indicar os dados do veículo?</p>
          <div className="cc-method-grid">
            <button type="button" className="cc-method" onClick={startManual}>
              <strong>Preencher manualmente</strong>
              <span>Escreve os dados e depois adiciona o PDF do documento.</span>
            </button>
            <button type="button" className="cc-method" onClick={() => setMode("document")}>
              <strong>Ler documento</strong>
              <span>Carrega o PDF e o SentriX preenche o que conseguir identificar.</span>
            </button>
          </div>
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={onClose}>Cancelar</button>
          </div>
        </div>
      )}

      {mode === "document" && (
        <DocumentReader
          intro="Carregue o PDF do documento do veículo, por exemplo o Certificado de Matrícula. Pode rever e corrigir tudo antes de adicionar. O PDF não é guardado."
          actionLabel="Ler documento"
          secondary={{ label: "Preencher manualmente", onClick: startManual }}
          read={readDocument}
          onResult={handleExtracted}
          onBusyChange={setReading}
        />
      )}

      {mode === "form" && (
        <form className="cc-dialog-body" onSubmit={handleSubmit}>
          {extraction && (
            <div className="cc-document-summary" role="status">
              <strong>Dados lidos do documento: {countIdentified(extraction)}</strong>
              <span>
                {Object.keys(flags).length > 0
                  ? "Reveja os campos assinalados. Os restantes podem ficar como estão."
                  : "Reveja os dados antes de adicionar."}
              </span>
              {(vin?.value || firstRegistration?.value) && (
                <dl className="cc-document-extra">
                  {firstRegistration?.value && (
                    <div><dt>1.ª matrícula</dt><dd>{formatDocumentDate(firstRegistration.value)}</dd></div>
                  )}
                  {vin?.value && (
                    <div><dt>N.º de quadro</dt><dd className="cc-mono">{vin.value}</dd></div>
                  )}
                  <div className="cc-document-extra-note">Apenas para conferência: estes dois dados não ficam guardados.</div>
                </dl>
              )}
            </div>
          )}

          {extraction?.alreadyRegistered && (
            <p className="cc-field-warning" role="alert">Já tem um veículo com esta matrícula. Confirme se é o documento certo.</p>
          )}

          <VehicleFields
            values={values}
            onChange={setValues}
            disabled={submitting}
            flags={flags}
            onFieldEdited={handleFieldEdited}
          />

          <fieldset className="cc-fieldset" disabled={submitting}>
            <legend>Documento do veículo (obrigatório)</legend>
            <p className="cc-field-help">
              Os dados acima têm de coincidir com este PDF. Sem documento, o veículo não é registado. O PDF não é guardado.
            </p>
            <label className="cc-dropzone cc-dropzone-compact">
              <input
                type="file"
                accept="application/pdf,.pdf"
                className="cc-dropzone-input"
                onChange={(event) => {
                  chooseDocument(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
              {documentFile ? (
                <>
                  <strong className="cc-dropzone-name">{documentFile.name}</strong>
                  <span>Clique para substituir</span>
                </>
              ) : (
                <>
                  <strong>Selecionar PDF</strong>
                  <span>Máximo de 10 MB e 5 páginas.</span>
                </>
              )}
            </label>
          </fieldset>

          <fieldset className="cc-fieldset" disabled={submitting}>
            <legend>Dispositivo SentriX</legend>
            <p className="cc-field-help">
              Leia o QR Code do dispositivo ou escreva os dados da etiqueta. O código só pode ser usado uma vez.
            </p>

            {scanning ? (
              <Suspense fallback={<p className="cc-muted">A preparar o leitor...</p>}>
                <QrScanner onResult={handleScan} onCancel={() => setScanning(false)} />
              </Suspense>
            ) : (
              <button type="button" className="cc-button" onClick={() => setScanning(true)}>
                Ler QR Code
              </button>
            )}

            {scanned && <p className="cc-field-ok" role="status">QR Code lido. Os dados serão validados ao adicionar.</p>}

            <div className="cc-field-grid">
              <label className="cc-field">
                <span>Número de série</span>
                <input
                  required
                  maxLength={32}
                  autoComplete="off"
                  className="cc-input-upper cc-mono"
                  value={serial}
                  onChange={(event) => setSerial(event.target.value)}
                />
              </label>
              <label className="cc-field">
                <span>Código de associação</span>
                <input
                  required
                  maxLength={24}
                  autoComplete="off"
                  spellCheck={false}
                  className="cc-input-upper cc-mono"
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  value={claimCode}
                  onChange={(event) => setClaimCode(event.target.value)}
                />
              </label>
            </div>
          </fieldset>

          {mustConfirm && (
            <label className="cc-document-confirm">
              <input
                type="checkbox"
                required
                checked={confirmed}
                disabled={submitting}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              <span>Confirmo que os campos assinalados estão corretos.</span>
            </label>
          )}

          {/* "Ninguém fica para trás" vem ligado: o dono fica a saber o que é antes de adicionar. */}
          <div className="cc-dialog-note oc-add-note" role="note">
            <strong>Ninguém fica para trás — ligado.</strong> Se o carro sentir alguém lá dentro (criança, idoso ou animal) depois
            de sair e se afastar, avisamo-lo logo; sem resposta, avisamos os seus guardiões e, em perigo, pedimos que liguem 112.
            Usa um radar, sem câmara nem microfone. Pode desligar em «Ocupantes», com o seu PIN.
          </div>

          {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
          {differences.length > 0 && <ComparisonTable rows={differences} />}

          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => setMode(extraction ? "document" : "choose")} disabled={submitting}>
              Voltar
            </button>
            <button type="button" className="cc-button" onClick={onClose} disabled={submitting}>Cancelar</button>
            <button type="submit" className="cc-primary-button" disabled={submitting}>
              {submitting ? "A comparar e associar..." : extraction ? "Confirmar e adicionar" : "Adicionar veículo"}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
