import { useEffect, useState } from "react";
import QRCode from "qrcode";
import Dialog from "../common/Dialog";
import "../../pages/VerifyReport.css";
import { createReport, listReports, revokeReport, verificationUrl, type OccurrenceReport } from "../../services/reports";
import { shareTheftReports } from "../../services/account";
import { formatDateTime } from "../../lib/eventLabels";
import { publicOrigin, theftReportPeriod } from "../../lib/theftReport";
import type { Vehicle } from "../../types/vehicle";

/** Relatório ligado a uma declaração de roubo: logo a seguir a declarar, ou quando o veículo é recuperado. */
export interface TheftReportContext {
  declaredAt: string;
  stage: "declared" | "active" | "recovered";
}

interface ReportDialogProps {
  vehicle: Vehicle;
  onClose: () => void;
  theft?: TheftReportContext;
  onCreated?: () => void;
  /** Aberto pela barra de baixo: painel do lado esquerdo. */
  panel?: boolean;
}

// Na app Android a página corre em https://localhost: o link do QR usa o endereço do site (VITE_PUBLIC_URL).
const ORIGIN = publicOrigin(import.meta.env.VITE_PUBLIC_URL, window.location.origin);

const PERIODS = [
  { id: "24h", label: "Últimas 24 horas", ms: 24 * 3600_000 },
  { id: "7d", label: "Últimos 7 dias", ms: 7 * 86_400_000 },
  { id: "30d", label: "Últimos 30 dias", ms: 30 * 86_400_000 },
] as const;
type PeriodId = (typeof PERIODS)[number]["id"] | "theft";

const LEADS: Record<TheftReportContext["stage"], string> = {
  declared: "Roubo declarado. Gere já o relatório verificável para apresentar na esquadra: o QR prova que os eventos não foram alterados.",
  active: "O veículo continua dado como roubado. O relatório verificável cobre o roubo até agora.",
  recovered: "Veículo recuperado. Gere o relatório completo do roubo para o seguro, da declaração até agora.",
};

