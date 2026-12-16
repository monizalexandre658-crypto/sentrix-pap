import { useCallback, useEffect, useState } from "react";
import emblem from "../assets/sentrix-emblem.webp";
import { installerApi, installerPhotoApi, getInstallerToken, INSTALLER_LOGGED_OUT_EVENT, STAFF_SETUP_REQUIRED_EVENT, type StaffUser } from "../services/admin";
import AdminLogin from "../components/admin/AdminLogin";
import AdminBackdrop from "../components/admin/AdminBackdrop";
import InstallerSetup from "../components/admin/InstallerSetup";
import InstallationsTab from "../components/admin/InstallationsTab";
import InstallerProfile from "../components/admin/InstallerProfile";
import InstallerVisits from "../components/admin/InstallerVisits";
import Icon from "../components/common/Icon";
import { navigate } from "../lib/navigation";
import "../components/control-center/control-center.css";
import "../components/admin/admin.css";

// Área do instalador em /instalador, separada da administração (/admin) e da app de cliente.
// Entrada com email e palavra-passe, só para contas de instalador. Pensada para o telemóvel, no carro:
//   /instalador        → as minhas instalações
//   /instalador/nova   → verificar o dispositivo e abrir uma instalação
//   /instalador/<id>   → montagem, teste final, concluir e certificado
const BASE = "/instalador";

function routeOf(pathname: string): { detailId: number | null; isNew: boolean; isProfile: boolean } {
  const rest = pathname.slice(BASE.length).replace(/^\/+|\/+$/g, "");
  if (rest === "nova") return { detailId: null, isNew: true, isProfile: false };
  if (rest === "perfil") return { detailId: null, isNew: false, isProfile: true };
  const id = /^\d+$/.test(rest) ? Number(rest) : null;
  return { detailId: id, isNew: false, isProfile: false };
}

export default function Installer() {
  const [me, setMe] = useState<StaffUser | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "login">(() => (getInstallerToken() ? "loading" : "login"));
  const [pathname, setPathname] = useState(() => window.location.pathname);
  // F6.2: fotografia no avatar do cabeçalho (lida com o token; o URL local é libertado ao trocar).
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [photoVersion, setPhotoVersion] = useState(0);
  const hasPhoto = Boolean(me?.hasPhoto);
  useEffect(() => {
    let alive = true;
    if (!hasPhoto) { setAvatarUrl((old) => { if (old) URL.revokeObjectURL(old); return null; }); return; }
    void installerPhotoApi.ownPhotoUrl().then((url) => {
      if (!alive) { if (url) URL.revokeObjectURL(url); return; }
      setAvatarUrl((old) => { if (old) URL.revokeObjectURL(old); return url; });
    });
    return () => { alive = false; };
  }, [hasPhoto, photoVersion]);

  useEffect(() => {
    if (state !== "loading") return;
    let alive = true;
    installerApi.me()
      .then((user) => { if (alive) { setMe(user); setState("ok"); } })
      .catch(() => alive && setState("login"));
    return () => { alive = false; };
  }, [state]);

  // Sessão terminada no servidor (15 min sem uso, conta suspensa ou perfil retirado): volta à entrada.
  useEffect(() => {
    const onLoggedOut = () => { setMe(null); setState("login"); };
    window.addEventListener(INSTALLER_LOGGED_OUT_EVENT, onLoggedOut);
    return () => window.removeEventListener(INSTALLER_LOGGED_OUT_EVENT, onLoggedOut);
  }, []);

  // O servidor exige a troca da palavra-passe (ex.: a administração acabou de a repor): mostra esse ecrã.
  useEffect(() => {
    const onSetup = () => setMe((m) => (m ? { ...m, setupRequired: true } : m));
    window.addEventListener(STAFF_SETUP_REQUIRED_EVENT, onSetup);
    return () => window.removeEventListener(STAFF_SETUP_REQUIRED_EVENT, onSetup);
  }, []);

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    document.title = "Instalador · SentriX";
    return () => { document.title = "SentriX"; };
  }, []);

  const leave = useCallback(async () => {
    try { await installerApi.logout(); } catch { /* expira sozinha */ }
    setMe(null);
    setState("login");
  }, []);

  if (state === "loading") {
    return <main className="adm-shell adm-shell-center"><AdminBackdrop /><div className="adm-empty">A verificar o acesso...</div></main>;
  }
  if (state === "login" || !me) {
    return <><AdminBackdrop /><AdminLogin area="installer" onLoggedIn={(user) => { setMe(user); setState("ok"); }} /></>;
  }
  // Primeira entrada: trocar a palavra-passe gerada pela administração antes de tudo.
  if (me.setupRequired) {
    return <InstallerSetup user={me} onLeave={leave} onDone={() => setMe({ ...me, setupRequired: false })} />;
  }

  const { detailId, isNew, isProfile } = routeOf(pathname);

  return (
    <div className="adm-shell inst-shell">
      <header className="inst-bar">
        <div className="inst-brand">
          <img src={emblem} alt="" width={28} height={28} />
          <span>
            <span className="adm-brand-name">SENTRIX</span>
            <span className="adm-brand-tag">Instalador</span>
          </span>
        </div>
        <div className="inst-me">
          {/* F6.2: o avatar abre o perfil (fotografia). */}
          <button type="button" className="adm-avatar adm-avatar-button" onClick={() => navigate(`${BASE}/perfil`)}
            aria-label="O meu perfil" title="O meu perfil">
            {avatarUrl ? <img src={avatarUrl} alt="" /> : (me.name.trim().charAt(0).toUpperCase() || "?")}
          </button>
          <strong title={me.email}>{me.name}</strong>
          <button type="button" className="adm-action" onClick={leave}>
            <Icon name="logout" size={16} /> Sair
          </button>
        </div>
      </header>

      <main className="adm-main inst-main">
        <div className="adm-heading inst-heading">
          <span className="adm-crumb">Área técnica</span>
          <h1>Instalações</h1>
          <p>Verificar o dispositivo, montar, fazer o teste final e emitir o certificado.</p>
        </div>
        <section className="adm-body" aria-label="Instalações">
          {isProfile
            ? <InstallerProfile me={me} base={BASE} onPhotoChanged={(hasPhoto) => { setMe({ ...me, hasPhoto }); setPhotoVersion((v) => v + 1); }} />
            : (
              <>
                {/* Fase B: visitas de assistência atribuídas, só na lista (não no detalhe nem na nova instalação). */}
                {detailId === null && !isNew && <InstallerVisits />}
                <InstallationsTab api={installerApi} base={BASE} detailId={detailId} isNew={isNew} />
              </>
            )}
        </section>
      </main>
    </div>
  );
}
