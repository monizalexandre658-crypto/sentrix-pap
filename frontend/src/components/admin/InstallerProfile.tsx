import { useEffect, useId, useState } from "react";
import { installerPhotoApi, type StaffUser } from "../../services/admin";
import { ApiError } from "../../services/api";
import { navigate } from "../../lib/navigation";
import { resizeImage } from "../../lib/imageResize";

// F6.2 — perfil do instalador. A foto mostra-se ao cliente da instalação (para saber quem lhe vai bater à porta)
// e à administração. Os outros dados da ficha são geridos pela administração.
export default function InstallerProfile({ me, base, onPhotoChanged }: { me: StaffUser; base: string; onPhotoChanged: (hasPhoto: boolean) => void }) {
  const inputId = useId();
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function load() {
    const next = await installerPhotoApi.ownPhotoUrl();
    setUrl((old) => { if (old) URL.revokeObjectURL(old); return next; });
  }
  useEffect(() => {
    void load();
    return () => setUrl((old) => { if (old) URL.revokeObjectURL(old); return null; });
  }, []);

  async function choose(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setError("Escolha uma fotografia."); return; }
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await installerPhotoApi.upload(await resizeImage(file));
      await load();
      onPhotoChanged(true);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : "Não foi possível guardar a foto.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await installerPhotoApi.remove();
      setUrl((old) => { if (old) URL.revokeObjectURL(old); return null; });
      onPhotoChanged(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível apagar a foto.");
    } finally {
      setBusy(false);
    }
  }

  const initials = me.name.trim().split(/\s+/).map((p) => p.charAt(0)).slice(0, 2).join("").toUpperCase() || "?";

  return (
    <div className="adm-tab adm-install">
      <button type="button" className="adm-linkish adm-back" onClick={() => navigate(base)}>← Instalações</button>
      <section className="adm-panel adm-profile">
        <div className="adm-profile-photo">
          {url ? <img src={url} alt={`Fotografia de ${me.name}`} /> : <span aria-hidden="true">{initials}</span>}
        </div>
        <div className="adm-profile-main">
          <h2 className="adm-task-title">{me.name}</h2>
          <p className="adm-sub">{me.email}</p>
          <p className="adm-sub">
            A sua fotografia aparece ao cliente quando a instalação é marcada e na confirmação, para ele saber quem lhe
            vai aparecer à porta. Use uma foto de cara, recente e com boa luz.
          </p>
          <div className="adm-task-actions">
            <label className="cc-primary-button adm-file-button" htmlFor={inputId} aria-disabled={busy}>
              {busy ? "A guardar..." : url ? "Trocar fotografia" : "Tirar ou escolher fotografia"}
            </label>
            <input id={inputId} className="adm-file-input" type="file" accept="image/*" capture="user" disabled={busy}
              onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
            {url && <button type="button" className="cc-button" onClick={() => void remove()} disabled={busy}>Apagar</button>}
          </div>
          {saved && <p className="adm-sub" role="status">Fotografia guardada.</p>}
          {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
          <p className="adm-sub">Os outros dados (telefone, morada) são atualizados pela administração.</p>
        </div>
      </section>
    </div>
  );
}
