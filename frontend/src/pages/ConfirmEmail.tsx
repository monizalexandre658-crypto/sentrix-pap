import DrawnCheck from "../components/common/DrawnCheck";
import { useEffect, useState } from "react";
import { API_URL } from "../services/api";
import "./VerifyEmail.css";

export interface ConfirmLink {
  userId: number;
  code: string;
}

/** Link do botão "Confirmar a conta" do email: #confirmar=<conta>.<código>. */
export function readConfirmLink(hash: string): ConfirmLink | null {
  const match = /^#confirmar=(\d{1,10})\.(\d{6})$/.exec(hash);
  return match ? { userId: Number(match[1]), code: match[2] } : null;
}

// Um código só serve uma vez: o pedido é feito uma única vez por link, mesmo que o ecrã seja desenhado de novo.
const requests = new Map<string, Promise<string>>();

function confirm(link: ConfirmLink): Promise<string> {
  const key = `${link.userId}.${link.code}`;
  let request = requests.get(key);
  if (!request) {
    request = fetch(`${API_URL}/api/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(link),
    }).then(async (res) => {
      if (res.ok) return "";
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      return data.message || "Este link já foi usado ou expirou.";
    }).catch(() => {
      requests.delete(key);
      return "Erro de ligação. Abra o link do email outra vez.";
    });
    requests.set(key, request);
  }
  return request;
}

export default function ConfirmEmail({ link, onContinue }: { link: ConfirmLink; onContinue: () => void }) {
  // null: a confirmar; "": confirmado; texto: o que correu mal.
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void confirm(link).then((message) => { if (alive) setResult(message); });
    return () => { alive = false; };
  }, [link]);

  const ok = result === "";
  return (
    <div className="verify-root">
      <div className="verify-form-panel">
        <div className={`verify-form-inner verify-done${ok ? " is-ok" : ""}`} aria-live="polite">
          <div className="verify-icon-wrap" aria-hidden="true">
            {ok ? <DrawnCheck size={44} /> : (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 6h16v12H4zM4 7l8 6 8-6" />
              </svg>
            )}
          </div>
          <h1 className="verify-heading">{result === null ? "A confirmar…" : ok ? "Email confirmado" : "Não foi possível confirmar"}</h1>
          {result !== null && (
            <>
              <p className="verify-subheading">{ok ? "Volte à app SentriX: ela continua sozinha." : result}</p>
              <button type="button" className="verify-submit" onClick={onContinue}>{ok ? "Continuar aqui" : "Entrar"}</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
