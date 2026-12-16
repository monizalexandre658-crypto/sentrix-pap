import { useEffect, useState } from "react";
import { PAYMENT_METHODS, euros, paymentDetails, type PayableOrder, type PaymentDetails } from "../../services/bookings";
import "./booking.css";
import { toast } from "../../lib/toast";

const PROOF_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const PROOF_MAX = 5 * 1024 * 1024;

const groups = (iban: string) => iban.replace(/(.{4})(?=.)/g, "$1 ");

function CopyLine({ label, shown, value }: { label: string; shown: string; value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(value); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* sem acesso: o texto seleciona-se à mão */ }
  }
  return (
    <div className="bk-payto-row">
      <span><span className="bk-faint">{label}</span><strong>{shown}</strong></span>
      <button type="button" className="cc-button" onClick={() => void copy()} aria-label={`Copiar ${label}`}>{copied ? "Copiado" : "Copiar"}</button>
    </div>
  );
}

// Para onde pagar. Vem sempre do servidor, nunca do texto de um email.
function PayTo() {
  const [details, setDetails] = useState<PaymentDetails | null>(null);
  useEffect(() => {
    let alive = true;
    paymentDetails().then((d) => { if (alive) setDetails(d); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  if (!details) return null;
  return (
    <div className="bk-payto">
      {details.mbwayPhone && <CopyLine label="MB WAY" shown={details.mbwayPhone.replace(/(\d{3})(?=\d)/g, "$1 ")} value={details.mbwayPhone} />}
      {details.iban && <CopyLine label={`IBAN · ${details.ibanHolder}`} shown={groups(details.iban)} value={details.iban} />}
    </div>
  );
}

// Encomenda (da marcação ou da anuidade): total, estado e envio do comprovativo. Quem a dá como paga é a administração.
export default function PaymentProof({ order, upload, onChanged }: {
  order: PayableOrder | null; upload: (file: File, method: string) => Promise<void>; onChanged: () => void;
}) {
  const [method, setMethod] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!order || order.cancelledAt) return null;

  async function send(file: File | undefined) {
    if (!file) return;
    if (!PROOF_TYPES.includes(file.type)) { setError("Escolha uma imagem (JPEG, PNG ou WebP) ou um PDF."); return; }
    if (file.size > PROOF_MAX) { setError("O ficheiro é demasiado grande (máximo 5 MB)."); return; }
    setBusy(true);
    setError("");
    try {
      await upload(file, order!.paymentMethod ?? method);
      toast.success("Comprovativo enviado. A SentriX vai confirmar o pagamento.");
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível enviar o comprovativo.");
    } finally {
      setBusy(false);
    }
  }

  const ready = Boolean(order.paymentMethod || method) && !busy;
  return (
    <div className="bk-order">
      <p className="bk-line"><strong>{euros(order.totalCents)}</strong> <span className="bk-faint">IVA incluído · {order.number}</span></p>
      {order.paidAt ? (
        <p className="bk-line bk-status-ok">Pago{order.paymentMethod ? ` por ${order.paymentMethod}` : ""}. O comprovativo da SentriX está em Documentos.</p>
      ) : (
        <>
          <p className="bk-line bk-faint">
            {order.proofUploadedAt
              ? "Comprovativo enviado. A SentriX vai confirmar o pagamento."
              : "Depois de pagar, envie aqui o comprovativo (imagem ou PDF até 5 MB)."}
          </p>
          {!order.proofUploadedAt && <PayTo />}
          {!order.paymentMethod && (
            <label className="cc-field"><span>Como pagou</span>
              <select value={method} onChange={(e) => setMethod(e.target.value)} disabled={busy}>
                <option value="">Escolha</option>
                {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
              </select></label>
          )}
          <label className={`cc-button bk-file${ready ? "" : " bk-file-off"}`}>
            {busy ? "A enviar..." : order.proofUploadedAt ? "Substituir comprovativo" : "Enviar comprovativo"}
            <input type="file" accept={PROOF_TYPES.join(",")} disabled={!ready}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void send(f); }} />
          </label>
        </>
      )}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
    </div>
  );
}
