import { useRef, useState, useEffect } from "react";
import { API_URL } from "../services/api";
import "./VerifyEmail.css";

interface VerifyEmailProps {
  userId: number;
  email: string;
  emailSent?: boolean;
  onVerified: () => void;
}

export default function VerifyEmail({ userId, email, emailSent = true, onVerified }: VerifyEmailProps) {
  const [digits, setDigits] = useState(["", "", "", "", "", ""]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [resendMsg, setResendMsg] = useState("");
  const [resendCooldown, setResendCooldown] = useState(0);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    inputRefs.current[0]?.focus();
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown(v => v - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  function handleDigitChange(idx: number, value: string) {
    const clean = value.replace(/\D/g, "").slice(-1);
    const next = [...digits];
    next[idx] = clean;
    setDigits(next);
    setError("");

    if (clean && idx < 5) {
      inputRefs.current[idx + 1]?.focus();
    }
  }

  function handleKeyDown(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !digits[idx] && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    }
    if (e.key === "ArrowLeft" && idx > 0) inputRefs.current[idx - 1]?.focus();
    if (e.key === "ArrowRight" && idx < 5) inputRefs.current[idx + 1]?.focus();
  }

  function handlePaste(e: React.ClipboardEvent) {
    const text = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (text.length === 6) {
      e.preventDefault();
      setDigits(text.split(""));
      inputRefs.current[5]?.focus();
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const code = digits.join("");
    if (code.length < 6) {
      setError("Introduza o código de 6 dígitos.");
      return;
    }

    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/auth/verify-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, code }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.message || "Código inválido ou expirado.");
        setDigits(["", "", "", "", "", ""]);
        inputRefs.current[0]?.focus();
        return;
      }

      onVerified();
    } catch {
      setError("Erro de ligação. Tente novamente.");
    } finally {
      setLoading(false);
    }
  }

  async function handleResend() {
    setResendMsg("");
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/auth/resend-verification`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.message || "Não foi possível reenviar o código.");
        return;
      }

      setResendMsg("Novo código enviado.");
      setResendCooldown(60);
      setDigits(["", "", "", "", "", ""]);
      inputRefs.current[0]?.focus();
    } catch {
      setError("Erro de ligação. Tente novamente.");
    }
  }

  const hasError = error.length > 0;

  return (
    <div className="verify-root">
      <div className="verify-brand" aria-hidden="true">
        <div className="verify-brand-logo">
          <svg viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path
              d="M14 3L4 7.5V14C4 18.9 8.4 23.45 14 25C19.6 23.45 24 18.9 24 14V7.5L14 3Z"
              fill="white" fillOpacity="0.15" stroke="white" strokeWidth="1.5" strokeLinejoin="round"
            />
            <path d="M10 14L12.8 16.8L18 11" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div className="verify-brand-name">SentriX</div>
        <div className="verify-brand-tagline">
          Protecção inteligente para o seu veículo.
        </div>
      </div>

      <div className="verify-form-panel">
        <div className="verify-form-inner">
          <div className="verify-mobile-brand">
            <div className="verify-mobile-brand-dot">
              <svg viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M9 2L2 5V9C2 12.3 5 15.5 9 16.5C13 15.5 16 12.3 16 9V5L9 2Z"
                  fill="white" fillOpacity="0.2" stroke="white" strokeWidth="1.2" strokeLinejoin="round" />
                <path d="M6.5 9L8 10.5L11.5 7" stroke="white" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <span className="verify-mobile-brand-name">SentriX</span>
          </div>

          <div className="verify-icon-wrap" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
              <polyline points="22,6 12,13 2,6" />
            </svg>
          </div>

          <h1 className="verify-heading">Verificar email</h1>
          <p className="verify-subheading">
            {emailSent
              ? <>Enviámos um código de 6 dígitos para{" "}<strong>{email}</strong>. Introduza-o abaixo.</>
              : <>Introduza o código de verificação para <strong>{email}</strong>.</>}
          </p>

          {!emailSent && (
            <div className="verify-warning" role="alert">
              O email de verificação não foi enviado — o serviço de email não está configurado.
              Obtenha o código junto do administrador ou utilize o botão de reenvio quando o serviço estiver disponível.
            </div>
          )}

          {error && <div className="verify-error" role="alert">{error}</div>}
          {resendMsg && <div className="verify-success" role="status">{resendMsg}</div>}

          <form onSubmit={handleSubmit} noValidate>
            <div className="verify-code-row" onPaste={handlePaste}>
              {digits.map((d, i) => (
                <input
                  key={i}
                  ref={el => { inputRefs.current[i] = el; }}
                  className={`verify-digit${hasError ? " is-error" : ""}`}
                  type="text"
                  inputMode="numeric"
                  maxLength={1}
                  value={d}
                  onChange={e => handleDigitChange(i, e.target.value)}
                  onKeyDown={e => handleKeyDown(i, e)}
                  disabled={loading}
                  aria-label={`Dígito ${i + 1} de 6`}
                />
              ))}
            </div>

            <button type="submit" className="verify-submit" disabled={loading || digits.join("").length < 6}>
              {loading ? "A verificar…" : "Confirmar"}
            </button>
          </form>

          <div className="verify-resend">
            Não recebeu o código?{" "}
            <button type="button" onClick={handleResend} disabled={resendCooldown > 0 || loading}>
              {resendCooldown > 0 ? `Reenviar (${resendCooldown}s)` : "Reenviar"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
