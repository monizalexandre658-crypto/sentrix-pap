import { useRef, useState, useEffect } from "react";
import { API_URL } from "../services/api";
import "./SetPin.css";

interface SetPinProps {
  token: string;
  onPinSet: () => void;
}

export default function SetPin({ token, onPinSet }: SetPinProps) {
  const [pin, setPin] = useState(["", "", "", "", "", ""]);
  const [confirmPin, setConfirmPin] = useState(["", "", "", "", "", ""]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pinRefs = useRef<(HTMLInputElement | null)[]>([]);
  const confirmRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    pinRefs.current[0]?.focus();
  }, []);

  function handleDigitChange(
    digits: string[],
    setDigits: React.Dispatch<React.SetStateAction<string[]>>,
    refs: React.MutableRefObject<(HTMLInputElement | null)[]>,
    idx: number,
    value: string,
  ) {
    const clean = value.replace(/\D/g, "").slice(-1);
    const next = [...digits];
    next[idx] = clean;
    setDigits(next);
    setError("");

    if (clean && idx < 5) {
      refs.current[idx + 1]?.focus();
    } else if (clean && idx === 5 && refs === pinRefs) {
      confirmRefs.current[0]?.focus();
    }
  }

  function handleKeyDown(
    digits: string[],
    refs: React.MutableRefObject<(HTMLInputElement | null)[]>,
    idx: number,
    e: React.KeyboardEvent<HTMLInputElement>,
  ) {
    if (e.key === "Backspace" && !digits[idx] && idx > 0) {
      refs.current[idx - 1]?.focus();
    }
    if (e.key === "ArrowLeft" && idx > 0) refs.current[idx - 1]?.focus();
    if (e.key === "ArrowRight" && idx < 5) refs.current[idx + 1]?.focus();
  }

  function handlePaste(
    setDigits: React.Dispatch<React.SetStateAction<string[]>>,
    refs: React.MutableRefObject<(HTMLInputElement | null)[]>,
    e: React.ClipboardEvent,
  ) {
    const text = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (text.length === 6) {
      e.preventDefault();
      setDigits(text.split(""));
      refs.current[5]?.focus();
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const pinCode = pin.join("");
    const confirmCode = confirmPin.join("");

    if (pinCode.length < 6 || confirmCode.length < 6) {
      setError("Preencha os dois campos de PIN.");
      return;
    }

    if (pinCode !== confirmCode) {
      setError("Os PINs não coincidem.");
      setConfirmPin(["", "", "", "", "", ""]);
      confirmRefs.current[0]?.focus();
      return;
    }

    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/auth/set-pin`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`,
        },
        body: JSON.stringify({ pin: pinCode }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError((data as { message?: string }).message || "Não foi possível definir o PIN.");
        setPin(["", "", "", "", "", ""]);
        setConfirmPin(["", "", "", "", "", ""]);
        pinRefs.current[0]?.focus();
        return;
      }

      onPinSet();
    } catch {
      setError("Erro de ligação. Tente novamente.");
    } finally {
      setLoading(false);
    }
  }

  const hasError = error.length > 0;

  return (
    <div className="setpin-root">
      <div className="setpin-brand" aria-hidden="true">
        <div className="setpin-brand-logo">
          <svg viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path
              d="M14 3L4 7.5V14C4 18.9 8.4 23.45 14 25C19.6 23.45 24 18.9 24 14V7.5L14 3Z"
              fill="white" fillOpacity="0.15" stroke="white" strokeWidth="1.5" strokeLinejoin="round"
            />
            <path d="M10 14L12.8 16.8L18 11" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div className="setpin-brand-name">SentriX</div>
        <div className="setpin-brand-tagline">
          Protecção inteligente para o seu veículo.
        </div>
      </div>

      <div className="setpin-form-panel">
        <div className="setpin-form-inner">
          <div className="setpin-mobile-brand">
            <div className="setpin-mobile-brand-dot">
              <svg viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M9 2L2 5V9C2 12.3 5 15.5 9 16.5C13 15.5 16 12.3 16 9V5L9 2Z"
                  fill="white" fillOpacity="0.2" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
                <path d="M6.5 9L8 10.5L11.5 7" stroke="white" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <span className="setpin-mobile-brand-name">SentriX</span>
          </div>

          <div className="setpin-icon-wrap" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0110 0v4" />
            </svg>
          </div>

          <h1 className="setpin-heading">Definir PIN</h1>
          <p className="setpin-subheading">
            Escolha um PIN de 6 dígitos para proteger o acesso à sua conta.
          </p>

          {error && <div className="setpin-error" role="alert">{error}</div>}

          <form onSubmit={handleSubmit} noValidate>
            <div className="setpin-field">
              <label className="setpin-label">PIN</label>
              <div className="setpin-code-row" onPaste={e => handlePaste(setPin, pinRefs, e)}>
                {pin.map((d, i) => (
                  <input
                    key={i}
                    ref={el => { pinRefs.current[i] = el; }}
                    className={`setpin-digit${hasError ? " is-error" : ""}`}
                    type="password"
                    inputMode="numeric"
                    maxLength={1}
                    value={d}
                    onChange={e => handleDigitChange(pin, setPin, pinRefs, i, e.target.value)}
                    onKeyDown={e => handleKeyDown(pin, pinRefs, i, e)}
                    disabled={loading}
                    aria-label={`PIN — dígito ${i + 1} de 6`}
                  />
                ))}
              </div>
              <span className="setpin-hint">Não utilize 6 dígitos iguais.</span>
            </div>

            <div className="setpin-field">
              <label className="setpin-label">Confirmar PIN</label>
              <div className="setpin-code-row" onPaste={e => handlePaste(setConfirmPin, confirmRefs, e)}>
                {confirmPin.map((d, i) => (
                  <input
                    key={i}
                    ref={el => { confirmRefs.current[i] = el; }}
                    className={`setpin-digit${hasError ? " is-error" : ""}`}
                    type="password"
                    inputMode="numeric"
                    maxLength={1}
                    value={d}
                    onChange={e => handleDigitChange(confirmPin, setConfirmPin, confirmRefs, i, e.target.value)}
                    onKeyDown={e => handleKeyDown(confirmPin, confirmRefs, i, e)}
                    disabled={loading}
                    aria-label={`Confirmar PIN — dígito ${i + 1} de 6`}
                  />
                ))}
              </div>
            </div>

            <button
              type="submit"
              className="setpin-submit"
              disabled={loading || pin.join("").length < 6 || confirmPin.join("").length < 6}
            >
              {loading ? "A guardar…" : "Guardar PIN"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
