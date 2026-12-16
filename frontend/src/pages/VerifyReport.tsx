import { useEffect, useState } from "react";
import "./VerifyReport.css";
import { fetchPublicReport } from "../services/reports";
import {
  describeVerdict, headHashFromFragment, verifyReportChain, verifyReportSignature,
  type ChainVerdict, type PublicReportPayload, type SignatureVerdict,
} from "../lib/eventChain";
import { formatDateTime, getEventLabel } from "../lib/eventLabels";

// Página pública (sem sessão) aberta pelo QR: /verificar/<token>#h=<headHash>.
// Toda a verificação corre AQUI, no browser de quem lê o QR; o servidor só fornece os dados.

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "done"; payload: PublicReportPayload; verdict: ChainVerdict; signature: SignatureVerdict; qrHead?: string };

const SIGNATURE_TEXT: Record<SignatureVerdict, string> = {
  VALID: "Assinatura do servidor SentriX confirmada.",
  INVALID: "A assinatura do servidor não confirma estes dados.",
  UNSUPPORTED: "Este browser não verifica assinaturas Ed25519; a verificação da cadeia acima continua válida.",
  NO_KEY: "Relatório assinado com uma chave anterior do servidor; a verificação da cadeia acima continua válida.",
};

export default function VerifyReport({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let active = true;
    (async () => {
      const r = await fetchPublicReport(token);
      if (!active) return;
      if (r.status !== "OK") {
        const message = r.status === "REVOKED" ? "Este relatório foi retirado pelo dono do veículo."
          : r.status === "NOT_FOUND" ? "Relatório não encontrado. Confirme o link ou o QR."
          : "Não foi possível obter o relatório. Tente mais tarde.";
        return setState({ kind: "error", message });
      }
      const qrHead = headHashFromFragment(window.location.hash);
      const verdict = await verifyReportChain(r.payload, qrHead);
      const signature = await verifyReportSignature(r.payload.report);
      if (active) setState({ kind: "done", payload: r.payload, verdict, signature, qrHead });
    })().catch(() => { if (active) setState({ kind: "error", message: "Não foi possível verificar o relatório neste browser." }); });
    return () => { active = false; };
  }, [token]);

  if (state.kind === "loading") return <main className="vr-page"><p className="vr-muted">A verificar o relatório…</p></main>;
  if (state.kind === "error") return <main className="vr-page"><h1>Relatório de ocorrência</h1><p className="vr-muted">{state.message}</p></main>;

  const { report, events } = state.payload;
  const v = describeVerdict(state.verdict);
  const badSeq = !state.verdict.ok ? state.verdict.seq : undefined;
  const inPeriod = (iso?: string) => !!iso && iso >= report.periodStart && iso <= report.periodEnd;

  return (
    <main className="vr-page">
      <header className="vr-head">
        <p className="vr-eyebrow">SentriX · relatório de ocorrência</p>
        <h1>{report.brand} {report.model} · {report.plate}</h1>
        <p className="vr-muted">
          Período {formatDateTime(report.periodStart)} a {formatDateTime(report.periodEnd)} · emitido a {formatDateTime(report.createdAt)}
        </p>
      </header>

      <section className={`vr-verdict ${state.verdict.ok ? "vr-ok" : "vr-bad"}`} role="status">
        <strong>{v.title}</strong>
        <p>{v.detail}</p>
        {!state.qrHead && state.verdict.ok && (
          <p className="vr-warn">
            Este link não traz o código de integridade do QR: a verificação usou só o que o servidor diz ter assinado.
            Para a verificação completa, abra o relatório pelo QR original.
          </p>
        )}
        <p className="vr-sig">{SIGNATURE_TEXT[state.signature]}</p>
      </section>

      <div className="vr-table-wrap">
        <table className="vr-table">
          <thead><tr><th>N.º</th><th>Quando</th><th>Evento</th><th>Posição</th></tr></thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.seq} className={badSeq !== undefined && e.seq >= badSeq ? "vr-row-bad" : undefined}>
                <td className="vr-num">{e.seq}</td>
                <td>{e.missing ? "—" : formatDateTime(e.occurredAt)}{!e.missing && !inPeriod(e.occurredAt) && <span className="vr-tag">fora do período</span>}</td>
                <td>{e.missing ? <em>evento apagado</em> : getEventLabel(e.type ?? "")}</td>
                <td className="vr-num">{e.latitude != null && e.longitude != null ? `${e.latitude.toFixed(5)}, ${e.longitude.toFixed(5)}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <footer className="vr-foot">
        <p>
          Como funciona: cada evento foi selado numa cadeia de hashes (SHA-256) quando chegou ao servidor. Este browser
          recalculou a cadeia a partir dos dados acima e comparou o resultado com o código guardado no QR.
          Alterar ou apagar um evento depois de selado muda o resultado.
        </p>
        <p>
          Limites: a cadeia começa no servidor, quando o evento chega. Não prova, por si só, que o dispositivo enviou o
          evento, nem substitui a recolha de prova pelas autoridades.
        </p>
      </footer>
    </main>
  );
}
