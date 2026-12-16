import { useState } from "react";
import type { FormEvent } from "react";
import { API_URL } from "../services/api";

// Recuperação de conta (palavra-passe esquecida), dentro do ecrã de login.
//  1. o utilizador indica o email → o servidor envia um código de 6 dígitos (válido 15 min);
//  2. indica o código e a nova palavra-passe → volta ao login com o email preenchido.
// O servidor responde da mesma forma exista ou não a conta; a interface também não distingue.

interface Props {
  initialEmail: string;
  onDone: (email: string) => void;
  onCancel: () => void;
}

type ApiResponse = { success?: boolean; message?: string };

const PASSWORD_MIN = 8;

async function post(path: string, body: Record<string, string>): Promise<ApiResponse> {
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: ApiResponse = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || "Não foi possível concluir o pedido. Tente novamente.");
  return data;
}

function errorText(e: unknown): string {
  if (e instanceof TypeError) return "Não foi possível ligar ao servidor. Tente novamente.";
  return e instanceof Error ? e.message : "Ocorreu um erro inesperado. Tente novamente.";
}

export default function PasswordRecovery({ initialEmail, onDone, onCancel }: Props) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  async function requestCode(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setError(""); setBusy(true);
    try {
      const data = await post("/api/auth/password-reset/request", { email: email.trim() });
      setInfo(data.message || "Se existir uma conta com este email, vai receber um código.");
      setStep("code");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password.length < PASSWORD_MIN) { setError(`A palavra-passe deve ter pelo menos ${PASSWORD_MIN} caracteres.`); return; }
    if (password !== confirm) { setError("As palavras-passe não coincidem."); return; }
    setBusy(true);
    try {
      await post("/api/auth/password-reset/confirm", { email: email.trim(), code: code.trim(), newPassword: password });
      onDone(email.trim());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="login-heading">
        <span className="login-eyebrow login-eyebrow-light">RECUPERAR CONTA</span>
        <h2>{step === "email" ? "Esqueceu-se da palavra-passe?" : "Defina uma nova palavra-passe."}</h2>
        <p>
          {step === "email"
            ? "Indique o email da sua conta. Vamos enviar-lhe um código para definir uma nova palavra-passe."
            : <>Introduza o código de 6 dígitos enviado para <strong>{email.trim()}</strong> e escolha a nova palavra-passe.</>}
        </p>
      </div>

      {info && step === "code" && (
        <div className="login-info-notice" role="status">{info}</div>
      )}

      {step === "email" ? (
        <form className="login-form" onSubmit={requestCode}>
          <div className="login-field">
            <label htmlFor="recovery-email">Endereço de email</label>
            <input
              id="recovery-email" type="email" autoComplete="email" placeholder="exemplo@email.com"
              value={email} onChange={(e) => setEmail(e.target.value)} required disabled={busy} autoFocus
            />
          </div>
          {error && <div className="login-error" role="alert"><span className="login-error-mark" aria-hidden="true">!</span><p>{error}</p></div>}
          <button type="submit" className="login-submit" disabled={busy || !email.trim()}>
            <span>{busy ? "A enviar..." : "Enviar código"}</span>
            {!busy && <span className="login-submit-arrow" aria-hidden="true">→</span>}
          </button>
        </form>
      ) : (
        <form className="login-form" onSubmit={confirmReset}>
          <div className="login-field">
            <label htmlFor="recovery-code">Código</label>
            <input
              id="recovery-code" inputMode="numeric" autoComplete="one-time-code" placeholder="000000" maxLength={6}
              className="login-code-input"
              value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} required disabled={busy} autoFocus
            />
          </div>
          <div className="login-field">
            <label htmlFor="recovery-password">Nova palavra-passe</label>
            <div className="login-password-wrap">
              <input
                id="recovery-password" type={showPassword ? "text" : "password"} autoComplete="new-password"
                placeholder={`Pelo menos ${PASSWORD_MIN} caracteres`}
                value={password} onChange={(e) => setPassword(e.target.value)} required disabled={busy}
              />
              <button
                type="button" className="login-password-toggle" onClick={() => setShowPassword((s) => !s)}
                aria-label={showPassword ? "Ocultar palavra-passe" : "Mostrar palavra-passe"} aria-pressed={showPassword} disabled={busy}
              >
                {showPassword ? "Ocultar" : "Mostrar"}
              </button>
            </div>
          </div>
          <div className="login-field">
            <label htmlFor="recovery-confirm">Confirmar nova palavra-passe</label>
            <input
              id="recovery-confirm" type={showPassword ? "text" : "password"} autoComplete="new-password"
              placeholder="Repita a nova palavra-passe"
              value={confirm} onChange={(e) => setConfirm(e.target.value)} required disabled={busy}
            />
          </div>
          {error && <div className="login-error" role="alert"><span className="login-error-mark" aria-hidden="true">!</span><p>{error}</p></div>}
          <button type="submit" className="login-submit" disabled={busy || code.length !== 6 || !password || !confirm}>
            <span>{busy ? "A guardar..." : "Guardar nova palavra-passe"}</span>
            {!busy && <span className="login-submit-arrow" aria-hidden="true">→</span>}
          </button>
          <p className="login-recovery-resend">
            Não recebeu o código?{" "}
            <button type="button" onClick={() => void requestCode()} disabled={busy}>Enviar outro</button>
          </p>
        </form>
      )}

      <div className="login-register-link">
        <button type="button" onClick={onCancel} disabled={busy}>Voltar ao início de sessão</button>
      </div>
    </>
  );
}
