import { useState, type FormEvent } from "react";
import emblem from "../../assets/sentrix-emblem.webp";
import { installerApi, type StaffUser } from "../../services/admin";
import { ApiError } from "../../services/api";

// Primeira entrada do instalador (ou depois de a administração repor a palavra-passe): troca a palavra-passe
// gerada por uma sua. A área do instalador é só email e palavra-passe (sem PIN).
// Até isto estar feito, o servidor recusa todo o resto (SETUP_REQUIRED).
export default function InstallerSetup({ user, onDone, onLeave }: { user: StaffUser; onDone: () => void; onLeave: () => void }) {
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mismatch = password2.length > 0 && password !== password2 ? "As palavras-passe não coincidem." : null;
  const ready = password.length >= 8 && password === password2;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await installerApi.setup(password);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível guardar. Tente novamente.");
      setBusy(false);
    }
  }

  return (
    <main className="adm-shell adm-shell-center">
      <form className="adm-gate inst-setup" onSubmit={submit}>
        <img src={emblem} alt="" width={52} height={52} />
        <span className="adm-crumb">Primeira entrada</span>
        <h1>Olá, {user.name.split(" ")[0]}</h1>
        <p className="adm-note">
          A palavra-passe que recebeu é temporária. Escolha uma sua: ninguém na administração fica a saber qual é.
        </p>
        <label className="adm-field">
          <span className="adm-sub">Nova palavra-passe <em>(mínimo 8 caracteres)</em></span>
          <input className="adm-search" type="password" autoComplete="new-password" required minLength={8} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
        </label>
        <label className="adm-field">
          <span className="adm-sub">Repetir a palavra-passe</span>
          <input className="adm-search" type="password" autoComplete="new-password" required value={password2} onChange={(e) => setPassword2(e.target.value)} disabled={busy} />
        </label>
        {(error || mismatch) && <div className="cc-dialog-error" role="alert"><p>{error ?? mismatch}</p></div>}
        <button type="submit" className="cc-primary-button" disabled={busy || !ready}>{busy ? "A guardar..." : "Guardar e entrar"}</button>
        <button type="button" className="adm-linkish" onClick={onLeave} disabled={busy}>Sair</button>
      </form>
    </main>
  );
}
