import { useState, type FormEvent } from "react";
import emblem from "../../assets/sentrix-emblem.webp";
import { adminApi, installerApi, type StaffUser } from "../../services/admin";
import { ApiError } from "../../services/api";

// Entrada da equipa, uma por área e separada da app de cliente: email e palavra-passe.
//   area="admin"     → só contas de administrador (/admin)
//   area="installer" → só contas de instalador (/instalador)
// A sessão fecha após 15 min sem uso e ao fechar o separador.
const TEXT = {
  admin: { crumb: "Área reservada à equipa", title: "Administração SentriX", note: "Só contas de administrador." },
  installer: { crumb: "Área técnica", title: "Instalador SentriX", note: "Só contas de instalador." },
};

export default function AdminLogin({ area = "admin", onLoggedIn }: { area?: "admin" | "installer"; onLoggedIn: (user: StaffUser) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Administração com dois passos: depois da palavra-passe, o código da app autenticadora.
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const t = TEXT[area];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (area === "installer") {
        onLoggedIn(await installerApi.login(email.trim(), password));
        return;
      }
      const step = await adminApi.login(email.trim(), password);
      setPassword("");
      if ("user" in step) { onLoggedIn(step.user); return; }
      setMfaToken(step.mfaToken);
      setBusy(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível entrar. Tente novamente.");
      setPassword("");
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    if (!mfaToken) return;
    setBusy(true);
    setError(null);
    try {
      onLoggedIn(await adminApi.loginMfa(mfaToken, code.trim()));
    } catch (err) {
      setCode("");
      setBusy(false);
      setError(err instanceof ApiError ? err.message : "Não foi possível entrar. Tente novamente.");
      // Bilhete expirado ou bloqueado: volta ao email e palavra-passe.
      if (err instanceof ApiError && (err.code === "MFA_EXPIRED" || err.code === "MFA_LOCKED")) setMfaToken(null);
    }
  }

  if (mfaToken) {
    return (
      <main className="adm-shell adm-shell-center">
        <form className="adm-gate" onSubmit={submitCode}>
          <img src={emblem} alt="" width={52} height={52} />
          <span className="adm-crumb">Verificação em dois passos</span>
          <h1>Código da app</h1>
          <p className="adm-note">Abra a app autenticadora e escreva o código de 6 dígitos da SentriX. Sem o telemóvel? Use um código de recuperação.</p>
          <label className="adm-field">
            <span className="adm-sub">Código</span>
            <input className="adm-search adm-mono-input" autoComplete="one-time-code" inputMode="text" maxLength={20} required autoFocus value={code}
              onChange={(e) => setCode(e.target.value)} disabled={busy} />
          </label>
          {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
          <button type="submit" className="cc-primary-button" disabled={busy || code.trim().length < 6}>{busy ? "A verificar..." : "Entrar"}</button>
          <button type="button" className="adm-linkish" onClick={() => { setMfaToken(null); setCode(""); setError(null); }}>Voltar</button>
        </form>
      </main>
    );
  }

  return (
    <main className="adm-shell adm-shell-center">
      <form className="adm-gate" onSubmit={submit}>
        <img src={emblem} alt="" width={52} height={52} />
        <span className="adm-crumb">{t.crumb}</span>
        <h1>{t.title}</h1>
        <label className="adm-field">
          <span className="adm-sub">Email</span>
          <input className="adm-search" type="email" autoComplete="username" inputMode="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
        </label>
        <label className="adm-field">
          <span className="adm-sub">Palavra-passe</span>
          <input className="adm-search" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
        </label>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <button type="submit" className="cc-primary-button" disabled={busy || !email || !password}>
          {busy ? "A entrar..." : "Entrar"}
        </button>
        <p className="adm-note">{t.note} A sessão fecha após 15 minutos sem uso. Entradas e tentativas ficam registadas.</p>
      </form>
    </main>
  );
}
