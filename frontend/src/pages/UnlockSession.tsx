import { useEffect, useRef, useState } from "react";
import { API_URL, EXPIRED_TOKEN_KEY, TOKEN_KEY, sessionClosed, sessionUnlocked } from "../services/api";
import "./SetPin.css";

const EMPTY = ["", "", "", "", "", ""];

interface UnlockSessionProps {
  onUnlocked: () => void;
  onLoginRequired: () => void;
  overlay?: boolean;
}

// A sessão expirou: o utilizador continua só com o PIN, sem voltar a escrever email e palavra-passe.
export default function UnlockSession({ onUnlocked, onLoginRequired, overlay = false }: UnlockSessionProps) {
  const [digits, setDigits] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const refs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    refs.current[0]?.focus();
  }, []);

  function goToLogin() {
    localStorage.removeItem(EXPIRED_TOKEN_KEY);
    sessionClosed();
    onLoginRequired();
  }

  async function submit(pin: string) {
    const expiredToken = localStorage.getItem(EXPIRED_TOKEN_KEY);
    if (!expiredToken) {
      goToLogin();
      return;
    }

    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/api/auth/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${expiredToken}` },
        body: JSON.stringify({ pin }),
      });
      const data = (await response.json().catch(() => ({}))) as { token?: string; code?: string; message?: string };

      if (response.ok && data.token) {
        localStorage.setItem(TOKEN_KEY, data.token);
        localStorage.removeItem(EXPIRED_TOKEN_KEY);
        sessionUnlocked();
        onUnlocked();
        return;
      }

      // Passou demasiado tempo, ou a sessão já não é válida: só o email e a palavra-passe servem.
      if (data.code === "UNLOCK_UNAVAILABLE") {
        goToLogin();
        return;
      }

      setError(data.message || "Não foi possível continuar a sessão.");
      setDigits(EMPTY);
      refs.current[0]?.focus();
    } catch {
      setError("Erro de ligação. Verifique a rede e tente novamente.");
    } finally {
      setLoading(false);
    }
  }

  function handleChange(index: number, value: string) {
    const digit = value.replace(/\D/g, "").slice(-1);
    const next = [...digits];
    next[index] = digit;
    setDigits(next);
    setError("");

    if (digit && index < 5) refs.current[index + 1]?.focus();
    // Ao escrever o último dígito, continua logo, como num telemóvel.
    if (digit && next.every(Boolean)) void submit(next.join(""));
  }

  function handleKeyDown(index: number, event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !digits[index] && index > 0) refs.current[index - 1]?.focus();
    if (event.key === "ArrowLeft" && index > 0) refs.current[index - 1]?.focus();
    if (event.key === "ArrowRight" && index < 5) refs.current[index + 1]?.focus();
  }

  function handlePaste(event: React.ClipboardEvent) {
    const text = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (text.length !== 6) return;
    event.preventDefault();
    setDigits(text.split(""));
    refs.current[5]?.focus();
    void submit(text);
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const pin = digits.join("");
    if (pin.length < 6) {
      setError("Escreva os 6 dígitos do PIN.");
      return;
    }
    void submit(pin);
  }

  return (
    <div
      className={`setpin-root${overlay ? " unlock-overlay" : ""}`}
      role={overlay ? "dialog" : undefined}
      aria-modal={overlay ? true : undefined}
      aria-labelledby={overlay ? "unlock-title" : undefined}
    >
      <div className="setpin-brand" aria-hidden="true">
        <div className="setpin-brand-name">SentriX</div>
        <div className="setpin-brand-tagline">Protecção inteligente para o seu veículo.</div>
      </div>

      <div className="setpin-form-panel">
        <div className="setpin-form-inner">
          <div className="setpin-icon-wrap" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0110 0v4" />
            </svg>
          </div>

          <h1 className="setpin-heading" id="unlock-title">A sua sessão expirou</h1>
          <p className="setpin-subheading">Coloque o PIN novamente para continuar.</p>

          {error && <div className="setpin-error" role="alert">{error}</div>}

          <form onSubmit={handleSubmit} noValidate>
            <div className="setpin-field">
              <label className="setpin-label" id="unlock-pin-label">PIN</label>
              <div className="setpin-code-row" role="group" aria-labelledby="unlock-pin-label" onPaste={handlePaste}>
                {digits.map((digit, index) => (
                  <input
                    key={index}
                    ref={(element) => { refs.current[index] = element; }}
                    className={`setpin-digit${error ? " is-error" : ""}`}
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={1}
                    value={digit}
                    onChange={(event) => handleChange(index, event.target.value)}
                    onKeyDown={(event) => handleKeyDown(index, event)}
                    // Só leitura, e não desativado: assim o cursor pode voltar ao início depois de um PIN errado.
                    readOnly={loading}
                    aria-label={`PIN — dígito ${index + 1} de 6`}
                  />
                ))}
              </div>
            </div>

            <button type="submit" className="setpin-submit" disabled={loading || digits.join("").length < 6}>
              {loading ? "A verificar…" : "Continuar"}
            </button>
          </form>

          <button type="button" className="setpin-alt-link" onClick={goToLogin} disabled={loading}>
            Entrar com email e palavra-passe
          </button>
        </div>
      </div>
    </div>
  );
}
