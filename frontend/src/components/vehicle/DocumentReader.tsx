import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { checkDocumentFile } from "../../lib/documentExtraction";

type Phase = "idle" | "uploading" | "processing";

export interface DocumentReadOptions {
  signal: AbortSignal;
  onUploaded: () => void;
}

interface DocumentReaderProps<T> {
  intro: string;
  actionLabel: string;
  secondary: { label: string; onClick: () => void };
  read: (file: File, options: DocumentReadOptions) => Promise<T>;
  onResult: (result: T) => void;
  onBusyChange: (busy: boolean) => void;
}

function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function DocumentReader<T>({ intro, actionLabel, secondary, read, onResult, onBusyChange }: DocumentReaderProps<T>) {
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const busy = phase !== "idle";

  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  function choose(next: File | undefined) {
    if (inputRef.current) inputRef.current.value = "";
    if (!next) return;
    const problem = checkDocumentFile(next);
    setError(problem ?? "");
    setFile(problem ? null : next);
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (!busy) choose(event.dataTransfer.files[0]);
  }

  const start = useCallback(async () => {
    if (!file) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setError("");
    setPhase("uploading");

    try {
      const result = await read(file, {
        signal: controller.signal,
        onUploaded: () => setPhase("processing"),
      });
      setPhase("idle");
      onResult(result);
    } catch (err) {
      setPhase("idle");
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Não foi possível ler o documento.");
    }
  }, [file, read, onResult]);

  return (
    <div className="cc-dialog-body">
      <p className="cc-field-help">{intro}</p>

      <label
        className={`cc-dropzone${dragging ? " is-dragging" : ""}${busy ? " is-busy" : ""}`}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="cc-dropzone-input"
          disabled={busy}
          onChange={(event) => choose(event.target.files?.[0])}
        />
        {file ? (
          <>
            <strong className="cc-dropzone-name">{file.name}</strong>
            <span>{formatSize(file.size)}{busy ? "" : " · Clique para substituir"}</span>
          </>
        ) : (
          <>
            <strong>Selecionar PDF</strong>
            <span>Ou arraste o ficheiro para aqui. Máximo de 10 MB e 5 páginas.</span>
          </>
        )}
      </label>

      {busy && (
        <p className="cc-document-progress" role="status">
          <span className="cc-spinner" aria-hidden="true" />
          {phase === "uploading" ? "A enviar o documento..." : "A ler o documento. Pode demorar até um minuto."}
        </p>
      )}

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      <div className="cc-dialog-actions">
        {busy ? (
          <button type="button" className="cc-button" onClick={() => controllerRef.current?.abort()}>Cancelar leitura</button>
        ) : (
          <>
            <button type="button" className="cc-button" onClick={secondary.onClick}>{secondary.label}</button>
            {file && <button type="button" className="cc-button" onClick={() => { setFile(null); setError(""); }}>Remover ficheiro</button>}
            <button type="button" className="cc-primary-button" disabled={!file} onClick={start}>
              {error && file ? "Tentar novamente" : actionLabel}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
