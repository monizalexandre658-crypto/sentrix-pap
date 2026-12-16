import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { API_URL, TOKEN_KEY } from "../services/api";
import PhoneInput from "./PhoneInput";
import "./GoogleSignIn.css";

// "Entrar com Google" (Google Identity Services).
// - Só aparece se o backend tiver GOOGLE_CLIENT_ID configurado (GET /api/auth/google/config).
// - O browser recebe da Google um ID token; o backend verifica-o (assinatura, audience,
//   validade) e só então cria a sessão. Nenhum segredo do Google passa pelo frontend.
// - Conta nova: o backend pede os dois telefones antes de a criar.
// - Na app Android a página corre em https://localhost, que o Google não aceita (origin_mismatch) e onde
//   o login web não é permitido. Aí usa-se o login nativo (Credential Manager, @capgo/capacitor-social-login),
//   que devolve o mesmo ID token (audience = cliente web), verificado da mesma forma pelo backend.
const NATIVE = Capacitor.isNativePlatform();
let nativeInit: { clientId: string; ready: Promise<void> } | null = null;

async function nativeGoogleIdToken(clientId: string): Promise<string | null> {
  const { SocialLogin } = await import("@capgo/capacitor-social-login");
  if (!nativeInit || nativeInit.clientId !== clientId) {
    nativeInit = {
      clientId,
      // Sem autorização extra (só identidade): evita o passo que pode ficar pendurado numa BridgeActivity simples.
      ready: SocialLogin.initialize({ google: { webClientId: clientId, mode: "online", skipAuthOnlyAuthorizationAfterSignIn: true } }),
    };
  }
  try {
    await nativeInit.ready;
  } catch (e) {
    nativeInit = null;
    throw e;
  }
  const res = await SocialLogin.login({ provider: "google", options: {} });
  const result = res.result as { responseType?: string; idToken?: string | null };
  return result.responseType === "online" && result.idToken ? result.idToken : null;
}

function isCancel(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /cancel/i.test(msg);
}

interface GoogleCredentialResponse { credential: string }
interface GoogleAccountsId {
  initialize(cfg: { client_id: string; callback: (r: GoogleCredentialResponse) => void; ux_mode?: "popup"; auto_select?: boolean }): void;
  renderButton(el: HTMLElement, opts: Record<string, unknown>): void;
}
declare global {
  interface Window { google?: { accounts: { id: GoogleAccountsId } } }
}

const GSI_SRC = "https://accounts.google.com/gsi/client";
let gsiPromise: Promise<void> | null = null;

function loadGsi(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!gsiPromise) {
    gsiPromise = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = GSI_SRC;
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => { gsiPromise = null; reject(new Error("gsi")); };
      document.head.appendChild(s);
    });
  }
  return gsiPromise;
}

type GoogleAuthResponse = {
  success?: boolean;
  token?: string;
  requiresPin?: boolean;
  requiresProfile?: boolean;
  email?: string;
  message?: string;
};

interface Props {
  onPinRequired: (token: string) => void;
  onSuccess: () => void;
  disabled?: boolean;
}

