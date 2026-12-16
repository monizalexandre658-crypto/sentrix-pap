import { useEffect, useState } from "react";
import Dialog from "../common/Dialog";
import { enableWebPush, webPushRelevant, webPushState } from "../../services/webpush";

// Pergunta única, depois de entrar, para receber os alertas do carro como notificações (Web Push).
// Sem botão no menu (decisão do utilizador). O iOS só deixa pedir autorização depois de um toque,
// por isso a pergunta tem "Ativar"; "Agora não" só volta a perguntar depois de sair e voltar a entrar.
// No iPhone só aparece na app aberta pelo ícone do ecrã principal (no Safari normal não há notificações).
const ASKED_KEY = "sentrix_webpush_asked";

function alreadyAsked(): boolean {
  try { return localStorage.getItem(ASKED_KEY) !== null; } catch { return true; }
}
function markAsked(value: string): void {
  try { localStorage.setItem(ASKED_KEY, value); } catch { /* sem armazenamento: pode voltar a perguntar */ }
}

export default function NotificationsPrompt() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!webPushRelevant() || alreadyAsked()) return;
    let alive = true;
    webPushState()
      .then((s) => {
        if (!alive) return;
        if (s === "off" && Notification.permission === "default") setOpen(true);
        else if (s === "on" || s === "denied") markAsked(s);
      })
      .catch(() => { /* sem notificações neste aparelho: não pergunta */ });
    return () => { alive = false; };
  }, []);

  if (!open) return null;

  function later() {
    markAsked("later");
    setOpen(false);
  }

  async function activate() {
    setBusy(true);
    setError("");
    try {
      const s = await enableWebPush();
      markAsked(s);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível ativar as notificações.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Notificações" onClose={later} busy={busy}>
      <div className="cc-dialog-body">
        <p className="cc-dialog-lead">
          Quer receber os alertas do carro (ignição, bloqueio de sinal, alguém no carro, comunicação perdida…) como
          notificação neste aparelho, além do email?
        </p>
        <p className="cc-field-help">Não substituem o 112: em perigo imediato, ligue sempre 112.</p>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={later} disabled={busy}>Agora não</button>
          <button type="button" className="cc-primary-button" onClick={activate} disabled={busy}>
            {busy ? "A ativar…" : "Ativar"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
