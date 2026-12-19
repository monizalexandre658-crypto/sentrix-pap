import { useRef } from "react";
import PinPad from "../components/common/PinPad";
import { API_URL, EXPIRED_TOKEN_KEY, TOKEN_KEY, sessionClosed, sessionUnlocked } from "../services/api";

interface UnlockSessionProps {
  onUnlocked: () => void;
  onLoginRequired: () => void;
  overlay?: boolean;
}

// A sessão expirou: o utilizador continua só com o PIN, sem voltar a escrever email e palavra-passe.
export default function UnlockSession({ onUnlocked, onLoginRequired, overlay = false }: UnlockSessionProps) {
  const tokenRef = useRef("");

  function goToLogin() {
    localStorage.removeItem(EXPIRED_TOKEN_KEY);
    sessionClosed();
    onLoginRequired();
  }

  async function submit(pin: string): Promise<string | null> {
    const expiredToken = localStorage.getItem(EXPIRED_TOKEN_KEY);
    if (!expiredToken) {
      goToLogin();
      return "É preciso entrar com email e palavra-passe.";
    }
    try {
      const response = await fetch(`${API_URL}/api/auth/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${expiredToken}` },
        body: JSON.stringify({ pin }),
      });
      const data = (await response.json().catch(() => ({}))) as { token?: string; code?: string; message?: string };
      if (response.ok && data.token) {
        tokenRef.current = data.token;
        return null;
      }
      // Passou demasiado tempo, ou a sessão já não é válida: só o email e a palavra-passe servem.
      if (data.code === "UNLOCK_UNAVAILABLE") goToLogin();
      return data.message || "Não foi possível continuar a sessão.";
    } catch {
      return "Erro de ligação. Verifique a rede e tente novamente.";
    }
  }

  function finish() {
    localStorage.setItem(TOKEN_KEY, tokenRef.current);
    localStorage.removeItem(EXPIRED_TOKEN_KEY);
    sessionUnlocked();
    onUnlocked();
  }

  return (
    <div className={`pp-screen${overlay ? " pp-overlay" : ""}`} role={overlay ? "dialog" : undefined} aria-modal={overlay ? true : undefined} aria-labelledby="unlock-title">
      <PinPad title="Digite o PIN" titleId="unlock-title" hint="A sua sessão expirou." onComplete={submit} onDone={finish}>
        <button type="button" className="pp-text pp-link" onClick={goToLogin}>Entrar com email e palavra-passe</button>
      </PinPad>
    </div>
  );
}
