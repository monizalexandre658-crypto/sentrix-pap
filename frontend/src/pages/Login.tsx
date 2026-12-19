import { useState } from "react";
import type { FormEvent } from "react";
import "./Login.css";
import { API_URL } from "../services/api";
import sentrixLogo from "../assets/sentrix-logo.png";
import GoogleSignIn from "../components/GoogleSignIn";
import PasswordRecovery from "../components/PasswordRecovery";

interface LoginProps {
  onVerificationRequired: (userId: number, email: string, token: string) => void;
  onPinRequired: (token: string) => void;
  onLoginSuccess: () => void;
  onRegister: () => void;
  onBack?: () => void;
  sessionExpired?: boolean;
  verifiedJustNow?: boolean;
  onVerifiedJustNowSeen?: () => void;
}

type LoginResponse = {
  token?: string;
  userId?: number;
  user?: { id?: number };
  requiresVerification?: boolean;
  requiresPin?: boolean;
  message?: string;
};

function Login({ onVerificationRequired, onPinRequired, onLoginSuccess, onRegister, onBack, sessionExpired, verifiedJustNow, onVerifiedJustNowSeen }: LoginProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [recovering, setRecovering] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setError("");
    setLoading(true);

    try {
      const response = await fetch(
        `${API_URL}/api/auth/login`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email: email.trim(),
            password,
          }),
        },
      );

      const data: LoginResponse = await response
        .json()
        .catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          data.message || "Não foi possível iniciar sessão. Verifique os seus dados.",
        );
      }

      if (!data.token) {
        throw new Error(
          "O servidor não devolveu um token de autenticação válido.",
        );
      }

      localStorage.setItem("sentrix_token", data.token);

      const userId = data.userId ?? data.user?.id ?? 0;

      if (data.requiresVerification) {
        onVerificationRequired(userId, email.trim(), data.token);
        return;
      }

      if (data.requiresPin) {
        onPinRequired(data.token);
        return;
      }

      onLoginSuccess();
    } catch (error) {
      if (
        error instanceof TypeError &&
        error.message.toLowerCase().includes("fetch")
      ) {
        setError(
          "Não foi possível ligar ao servidor. Confirme se o backend da SentriX está em execução.",
        );
      } else {
        setError(
          error instanceof Error
            ? error.message
            : "Ocorreu um erro inesperado. Tente novamente.",
        );
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-brand-panel" aria-label="SentriX">

        <div className="login-brand-message">
          <span className="login-eyebrow">
            PROTEÇÃO. PRESENÇA. CONTROLO.
          </span>

          <h1>
            O seu veículo.
            <br />
            Sob o seu
            <br />
            <span>controlo.</span>
          </h1>

          <p>
            A tranquilidade de saber que tem o essencial
            sempre ao seu alcance.
          </p>
        </div>

        {/* O logótipo SENTRIX, como na página inicial; o radar do fundo animado centra-se nele. */}
        <div className="login-scope" data-radar-anchor aria-hidden="true">
          <div className="login-scope-glow" />
          <img src={sentrixLogo} alt="" className="login-scope-logo" />
        </div>

        <div className="login-brand-bottom">
          <span className="login-status-dot" />
          <span>TECNOLOGIA AO SERVIÇO DA SUA SEGURANÇA</span>
        </div>
      </section>

      <section className="login-access-panel">
        <div className="login-access-content">
          {onBack && (
            <button type="button" className="login-back-btn" onClick={onBack} aria-label="Voltar à página inicial">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10 12L6 8l4-4" />
              </svg>
              Voltar
            </button>
          )}

          <div className="login-form-logo-wrap">
            <img src={sentrixLogo} alt="SENTRIX" className="login-form-logo-img" />
          </div>

          {recovering ? (
            <PasswordRecovery
              initialEmail={email}
              onCancel={() => setRecovering(false)}
              onDone={(recoveredEmail) => {
                setEmail(recoveredEmail);
                setPassword("");
                setError("");
                setPasswordChanged(true);
                setRecovering(false);
              }}
            />
          ) : (
          <>
          <div className="login-heading">
            <h2>Entrar na sua conta</h2>

            <p>Acompanhe e gira a segurança do seu veículo.</p>
          </div>

          {sessionExpired && (
            <div className="login-session-notice" role="status">
              A sua sessão expirou. Inicie sessão novamente para continuar.
            </div>
          )}

          {verifiedJustNow && (
            <div className="login-verified-notice" role="status">
              Email verificado com sucesso. Inicie sessão para continuar.
              <button type="button" onClick={onVerifiedJustNowSeen} aria-label="Fechar aviso" className="login-verified-close">×</button>
            </div>
          )}

          {passwordChanged && (
            <div className="login-verified-notice" role="status">
              Palavra-passe alterada. Inicie sessão com a nova palavra-passe.
              <button type="button" onClick={() => setPasswordChanged(false)} aria-label="Fechar aviso" className="login-verified-close">×</button>
            </div>
          )}

          <form className="login-form" onSubmit={handleSubmit}>
            <div className="login-field">
              <label htmlFor="email">Endereço de email</label>

              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="Endereço de email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                disabled={loading}
              />
            </div>

            <div className="login-field">
              <label htmlFor="password">Palavra-passe</label>

              <div className="login-password-wrap">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="Palavra-passe"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                  disabled={loading}
                />

                <button
                  type="button"
                  className="login-password-toggle"
                  onClick={() => setShowPassword((current) => !current)}
                  aria-label={
                    showPassword
                      ? "Ocultar palavra-passe"
                      : "Mostrar palavra-passe"
                  }
                  aria-pressed={showPassword}
                  disabled={loading}
                >
                  {showPassword ? "Ocultar" : "Mostrar"}
                </button>
              </div>
              <button
                type="button"
                className="login-forgot-link"
                onClick={() => { setError(""); setPasswordChanged(false); setRecovering(true); }}
                disabled={loading}
              >
                Esqueceu-se da palavra-passe?
              </button>
            </div>

            {error && (
              <div className="login-error" role="alert">
                <span className="login-error-mark" aria-hidden="true">
                  !
                </span>
                <p>{error}</p>
              </div>
            )}

            <button
              type="submit"
              className="login-submit"
              disabled={loading}
            >
              <span>
                {loading ? "A autenticar..." : "Iniciar sessão"}
              </span>
              {!loading && (
                <span className="login-submit-arrow" aria-hidden="true">
                  →
                </span>
              )}
            </button>

            <p className="login-security-note">
              Acesso só com a sua conta SentriX.
            </p>
          </form>

          <GoogleSignIn onPinRequired={onPinRequired} onSuccess={onLoginSuccess} disabled={loading} />

          <div className="login-register-link">
            <span className="login-register-question">Não tem conta?</span>{" "}
            <button type="button" onClick={onRegister}>
              Criar conta
            </button>
          </div>
          </>
          )}

          <p className="login-legal">
            <a href="/termos/" target="_blank" rel="noopener">Termos de utilização</a>
            <span aria-hidden="true">·</span>
            <a href="/privacidade/" target="_blank" rel="noopener">Política de Privacidade</a>
          </p>

          <footer className="login-footer">
            <span>© {new Date().getFullYear()} SentriX</span>
            <span>Segurança, sempre consigo.</span>
          </footer>
        </div>
      </section>
    </main>
  );
}

export default Login;
