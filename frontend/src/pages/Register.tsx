import { useEffect, useRef, useState, type ReactNode } from "react";
import { API_URL } from "../services/api";
import "./Register.css";
import { SentrixLogo } from "../components/common/SentrixBrand";
import PhoneInput from "../components/PhoneInput";
import GoogleSignIn from "../components/GoogleSignIn";

interface RegisterProps {
  onRegistered: (userId: number, email: string, emailSent: boolean, waitToken: string) => void;
  onLogin: () => void;
  onBack?: () => void;
  onPinRequired?: (token: string) => void;
  onGoogleSuccess?: () => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+\d{7,15}$/;

// Três passos curtos em vez de um formulário comprido: cada um diz porque pede o que pede.
const STEPS = [
  { title: "Quem é", kicker: "Passo 1 de 3", heading: "Vamos proteger o seu carro", sub: "Comece pelos seus dados. Leva menos de um minuto." },
  { title: "Quem avisamos", kicker: "Passo 2 de 3", heading: "Quem avisamos se algo acontecer?", sub: "Um familiar ou amigo. Aparece como ligação rápida no SOS e recebe os relatórios em PDF se declarar um roubo." },
  { title: "A sua chave", kicker: "Passo 3 de 3", heading: "Por fim, a sua palavra-passe", sub: "É ela que protege o acesso ao seu carro. Três palavras soltas são fáceis de lembrar e difíceis de adivinhar." },
] as const;

// Força da palavra-passe, com as mesmas regras que o servidor recusa (mínimo de 8, nada repetido, sem o email).
function passwordScore(password: string, email: string): number {
  if (!password) return 0;
  const plain = password.toLowerCase().replace(/\s+/g, "");
  const local = email.toLowerCase().split("@")[0] ?? "";
  if (password.length < 8 || /^(.)\1+$/.test(plain) || (local.length >= 4 && plain.includes(local))) return 1;
  let score = 2;
  if (password.length >= 12) score++;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (kinds >= 3 || password.trim().split(/\s+/).length >= 3) score++;
  return Math.min(score, 4);
}
const SCORE_LABELS = ["", "Fraca", "Razoável", "Boa", "Forte"];

function Check({ ok }: { ok: boolean }) {
  return (
    <span className={`register-check${ok ? " is-ok" : ""}`} aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    </span>
  );
}

function Field({ id, label, ok, error, hint, children }: { id: string; label: string; ok: boolean; error?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className={`register-field${error ? " has-error" : ""}${ok ? " is-ok" : ""}`}>
      <label className="register-label" htmlFor={id}>{label}</label>
      <div className="register-input-wrap">
        {children}
        <Check ok={ok} />
      </div>
      {error ? <span className="register-field-error" role="alert">{error}</span> : hint}
    </div>
  );
}

export default function Register({ onRegistered, onLogin, onBack, onPinRequired, onGoogleSuccess }: RegisterProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneEmergency, setPhoneEmergency] = useState("");
  const [emergencyEmail, setEmergencyEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<"next" | "back">("next");
  const [tried, setTried] = useState<boolean[]>([false, false, false]);
  const [shake, setShake] = useState(0);
  const stepRef = useRef<HTMLDivElement>(null);

  const nameOk = name.trim().length >= 2;
  const emailOk = EMAIL_RE.test(email.trim());
  const phoneOk = PHONE_RE.test(phone);
  const phoneEmOk = PHONE_RE.test(phoneEmergency) && phoneEmergency !== phone;
  const emergencySame = emergencyEmail.trim() !== "" && emergencyEmail.trim().toLowerCase() === email.trim().toLowerCase();
  const emergencyEmailOk = EMAIL_RE.test(emergencyEmail.trim()) && !emergencySame;
  const score = passwordScore(password, email);
  const passwordOk = score >= 2;
  const confirmOk = confirmPassword.length > 0 && confirmPassword === password;
  const stepOk = [nameOk && emailOk && phoneOk, phoneEmOk && emergencyEmailOk, passwordOk && confirmOk];
  const firstName = name.trim().split(/\s+/)[0];

  // Ao mudar de passo, o primeiro campo recebe o foco (o teclado do telemóvel fica pronto).
  useEffect(() => {
    const first = stepRef.current?.querySelector<HTMLInputElement>("input:not([type=hidden])");
    first?.focus({ preventScroll: true });
  }, [step]);

  function go(next: number) {
    setDirection(next > step ? "next" : "back");
    setError("");
    setStep(next);
  }

  function advance() {
    if (!stepOk[step]) {
      setTried((t) => t.map((v, i) => (i === step ? true : v)));
      setShake((n) => n + 1);
      return false;
    }
    if (step < 2) go(step + 1);
    return true;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    // Enter nos dois primeiros passos avança; só o último cria a conta.
    if (step < 2) {
      advance();
      return;
    }
    if (!advance()) return;

    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, phone, phoneEmergency, emergencyEmail, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        const message: string = data.message || "Não foi possível criar a conta.";
        // O erro do servidor leva ao passo do campo em causa.
        const lower = message.toLowerCase();
        const target = lower.includes("palavra-passe") ? 2 : lower.includes("emergência") ? 1 : 0;
        if (target !== step) go(target);
        setError(message);
        return;
      }

      onRegistered(data.userId, email, data.emailSent !== false, data.waitToken ?? "");
    } catch {
      setError("Erro de ligação. Tente novamente.");
    } finally {
      setLoading(false);
    }
  }

  const show = (i: number) => tried[step] && !stepOk[step] && i === step;
  const current = STEPS[step];

  return (
    <div className="register-root">
      <div className="register-brand" aria-hidden="true" data-radar-anchor>

        <div className="register-brand-message">
          <span className="register-brand-eyebrow">PROTEÇÃO. PRESENÇA. CONTROLO.</span>
          <h2 className="register-brand-title">O seu veículo.<br />Protegido.<br /><span>Sempre.</span></h2>
          <p className="register-brand-tagline">
            A tranquilidade de saber que tem o essencial
            sempre ao seu alcance.
          </p>
        </div>
        <div className="register-brand-bottom">
          <span className="register-brand-dot" />
          <span>TECNOLOGIA AO SERVIÇO DA SUA SEGURANÇA</span>
        </div>
      </div>

      <div className="register-form-panel">
        <div className="register-form-inner">
          {onBack && (
            <button type="button" className="register-back-btn" onClick={onBack} aria-label="Voltar">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10 12L6 8l4-4" />
              </svg>
              Voltar
            </button>
          )}

          <div className="register-form-logo-wrap">
            <SentrixLogo layout="horizontal" label="SENTRIX" className="register-form-logo-img" />
          </div>

          {/* Progresso: três etapas ligadas por uma linha que se vai enchendo. */}
          <ol className="register-steps" aria-label="Progresso">
            {STEPS.map((s, i) => (
              <li key={s.title} className={`register-step${i === step ? " is-current" : ""}${i < step ? " is-done" : ""}`} aria-current={i === step ? "step" : undefined}>
                <button type="button" className="register-step-dot" onClick={() => i < step && go(i)} disabled={i >= step || loading} aria-label={`${s.title}${i < step ? " (feito, voltar)" : ""}`}>
                  {i < step ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                  ) : (
                    i + 1
                  )}
                </button>
                <span className="register-step-title">{s.title}</span>
              </li>
            ))}
            <span className="register-steps-fill" style={{ transform: `scaleX(${step / 2})` }} aria-hidden="true" />
          </ol>

          <div key={step} className={`register-stage register-stage-${direction}`} ref={stepRef}>
            <span className="register-kicker">{current.kicker}</span>
            <h1 className="register-heading">
              {step === 1 && firstName ? `${firstName}, quem avisamos se algo acontecer?` : current.heading}
            </h1>
            <p className="register-subheading">{current.sub}</p>

            {error && <div className="register-error" role="alert">{error}</div>}

            <form onSubmit={handleSubmit} noValidate>
              <div key={shake} className={`register-field-group${shake > 0 && show(step) ? " register-shake" : ""}`}>
                {step === 0 && (
                  <>
                    <Field id="reg-name" label="Nome" ok={nameOk} error={show(0) && !nameOk ? "Escreva o seu nome." : undefined}>
                      <input id="reg-name" className="register-input" type="text" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} disabled={loading} />
                    </Field>
                    <Field id="reg-email" label="Email" ok={emailOk} error={show(0) && !emailOk ? "Escreva um email válido, por exemplo nome@gmail.com." : undefined}>
                      <input id="reg-email" className="register-input" type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={loading} />
                    </Field>
                    <Field id="reg-phone" label="Telemóvel" ok={phoneOk} error={show(0) && !phoneOk ? "Escreva o seu número de telemóvel." : undefined}>
                      <PhoneInput id="reg-phone" value={phone} onChange={setPhone} required autoComplete="tel" disabled={loading} />
                    </Field>
                  </>
                )}

                {step === 1 && (
                  <>
                    <Field
                      id="reg-phone-em"
                      label="Telemóvel de emergência"
                      ok={phoneEmOk}
                      error={show(1) && !phoneEmOk ? (phoneEmergency && phoneEmergency === phone ? "Tem de ser o número de outra pessoa." : "Escreva o número de um familiar ou amigo.") : undefined}
                      hint={<span className="register-hint">Aparece como ligação rápida quando carregar no SOS.</span>}
                    >
                      <PhoneInput id="reg-phone-em" value={phoneEmergency} onChange={setPhoneEmergency} required autoComplete="tel" disabled={loading} />
                    </Field>
                    <Field
                      id="reg-email-em"
                      label="Email de emergência"
                      ok={emergencyEmailOk}
                      error={emergencySame ? "Tem de ser o email de outra pessoa (diferente do seu)." : show(1) && !emergencyEmailOk ? "Escreva o email de um familiar ou amigo." : undefined}
                      hint={<span id="reg-email-em-hint" className="register-hint">Recebe os relatórios em PDF se declarar um roubo.</span>}
                    >
                      <input
                        id="reg-email-em"
                        className="register-input"
                        type="email"
                        autoComplete="off"
                        inputMode="email"
                        required
                        placeholder="email de um familiar ou amigo"
                        value={emergencyEmail}
                        onChange={(e) => setEmergencyEmail(e.target.value)}
                        disabled={loading}
                        aria-describedby="reg-email-em-hint"
                      />
                    </Field>
                  </>
                )}

                {step === 2 && (
                  <>
                    <Field id="reg-pw" label="Palavra-passe" ok={passwordOk} error={show(2) && !passwordOk ? "Pelo menos 8 caracteres, sem repetir o mesmo nem usar o seu email." : undefined}>
                      <div className="register-password-wrap">
                        <input
                          id="reg-pw"
                          className="register-input"
                          type={showPassword ? "text" : "password"}
                          autoComplete="new-password"
                          required
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          disabled={loading}
                          aria-describedby="reg-pw-meter"
                        />
                        <button
                          type="button"
                          className="register-toggle-pw"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? "Ocultar palavra-passe" : "Mostrar palavra-passe"}
                        >
                          {showPassword ? (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24" />
                              <line x1="1" y1="1" x2="23" y2="23" />
                            </svg>
                          ) : (
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                              <circle cx="12" cy="12" r="3" />
                            </svg>
                          )}
                        </button>
                      </div>
                    </Field>
                    {/* Medidor: quatro barras que enchem e mudam de cor enquanto escreve. */}
                    <div id="reg-pw-meter" className="register-meter" data-score={score} aria-live="polite">
                      <span className="register-meter-bars" aria-hidden="true"><i /><i /><i /><i /></span>
                      <span className="register-meter-label">{password ? `Palavra-passe ${SCORE_LABELS[score].toLowerCase()}` : "Ainda vazia"}</span>
                    </div>
                    <Field id="reg-pw-confirm" label="Confirmar palavra-passe" ok={confirmOk} error={(show(2) || confirmPassword.length >= password.length) && confirmPassword && !confirmOk ? "As palavras-passe não coincidem." : show(2) && !confirmPassword ? "Repita a palavra-passe." : undefined}>
                      <input
                        id="reg-pw-confirm"
                        className="register-input"
                        type={showPassword ? "text" : "password"}
                        autoComplete="new-password"
                        required
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        disabled={loading}
                      />
                    </Field>
                  </>
                )}
              </div>

              <div className="register-actions">
                {step > 0 && (
                  <button type="button" className="register-prev" onClick={() => go(step - 1)} disabled={loading}>
                    Anterior
                  </button>
                )}
                <button type="submit" className={`register-submit${stepOk[step] ? " is-ready" : ""}`} disabled={loading}>
                  {loading ? (
                    <><span className="register-spinner" aria-hidden="true" /> A criar conta…</>
                  ) : step < 2 ? (
                    <>Continuar <span className="register-arrow" aria-hidden="true">→</span></>
                  ) : (
                    "Criar conta"
                  )}
                </button>
              </div>
            </form>
          </div>

          {step === 0 && onPinRequired && onGoogleSuccess && (
            <GoogleSignIn onPinRequired={onPinRequired} onSuccess={onGoogleSuccess} disabled={loading} />
          )}

          <p className="register-legal">
            Ao criar conta aceita os{" "}
            <a href="/termos/" target="_blank" rel="noopener">Termos de utilização</a> e a{" "}
            <a href="/privacidade/" target="_blank" rel="noopener">Política de Privacidade</a>.
          </p>

          <p className="register-footer">
            Já tem conta?{" "}
            <button type="button" onClick={onLogin}>
              Entrar
            </button>
          </p>
        </div>
      </div>
    </div>
  );
}
