import { useEffect, useState, type FormEvent } from "react";
import QRCode from "qrcode";
import emblem from "../../assets/sentrix-emblem.webp";
import { adminApi, type StaffUser } from "../../services/admin";
import { ApiError } from "../../services/api";

// Ativar a verificação em dois passos (obrigatória na administração). Até estar feita, o servidor recusa o resto
// (MFA_SETUP_REQUIRED). 1) ler o QR na app autenticadora; 2) escrever o código e o PIN; 3) guardar os códigos de
// recuperação, que só aparecem agora.
export default function AdminMfaSetup({ user, onDone, onLeave }: { user: StaffUser; onDone: () => void; onLeave: () => void }) {
  const [setup, setSetup] = useState<{ qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setError(null);
    try {
      const s = await adminApi.mfaSetup();
      const qr = await QRCode.toDataURL(s.otpauthUri, { errorCorrectionLevel: "M", margin: 1, width: 220, color: { dark: "#0a0f1c", light: "#ffffff" } });
      setSetup({ qr, secret: s.secret });
      setCode("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível começar. Tente novamente.");
    }
  }
  useEffect(() => { void start(); }, []);

  async function enable(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCodes(await adminApi.mfaEnable(code.replace(/\s/g, ""), pin));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível ativar. Tente novamente.");
      setPin("");
      if (err instanceof ApiError && err.code === "MFA_SETUP_EXPIRED") void start();
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!codes) return;
    try { await navigator.clipboard.writeText(codes.join("\n")); setCopied(true); } catch { setCopied(false); }
  }

  if (codes) {
    return (
      <main className="adm-shell adm-shell-center">
        <section className="adm-gate adm-mfa" aria-label="Códigos de recuperação">
          <img src={emblem} alt="" width={52} height={52} />
          <span className="adm-crumb">Verificação em dois passos ativa</span>
          <h1>Guarde estes códigos</h1>
          <p className="adm-note">Se perder o telemóvel, cada código abre a administração uma vez. <strong>Só aparecem agora.</strong> Guarde-os num gestor de palavras-passe ou em papel, longe do computador.</p>
          <ol className="adm-mfa-codes">{codes.map((c) => <li key={c}>{c}</li>)}</ol>
          <button type="button" className="cc-button" onClick={() => void copy()}>{copied ? "Copiados" : "Copiar os códigos"}</button>
          <label className="adm-order-paid"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> Guardei os códigos num sítio seguro</label>
          <button type="button" className="cc-primary-button" disabled={!saved} onClick={onDone}>Entrar na administração</button>
        </section>
      </main>
    );
  }

  return (
    <main className="adm-shell adm-shell-center">
      <form className="adm-gate adm-mfa" onSubmit={enable}>
        <img src={emblem} alt="" width={52} height={52} />
        <span className="adm-crumb">Obrigatório para entrar</span>
        <h1>Verificação em dois passos</h1>
        <p className="adm-note">Olá, {user.name.split(" ")[0]}. Além da palavra-passe, a administração passa a pedir um código do telemóvel. Instale uma app autenticadora (Google Authenticator, Microsoft Authenticator ou outra) e leia este QR.</p>
        {setup ? (
          <>
            <img className="adm-mfa-qr" src={setup.qr} alt="Código QR para a app autenticadora" width={220} height={220} />
            <details className="adm-mfa-manual">
              <summary>Não consigo ler o QR</summary>
              <p className="adm-sub">Na app, escolha "introduzir chave" e escreva:</p>
              <code className="adm-serial">{setup.secret}</code>
            </details>
          </>
        ) : !error && <p className="adm-sub">A preparar o código QR…</p>}
        <label className="adm-field">
          <span className="adm-sub">Código de 6 dígitos da app</span>
          <input className="adm-search adm-mono-input" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={7} required value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, ""))} disabled={busy || !setup} />
        </label>
        <label className="adm-field">
          <span className="adm-sub">O seu PIN de 6 dígitos</span>
          <input className="adm-search" type="password" inputMode="numeric" autoComplete="off" pattern="\d{6}" maxLength={6} required value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} disabled={busy || !setup} />
        </label>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <button type="submit" className="cc-primary-button" disabled={busy || !setup || code.length !== 6 || pin.length !== 6}>{busy ? "A ativar..." : "Ativar"}</button>
        <button type="button" className="adm-linkish" onClick={onLeave}>Sair</button>
      </form>
    </main>
  );
}
