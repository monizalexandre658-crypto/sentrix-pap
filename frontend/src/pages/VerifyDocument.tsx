import { useEffect, useState } from "react";
import "./VerifyReport.css";
import "./VerifyDocument.css";
import { verifyDocument, type PublicDocument, type Verdict } from "../services/documents";

// Página pública (sem sessão) aberta pelo QR dos documentos: /documento/<token>.
// O servidor confirma a assinatura (Ed25519) e a ligação ao documento anterior do mesmo dispositivo. Mostra só o
// essencial para comparar com o PDF ou o papel: sem nomes, moradas nem contactos (matrícula mascarada).

const DATE = new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeStyle: "short" });
const DAY = new Intl.DateTimeFormat("pt-PT", { dateStyle: "long" });

const VERDICT: Record<Verdict, { ok: boolean; title: string; detail: string }> = {
  VALID: { ok: true, title: "Documento autêntico", detail: "Foi emitido pelo SentriX, a assinatura confirma o conteúdo e está ligado aos documentos anteriores deste dispositivo." },
  ALTERED: { ok: false, title: "Documento alterado", detail: "O conteúdo guardado já não corresponde ao que foi assinado." },
  BAD_SIGNATURE: { ok: false, title: "Assinatura inválida", detail: "A assinatura do SentriX não confirma este documento." },
  CHAIN_BROKEN: { ok: false, title: "Cadeia quebrada", detail: "Um documento anterior deste dispositivo foi alterado ou apagado depois de este ser emitido." },
  REVOKED: { ok: false, title: "Documento retirado", detail: "Este documento foi anulado e já não é válido." },
};

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; doc: PublicDocument };

export default function VerifyDocument({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let active = true;
    verifyDocument(token)
      .then((doc) => {
        if (!active) return;
        setState(doc ? { kind: "done", doc } : { kind: "error", message: "Documento não encontrado. Confirme o link ou o QR." });
      })
      .catch(() => active && setState({ kind: "error", message: "Não foi possível verificar o documento. Tente mais tarde." }));
    return () => { active = false; };
  }, [token]);

  if (state.kind === "loading") return <main className="vr-page vd-page"><p className="vr-muted">A verificar o documento…</p></main>;
  if (state.kind === "error") return <main className="vr-page vd-page"><h1>Documento SentriX</h1><p className="vr-muted">{state.message}</p></main>;

  const { doc } = state;
  const v = VERDICT[doc.verdict];
  const s = doc.summary;
  const rows: Array<[string, string | null]> = [
    ["Número", doc.number],
    ["Emitido", DATE.format(new Date(doc.issuedAt))],
    ["Dispositivo", s.deviceSerial],
    ["Veículo", [s.vehicle, s.plate].filter(Boolean).join(" · ") || null],
    ["Instalação", s.installationNumber],
    ["Concluída pelo técnico", s.installedAt ? DATE.format(new Date(s.installedAt)) : null],
    ["Confirmada pelo cliente", s.acceptedAt ? DATE.format(new Date(s.acceptedAt)) : null],
    ["Garantia até", s.warrantyUntil ? DAY.format(new Date(s.warrantyUntil)) : null],
  ];

  return (
    <main className="vr-page vd-page">
      <header className="vr-head">
        <p className="vr-eyebrow">SentriX · verificação de documento</p>
        <h1>{doc.kindLabel}</h1>
        {s.notAnInvoice && <p className="vr-warn">Este documento não serve de fatura.</p>}
      </header>

      <section className={`vr-verdict ${v.ok ? "vr-ok" : "vr-bad"}`} role="status">
        <strong>{v.title}</strong>
        <p>{v.detail}</p>
      </section>

      <dl className="vd-facts">
        {rows.filter(([, value]) => value).map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>

      <footer className="vr-foot">
        <p>
          Como funciona: cada documento é assinado pelo servidor SentriX ({doc.proof.algorithm}, chave {doc.proof.signerKeyId}) e
          ligado ao anterior do mesmo dispositivo por um código SHA-256. Alterar ou apagar um documento muda o resultado.
          Compare o código abaixo com o que vem impresso no PDF.
        </p>
        <p className="vd-hash">SHA-256: {doc.proof.payloadHash}</p>
        <p>Por privacidade, esta página não mostra nomes, moradas nem contactos.</p>
      </footer>
    </main>
  );
}