export default function GoogleSignIn({ onPinRequired, onSuccess, disabled }: Props) {
  const [clientId, setClientId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ idToken: string; email?: string } | null>(null);
  const [phone, setPhone] = useState("");
  const [phoneEmergency, setPhoneEmergency] = useState("");
  const [emergencyEmail, setEmergencyEmail] = useState("");
  const btnRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    fetch(`${API_URL}/api/auth/google/config`)
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg: { enabled?: boolean; clientId?: string | null } | null) => {
        if (alive && cfg?.enabled && cfg.clientId) setClientId(cfg.clientId);
      })
      .catch(() => { /* sem backend: o botão simplesmente não aparece */ });
    return () => { alive = false; };
  }, []);

  async function send(body: Record<string, string>) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`${API_URL}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data: GoogleAuthResponse = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Não foi possível entrar com a conta Google.");
      if (data.requiresProfile && !data.token) {
        setPending({ idToken: body.idToken, email: data.email });
        return;
      }
      if (!data.token) throw new Error("O servidor não devolveu um token de autenticação válido.");
      localStorage.setItem(TOKEN_KEY, data.token);
      setPending(null);
      if (data.requiresPin) onPinRequired(data.token);
      else onSuccess();
    } catch (e) {
      setError(e instanceof TypeError ? "Não foi possível ligar ao servidor." : e instanceof Error ? e.message : "Erro inesperado.");
    } finally {
      setBusy(false);
    }
  }

  // Guarda sempre a versão mais recente de `send` para o callback da Google.
  const sendRef = useRef(send);
  sendRef.current = send;

  async function nativeLogin() {
    if (!clientId || busy) return;
    setError("");
    try {
      const idToken = await nativeGoogleIdToken(clientId);
      if (!idToken) throw new Error("A Google não devolveu a identificação da conta.");
      await send({ idToken });
    } catch (e) {
      if (isCancel(e)) return; // o utilizador fechou a escolha de conta
      setError(e instanceof Error && e.message ? `Não foi possível entrar com a conta Google. ${e.message}` : "Não foi possível entrar com a conta Google.");
    }
  }

  useEffect(() => {
    if (!clientId || pending || NATIVE) return;
    let alive = true;
    loadGsi()
      .then(() => {
        if (!alive || !btnRef.current || !window.google) return;
        window.google.accounts.id.initialize({
          client_id: clientId,
          ux_mode: "popup",
          auto_select: false,
          callback: (r) => { void sendRef.current({ idToken: r.credential }); },
        });
        btnRef.current.innerHTML = "";
        window.google.accounts.id.renderButton(btnRef.current, {
          type: "standard", theme: "filled_black", size: "large", shape: "rectangular",
          text: "continue_with", logo_alignment: "left", locale: "pt-PT",
          width: Math.min(400, btnRef.current.clientWidth || 320),
        });
      })
      .catch(() => { if (alive) setError("Não foi possível carregar o início de sessão Google."); });
    return () => { alive = false; };
  }, [clientId, pending]);

  if (!clientId) return null;

  if (pending) {
    return (
      <div className="gsi-profile">
        <p className="gsi-profile-title">Falta só um passo</p>
        <p className="gsi-profile-text">
          {pending.email ? <>Para criar a conta de <strong>{pending.email}</strong>, indique</> : <>Indique</>} o seu telemóvel e um contacto de emergência (telefone e email).
        </p>
        <form
          className="gsi-profile-form"
          onSubmit={(e) => { e.preventDefault(); void send({ idToken: pending.idToken, phone, phoneEmergency, emergencyEmail }); }}
        >
          <label htmlFor="gsi-phone">Telemóvel</label>
          <PhoneInput id="gsi-phone" value={phone} onChange={setPhone} required disabled={busy} autoComplete="tel" />
          <label htmlFor="gsi-phone-em">Emergência</label>
          <PhoneInput id="gsi-phone-em" value={phoneEmergency} onChange={setPhoneEmergency} required disabled={busy} />
          <label htmlFor="gsi-email-em">Email de emergência</label>
          <input
            id="gsi-email-em"
            className="gsi-input"
            type="email"
            required
            autoComplete="off"
            placeholder="email de um familiar ou amigo"
            value={emergencyEmail}
            onChange={(e) => setEmergencyEmail(e.target.value)}
            disabled={busy}
          />
          {error && <p className="gsi-error" role="alert">{error}</p>}
          <div className="gsi-profile-actions">
            <button type="button" className="gsi-cancel" onClick={() => { setPending(null); setError(""); }} disabled={busy}>Cancelar</button>
            <button type="submit" className="gsi-submit" disabled={busy || !phone || !phoneEmergency || !emergencyEmail.trim()}>
              {busy ? "A criar conta…" : "Criar conta"}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="gsi-wrap" aria-busy={busy}>
      <div className="gsi-divider"><span>ou</span></div>
      {NATIVE ? (
        <button type="button" className="gsi-native-button" onClick={() => void nativeLogin()} disabled={disabled || busy}>
          <GoogleLogo />
          {busy ? "A entrar…" : "Continuar com Google"}
        </button>
      ) : (
        // Na web o clique tem de ir para o botão da Google (é ele que devolve a identificação da conta). Para ficar
        // igual ao da app Android, mostra-se o nosso botão e o da Google fica por cima, quase transparente.
        <div className={`gsi-web${disabled || busy ? " gsi-disabled" : ""}`}>
          <span className="gsi-native-button" aria-hidden="true">
            <GoogleLogo />
            {busy ? "A entrar…" : "Continuar com Google"}
          </span>
          <div ref={btnRef} className="gsi-button gsi-overlay" />
        </div>
      )}
      {error && <p className="gsi-error" role="alert">{error}</p>}
    </div>
  );
}

// Logótipo "G" da Google (cores oficiais), usado no botão da app Android e no da web.
function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.2C12.5 13.6 17.8 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z" />
      <path fill="#FBBC05" d="M10.6 28.5c-.5-1.4-.7-2.9-.7-4.5s.3-3.1.7-4.5l-7.9-6.2C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.2z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.8-5.8l-7.4-5.8c-2.1 1.4-4.8 2.2-8.4 2.2-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.2C6.6 42.6 14.6 48 24 48z" />
    </svg>
  );
}