export default function ReportDialog({ vehicle, onClose, theft, onCreated, panel = false }: ReportDialogProps) {
  const [period, setPeriod] = useState<PeriodId>(theft ? "theft" : "24h");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<OccurrenceReport | null>(null);
  const [qr, setQr] = useState<{ url: string; data: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [history, setHistory] = useState<OccurrenceReport[]>([]);
  // Relatório de roubo: ao gerar, os PDF (de roubo e verificável) seguem por email para o dono e o contacto de emergência.
  const [pdfMail, setPdfMail] = useState<string>("");

  const url = report ? verificationUrl(ORIGIN, report) : "";
  // Pré-visualização do período (o pedido usa a hora do clique).
  const [openedAt] = useState(() => Date.now());
  const theftPeriod = theft ? theftReportPeriod(new Date(theft.declaredAt), new Date(openedAt)) : null;

  useEffect(() => {
    let active = true;
    listReports(vehicle.id).then((r) => { if (active) setHistory(r); }).catch(() => undefined);
    return () => { active = false; };
  }, [vehicle.id, report]);

  useEffect(() => {
    if (!url) return;
    let active = true;
    QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 2, width: 240 })
      .then((d) => { if (active) setQr({ url, data: d }); })
      .catch(() => { if (active) setQr(null); });
    return () => { active = false; };
  }, [url]);
  // Só mostra o QR que corresponde ao link atual (evita mostrar o de um relatório anterior).
  const qrData = qr && qr.url === url ? qr.data : "";

  async function generate() {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const to = new Date();
      const p = PERIODS.find((x) => x.id === period);
      const from = p ? new Date(to.getTime() - p.ms) : theftReportPeriod(new Date(theft!.declaredAt), to).from;
      setReport(await createReport(vehicle.id, from, to));
      onCreated?.();
      if (theft) {
        setPdfMail("A enviar os relatórios em PDF por email...");
        shareTheftReports(vehicle.id)
          .then((r) => setPdfMail(r.status === "ALREADY_SENT"
            ? "Os relatórios em PDF já tinham sido enviados há menos de 2 minutos."
            : r.to
              ? `Relatórios em PDF enviados por email para ${r.to} e para si (${r.owner}).`
              : `Relatórios em PDF enviados por email para si (${r.owner}). Indique um contacto de emergência para ele também os receber.`))
          .catch((err) => setPdfMail(err instanceof Error ? `Os PDF não foram enviados: ${err.message}` : "Os PDF não foram enviados."));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível criar o relatório.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(url); setCopied(true); }
    catch { setCopied(false); }
  }

  async function revoke(r: OccurrenceReport) {
    try {
      await revokeReport(vehicle.id, r.id);
      setHistory((h) => h.map((x) => (x.id === r.id ? { ...x, revokedAt: new Date().toISOString() } : x)));
      if (report?.id === r.id) setReport(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível retirar o relatório.");
    }
  }

  return (
    <Dialog title="Relatório de ocorrência" onClose={onClose} busy={busy} panel={panel}>
      <div className="cc-dialog-body">
        {theft && <p className="cc-dialog-lead rp-theft-lead">{LEADS[theft.stage]}</p>}
        <p className="cc-dialog-lead">
          Um relatório verificável dos eventos de <strong>{vehicle.plate}</strong>. Quem ler o QR (polícia, perito,
          seguradora) confirma no próprio browser que nenhum evento foi alterado ou apagado.
        </p>

        {!report && (
          <>
            <label className="cc-field">
              <span>Período</span>
              <select value={period} onChange={(e) => setPeriod(e.target.value as PeriodId)} disabled={busy}>
                {theft && <option value="theft">Período do roubo (desde 24 h antes da declaração)</option>}
                {PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </label>
            {period === "theft" && theftPeriod && (
              <p className="cc-dialog-note">
                De {formatDateTime(theftPeriod.from.toISOString())} até agora.
                {theftPeriod.clamped && " O roubo dura há mais de 31 dias (o máximo de um relatório): ficam os últimos 31 dias."}
              </p>
            )}
            <p className="cc-dialog-note">
              O link mostra as posições e os eventos deste período a quem o tiver. Partilhe-o só com quem precisa;
              pode retirá-lo a qualquer momento.
            </p>
          </>
        )}

        {report && pdfMail && <p className="cc-report-delivery" role="status">{pdfMail}</p>}
        {report && (
          <div className="rp-result">
            {qrData ? <img className="rp-qr" src={qrData} alt="Código QR do relatório" width={240} height={240} /> : <p>A desenhar o QR...</p>}
            <p className="rp-meta">
              {report.events} eventos · {formatDateTime(report.periodStart)} a {formatDateTime(report.periodEnd)}
            </p>
            <label className="cc-field">
              <span>Link de verificação</span>
              <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
            </label>
            <p className="cc-dialog-note">
              Código de integridade (fica no QR, fora do servidor): <code className="rp-hash">{report.headHash.slice(0, 16)}…</code>
            </p>
          </div>
        )}

        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

        <div className="cc-dialog-actions">
          {!panel && <button type="button" className="cc-button" onClick={onClose} disabled={busy}>Fechar</button>}
          {report ? (
            <>
              <button type="button" className="cc-button" onClick={() => void copy()}>{copied ? "Link copiado" : "Copiar link"}</button>
              <button type="button" className="cc-primary-button" onClick={() => { setReport(null); setError(""); }}>Novo relatório</button>
            </>
          ) : (
            <button type="button" className="cc-primary-button" onClick={() => void generate()} disabled={busy}>
              {busy ? "A selar e assinar..." : "Gerar relatório"}
            </button>
          )}
        </div>

        {history.length > 0 && (
          <details className="rp-history">
            <summary>Relatórios anteriores ({history.length})</summary>
            <ul>
              {history.map((r) => (
                <li key={r.id}>
                  <span>{formatDateTime(r.createdAt)} · {r.events} eventos</span>
                  {r.revokedAt
                    ? <span className="rp-revoked">retirado</span>
                    : <button type="button" className="cc-button" onClick={() => void revoke(r)}>Retirar</button>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Dialog>
  );
}
