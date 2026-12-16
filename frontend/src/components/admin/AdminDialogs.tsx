import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import Dialog from "../common/Dialog";
import { ApiError } from "../../services/api";
import { adminApi, formatDate, type IssuedCode } from "../../services/admin";

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "Não foi possível concluir a ação. Tente novamente.";
}

interface PinDialogProps {
  title: string;
  lead: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  children?: ReactNode;
  onClose: () => void;
  // Recebe o PIN; se lançar um erro, a mensagem fica no diálogo e o PIN é apagado.
  onConfirm: (pin: string) => Promise<void>;
}

// Toda a ação de administração que altera dados confirma-se com o PIN de 6 dígitos.
export function PinDialog({ title, lead, confirmLabel, danger, children, onClose, onConfirm }: PinDialogProps) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onConfirm(pin);
    } catch (err) {
      setError(errorText(err));
      setPin("");
      setBusy(false);
    }
  }

  return (
    <Dialog title={title} onClose={onClose} busy={busy}>
      <form className="cc-dialog-body" onSubmit={submit}>
        <div className="cc-dialog-lead">{lead}</div>
        {children}
        <label className="cc-field">
          <span>O seu PIN de 6 dígitos</span>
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
            disabled={busy}
          />
        </label>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className={`cc-primary-button${danger ? " adm-danger-button" : ""}`} disabled={busy || pin.length !== 6}>
            {busy ? "A confirmar..." : confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

// Confirmação simples, sem PIN (área do instalador: só email e palavra-passe).
export function ConfirmDialog({ title, lead, confirmLabel, onClose, onConfirm }: Omit<PinDialogProps, "onConfirm" | "children" | "danger"> & { onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Dialog title={title} onClose={onClose} busy={busy}>
      <div className="cc-dialog-body">
        <div className="cc-dialog-lead">{lead}</div>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={busy}>Voltar</button>
          <button type="button" className="cc-primary-button" onClick={confirm} disabled={busy}>
            {busy ? "A confirmar..." : confirmLabel}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// O código só existe nesta resposta: o servidor guarda apenas o hash. Mostra-o com QR e cópia.
// Guarda o PDF com um nome de ficheiro. O PDF vem em base64 para o código nunca ir num endereço.
export function saveBase64Pdf(base64: string, filename: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function IssuedCodeDialog({ issued, onClose }: { issued: IssuedCode; onClose: () => void }) {
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const [printed, setPrinted] = useState(false);

  async function printLabel() {
    setPrinting(true);
    setPrintError(null);
    try {
      const { filename, pdf } = await adminApi.label(issued.deviceId, issued.code);
      saveBase64Pdf(pdf, filename);
      setPrinted(true);
    } catch (err) {
      setPrintError(errorText(err));
    } finally {
      setPrinting(false);
    }
  }

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(issued.qrPayload, { errorCorrectionLevel: "M", margin: 1, width: 220, color: { dark: "#0a0f1c", light: "#ffffff" } })
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(null));
    return () => { alive = false; };
  }, [issued.qrPayload]);

  async function copy(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopied(null);
    }
  }

  return (
    <Dialog title="Código de associação" onClose={onClose}>
      <div className="cc-dialog-body adm-issued">
        <div className="adm-issued-warning" role="note">
          Guarde este código agora. O servidor só guarda uma impressão digital dele e não o volta a mostrar.
        </div>
        <div className="adm-issued-grid">
          <div className="adm-issued-qr">
            {qr ? <img src={qr} alt={`QR de associação do dispositivo ${issued.serial}`} width={180} height={180} /> : <span>QR indisponível</span>}
          </div>
          <dl className="adm-issued-fields">
            <div>
              <dt>Número de série</dt>
              <dd>
                <code>{issued.serial}</code>
                <button type="button" className="adm-copy" onClick={() => copy("serial", issued.serial)}>
                  {copied === "serial" ? "Copiado" : "Copiar"}
                </button>
              </dd>
            </div>
            <div>
              <dt>Código de associação</dt>
              <dd>
                <code className="adm-code">{issued.code}</code>
                <button type="button" className="adm-copy" onClick={() => copy("code", issued.code)}>
                  {copied === "code" ? "Copiado" : "Copiar"}
                </button>
              </dd>
            </div>
            <div>
              <dt>Válido até</dt>
              <dd>{formatDate(issued.expiresAt)} · uso único</dd>
            </div>
          </dl>
        </div>
        {printError && <div className="cc-dialog-error" role="alert"><p>{printError}</p></div>}
        {printed && <p className="adm-note">Etiqueta descarregada (A6). Imprima-a e guarde o cartão dentro da caixa.</p>}
        <div className="cc-dialog-actions adm-issued-actions">
          <button type="button" className="cc-button" onClick={printLabel} disabled={printing}>
            {printing ? "A gerar..." : "Imprimir etiqueta (PDF)"}
          </button>
          <button type="button" className="cc-primary-button" onClick={onClose}>Já guardei</button>
        </div>
      </div>
    </Dialog>
  );
}
