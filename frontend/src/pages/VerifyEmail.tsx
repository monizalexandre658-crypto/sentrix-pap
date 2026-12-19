import { useRef, useState, useEffect } from "react";
import { API_URL } from "../services/api";
import "./VerifyEmail.css";

interface VerifyEmailProps {
  userId: number;
  email: string;
  emailSent?: boolean;
  /** Senha do registo, para perguntar se o email já foi confirmado noutro aparelho ou separador. */
  waitToken?: string;
  /** Sessão de uma conta com o registo a meio (entrou sem confirmar o email). */
  token?: string;
  onVerified: () => void;
}

const POLL_MS = 4000;

async function isVerified(waitToken: string, token: string): Promise<boolean> {
  if (waitToken) {
    const res = await fetch(`${API_URL}/api/auth/verification-status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ waitToken }),
    });
    return res.ok && (await res.json()).verified === true;
  }
  if (token) {
    const res = await fetch(`${API_URL}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
    return res.ok && (await res.json()).user?.emailVerified === true;
  }
  return false;
}

// O caminho normal é tocar em "Confirmar a conta" no email: este ecrã percebe e continua sozinho.
// O código fica como alternativa; ao sexto dígito confirma logo.
export default function VerifyEmail({ userId, email, emailSent = true, waitToken = "", token = "", onVerified }: VerifyEmailProps) {
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [resendMsg, setResendMsg] = useState("");
  const [resendCooldown, setResendCooldown] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);
  const onVerifiedRef = useRef(onVerified);
  useEffect(() => { onVerifiedRef.current = onVerified; });

  function finish() {
    if (doneRef.current) return;
    doneRef.current = true;
    onVerifiedRef.current();
  }

  // Pergunta de 4 em 4 segundos, e logo que se volta à app depois de ver o email.
  useEffect(() => {
    let alive = true;
    let asking = false;
    async function check() {
      if (asking || document.hidden) return;
      asking = true;
      try {
        if (await isVerified(waitToken, token) && alive) finish();
      } catch { /* sem rede: tenta outra vez a seguir */ } finally {
        asking = false;
      }
    }
    const timer = window.setInterval(() => void check(), POLL_MS);
    const onBack = () => void check();
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
    };
  }, [waitToken, token]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown(v => v - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  function handleCode(value: string) {
    const clean = value.replace(/\D/g, "").slice(0, 6);
    setCode(clean);
    setError("");
    if (clean.length === 6 && clean !== code) void submit(clean);
  }

  async function submit(value: string) {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/auth/verify-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, code: value }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.message || "Código inválido ou expirado.");
        setCode("");
        inputRef.current?.focus();
        return;
      }

      finish();
    } catch {
      setError("Erro de ligação. Tente novamente.");
      setCode("");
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

      setResendMsg("Enviámos um novo email.");
      setResendCooldown(60);
      setCode("");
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

          <h1 className="verify-heading">Confirme o seu email</h1>
          <p className="verify-subheading">
            {emailSent
              ? <>Toque em <strong>Confirmar a conta</strong> no email que enviámos para <strong>{email}</strong>.</>
              : <>Escreva o código de verificação para <strong>{email}</strong>.</>}
          </p>
          {emailSent && (
            <p className="verify-waiting" role="status"><span aria-hidden="true" />À espera da confirmação…</p>
          )}

          {!emailSent && (
            <div className="verify-warning" role="alert">
              O email de verificação não foi enviado — o serviço de email não está configurado.
              Obtenha o código junto do administrador ou utilize o botão de reenvio quando o serviço estiver disponível.
            </div>
          )}

          {error && <div className="verify-error" role="alert">{error}</div>}
          {resendMsg && <div className="verify-success" role="status">{resendMsg}</div>}

          <label className="verify-code">
            <span>Ou escreva o código do email</span>
            <input
              ref={inputRef}
              className={`verify-digit verify-code-input${hasError ? " is-error" : ""}`}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="······"
              value={code}
              onChange={(event) => handleCode(event.target.value)}
              readOnly={loading}
            />
          </label>

          <div className="verify-resend">
            Não recebeu o email?{" "}
            <button type="button" onClick={handleResend} disabled={resendCooldown > 0 || loading}>
              {resendCooldown > 0 ? `Reenviar (${resendCooldown}s)` : "Reenviar"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
