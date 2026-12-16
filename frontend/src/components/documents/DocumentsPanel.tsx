import { useCallback, useEffect, useState } from "react";
import { documentPdf, listDocuments, type CustomerDocument } from "../../services/documents";
import Icon, { type IconName } from "../common/Icon";
import Skeleton from "../common/Skeleton";

const DATE = new Intl.DateTimeFormat("pt-PT", { dateStyle: "medium" });
const EUR = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" });

const KIND_ICON: Record<CustomerDocument["kind"], IconName> = {
  INSTALLATION_CERTIFICATE: "wrench",
  WARRANTY: "shield",
  ORDER_RECEIPT: "list",
};

// Guarda o PDF no dispositivo (no navegador, como uma transferência normal).
function savePdf(base64: string, filename: string) {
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

// Documentos do processo digital: certificado de instalação, garantia e comprovativos de encomenda.
// Cada um é assinado e tem uma página de verificação pública (o QR do PDF abre-a).
export default function DocumentsPanel() {
  const [docs, setDocs] = useState<CustomerDocument[] | null>(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      setDocs(await listDocuments());
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível carregar os documentos.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function download(doc: CustomerDocument) {
    setBusyId(doc.id);
    try {
      const { filename, pdf } = await documentPdf(doc.id);
      savePdf(pdf, filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível obter o PDF.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="dc-panel">
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {!docs && !error && <Skeleton variant="card" count={3} label="A carregar os documentos…" />}
      {docs && docs.length === 0 && (
        <p className="cc-muted">Ainda não tem documentos. O certificado e a garantia aparecem aqui quando confirmar a instalação.</p>
      )}
      {docs && docs.length > 0 && (
        <ul className="dc-list">
          {docs.map((d) => (
            <li key={d.id} className="dc-item">
              <span className="dc-item-icon" aria-hidden="true"><Icon name={KIND_ICON[d.kind]} size={18} /></span>
              <span className="dc-item-main">
                <strong>{d.kindLabel}</strong>
                <span className="dc-mono">{d.number}</span>
                <span className="dc-item-meta">
                  {DATE.format(new Date(d.createdAt))}
                  {d.plate ? ` · ${d.plate}` : ""}
                  {d.warrantyUntil ? ` · válida até ${DATE.format(new Date(d.warrantyUntil))}` : ""}
                  {d.totalCents !== null ? ` · ${EUR.format(d.totalCents / 100)}` : ""}
                  {d.revokedAt ? " · retirado" : ""}
                </span>
              </span>
              <span className="dc-item-actions">
                <button type="button" className="cc-button" onClick={() => void download(d)} disabled={busyId === d.id}>
                  {busyId === d.id ? "A gerar..." : "PDF"}
                </button>
                <a className="cc-button dc-link" href={d.verifyUrl} target="_blank" rel="noreferrer">Verificar</a>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="cc-field-help">
        Os documentos são assinados digitalmente: qualquer pessoa pode confirmar no link "Verificar" (ou no QR do PDF) que são
        autênticos e não foram alterados. Nenhum destes documentos é uma fatura.
      </p>
    </div>
  );
}
