import { useState } from "react";
import type { FormEvent } from "react";
import "./Login.css";
import { API_URL } from "../services/api";

type LoginResponse = {
  token?: string;
  user?: unknown;
  message?: string;
};

function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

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
      window.location.reload();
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
        <div className="login-brand-top">
          <div className="login-wordmark" aria-label="SentriX">
            <span className="login-wordmark-name">SENTRIX</span>
            <span className="login-wordmark-dot" />
          </div>

          <span className="login-brand-caption">
            SEGURANÇA AUTOMÓVEL INTELIGENTE
          </span>
        </div>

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

        <div className="login-brand-bottom">
          <span className="login-status-dot" />
          <span>TECNOLOGIA AO SERVIÇO DA SUA SEGURANÇA</span>
        </div>
      </section>

      <section className="login-access-panel">
        <div className="login-access-content">
          <div className="login-mobile-brand">
            <div className="login-wordmark" aria-label="SentriX">
              <span className="login-wordmark-name">SENTRIX</span>
              <span className="login-wordmark-dot" />
            </div>
          </div>

          <div className="login-heading">
            <span className="login-eyebrow login-eyebrow-light">
              ÁREA RESERVADA
            </span>

            <h2>Bem-vindo de volta.</h2>

            <p>
              Entre na sua conta para acompanhar e gerir
              a segurança do seu veículo.
            </p>
          </div>

          <form className="login-form" onSubmit={handleSubmit}>
            <div className="login-field">
              <label htmlFor="email">Endereço de email</label>

              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="exemplo@email.com"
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
                  placeholder="Introduza a sua palavra-passe"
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
              <span className="login-lock-mark" aria-hidden="true">
                ◈
              </span>
              Acesso reservado à sua conta SentriX.
            </p>
          </form>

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
