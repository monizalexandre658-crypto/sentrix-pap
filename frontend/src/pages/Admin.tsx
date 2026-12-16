import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import emblem from "../assets/sentrix-emblem.webp";
import AdminBackdrop from "../components/admin/AdminBackdrop";
import { setAdminTheme, useAdminTheme } from "../lib/adminTheme";
import AdminMfaSetup from "../components/admin/AdminMfaSetup";
import { adminApi, getAdminToken, ADMIN_LOGGED_OUT_EVENT, type StaffRole, type StaffUser } from "../services/admin";
import AdminLogin from "../components/admin/AdminLogin";
import AdminIntro, { adminIntroSeen } from "../components/admin/AdminIntro";
import { navigate } from "../lib/navigation";
import Icon, { type IconName } from "../components/common/Icon";
import OverviewTab from "../components/admin/OverviewTab";
import DevicesTab from "../components/admin/DevicesTab";
import UsersTab from "../components/admin/UsersTab";
import AuditTab from "../components/admin/AuditTab";
import InstallationsTab from "../components/admin/InstallationsTab";
import OrdersTab from "../components/admin/OrdersTab";
import InstallersTab from "../components/admin/InstallersTab";
import IncidentsTab from "../components/admin/IncidentsTab";
import FleetTab from "../components/admin/FleetTab";
import DiagnosticsTab from "../components/admin/DiagnosticsTab";
import "../components/control-center/control-center.css";
import "../components/admin/admin.css";

type SectionId = "overview" | "incidents" | "devices" | "diagnostics" | "installations" | "orders" | "installers" | "users" | "audit" | "fleet";

interface Section {
  id: SectionId;
  slug: string;
  label: string;
  icon: IconName;
  roles: StaffRole[];
  lead: string;
}

// O menu mostra só o que o perfil pode usar. Quem decide é o servidor (requireRole em /api/admin).
const SECTIONS: Section[] = [
  { id: "overview", slug: "visao-geral", label: "Visão geral", icon: "grid", roles: ["ADMIN"], lead: "Estado da plataforma em tempo real." },
  { id: "incidents", slug: "ocorrencias", label: "Ocorrências", icon: "alert", roles: ["ADMIN"], lead: "Veículos fora do normal: acompanhar, intervir e concluir." },
  { id: "devices", slug: "dispositivos", label: "Dispositivos", icon: "chip", roles: ["ADMIN"], lead: "Séries, códigos de associação e contacto com o servidor." },
  { id: "diagnostics", slug: "diagnostico", label: "Diagnóstico", icon: "pulse", roles: ["ADMIN"], lead: "Estado técnico de cada dispositivo: comunicação, alimentação, rede, GNSS, memória e sensores." },
  { id: "installations", slug: "instalacoes", label: "Instalações", icon: "wrench", roles: ["ADMIN"], lead: "Atribuir tarefas aos instaladores e acompanhar as instalações (feitas em /instalador)." },
  { id: "orders", slug: "encomendas", label: "Encomendas", icon: "cube", roles: ["ADMIN"], lead: "Vendas: comprovativo assinado (não serve de fatura) e referência da fatura emitida no programa certificado." },
  { id: "installers", slug: "instaladores", label: "Instaladores", icon: "key", roles: ["ADMIN"], lead: "Contas da equipa de instalação: criar, dados, acesso e instalações feitas." },
  { id: "users", slug: "utilizadores", label: "Utilizadores", icon: "users", roles: ["ADMIN"], lead: "Contas, perfis e acesso." },
  { id: "audit", slug: "auditoria", label: "Auditoria", icon: "history", roles: ["ADMIN"], lead: "Registo das ações sensíveis." },
  { id: "fleet", slug: "frota", label: "Frota", icon: "car", roles: ["ADMIN"], lead: "Todos os veículos: características, dono e contactos." },
];

const ROLE_LABEL: Record<StaffRole, string> = { ADMIN: "Administrador", INSTALLER: "Instalador" };
const COLLAPSE_KEY = "sentrix_admin_sidebar";

function sectionsFor(role: StaffRole) {
  return SECTIONS.filter((s) => s.roles.includes(role));
}

function slugFromPath(pathname: string): string {
  return pathname.replace(/^\/admin\/?/, "").split("/")[0] ?? "";
}

// /admin/dispositivos/12 → 12 (detalhe de um dispositivo).
function detailIdFromPath(pathname: string): number | null {
  const n = Number(pathname.replace(/^\/admin\/?/, "").split("/")[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function readCollapsed(): boolean {
  // Por omissão, só ícones (barra fina): o mapa e os cartões ficam com o espaço. Quem abrir o menu, fica aberto.
  try { return localStorage.getItem(COLLAPSE_KEY) !== "0"; } catch { return true; }
}


// Administração em /admin/<secção>, separada da app de cliente e da área do instalador (/instalador):
// entrada própria com email e palavra-passe, só para contas de administrador.
// O servidor decide o acesso; aqui só se esconde o que não é para mostrar.
export default function Admin(_props: { onExit: () => void }) {
  const [me, setMe] = useState<StaffUser | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "login">(() => (getAdminToken() ? "loading" : "login"));
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [introDone, setIntroDone] = useState(adminIntroSeen);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const theme = useAdminTheme();
  // Marca da secção ativa: uma pastilha que desliza até ao item escolhido (em vez de saltar).
  const navRef = useRef<HTMLElement>(null);
  const [pill, setPill] = useState<{ y: number; h: number; x: number; w: number } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Com token guardado nesta aba, confirma-o no servidor; sem ele, mostra a entrada.
  useEffect(() => {
    if (state !== "loading") return;
    let alive = true;
    adminApi.me()
      .then((user) => { if (alive) { setMe(user); setState("ok"); } })
      .catch(() => alive && setState("login"));
    return () => { alive = false; };
  }, [state]);

  // Sessão terminada no servidor (15 min sem uso, conta suspensa ou perfil retirado): volta à entrada.
  useEffect(() => {
    const onLoggedOut = () => { setMe(null); setState("login"); };
    window.addEventListener(ADMIN_LOGGED_OUT_EVENT, onLoggedOut);
    return () => window.removeEventListener(ADMIN_LOGGED_OUT_EVENT, onLoggedOut);
  }, []);

  const leave = useCallback(async () => {
    try { await adminApi.logout(); } catch { /* expira sozinha */ }
    setMe(null);
    setState("login");
  }, []);

  useEffect(() => {
    const onPop = () => { setPathname(window.location.pathname); setDrawerOpen(false); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    try { localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0"); } catch { /* sem armazenamento */ }
  }, [collapsed]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawerOpen(false); };
    // A gaveta só existe em ecrãs estreitos (admin.css, 960px): ao alargar, fecha.
    const wide = window.matchMedia("(min-width: 961px)");
    const onWide = () => { if (wide.matches) setDrawerOpen(false); };
    window.addEventListener("keydown", onKey);
    wide.addEventListener("change", onWide);
    return () => {
      window.removeEventListener("keydown", onKey);
      wide.removeEventListener("change", onWide);
    };
  }, [drawerOpen]);

  const role: StaffRole | null = me?.role ?? null;
  const allowed = role ? sectionsFor(role) : [];
  const current = allowed.find((s) => s.slug === slugFromPath(pathname)) ?? allowed[0];

  // Endereço sem secção, desconhecido ou de outro perfil → a primeira secção permitida.
  // Um subendereço da secção certa (ex.: /admin/dispositivos/12) mantém-se.
  useEffect(() => {
    if (state !== "ok" || !current) return;
    const wanted = `/admin/${current.slug}`;
    if (slugFromPath(window.location.pathname) !== current.slug) {
      window.history.replaceState({}, "", wanted);
      setPathname(wanted);
    }
  }, [state, current]);

  useEffect(() => {
    if (current) document.title = `${current.label} · SentriX`;
    return () => { document.title = "SentriX"; };
  }, [current]);

  // Mede o item ativo e leva a pastilha até lá (também ao recolher/abrir o menu e ao mudar o tamanho da janela).
  const activeId = current?.id;
  const meReady = state === "ok" && !me?.mfaSetupRequired;
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || !meReady) return;
    const place = () => {
      const el = nav.querySelector<HTMLElement>(".adm-nav-active");
      setPill(el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [activeId, collapsed, meReady]);

  const go = useCallback((id: SectionId) => {
    const target = SECTIONS.find((s) => s.id === id);
    if (target) navigate(`/admin/${target.slug}`);
    setDrawerOpen(false);
  }, []);

  if (state === "loading") {
    return <main className="adm-shell adm-shell-center"><AdminBackdrop /><div className="adm-empty">A verificar o acesso...</div></main>;
  }

  if (state === "login" || !role || !current) {
    if (!introDone) return <AdminIntro onDone={() => setIntroDone(true)} />;
    return <><AdminBackdrop /><AdminLogin area="admin" onLoggedIn={(user) => { setMe(user); setState("ok"); }} /></>;
  }

  // Verificação em dois passos ainda por ativar: obrigatória antes de tudo o resto.
  if (me?.mfaSetupRequired) {
    return <><AdminBackdrop /><AdminMfaSetup user={me} onLeave={() => void leave()} onDone={() => setMe({ ...me, mfaSetupRequired: false, mfaEnabled: true })} /></>;
  }

  return (
    <div className={`adm-shell adm-v2${theme === "dark" ? " adm-night" : ""}${collapsed ? " adm-collapsed" : ""}${drawerOpen ? " adm-drawer-open" : ""}`}>
      <aside className="adm-side" id="adm-side" aria-label="Menu da administração">
        <div className="adm-side-brand">
          <img src={emblem} alt="" width={30} height={30} />
          <div className="adm-side-text">
            <span className="adm-brand-name">SENTRIX</span>
            <span className="adm-brand-tag">{role === "ADMIN" ? "Administração" : "Área técnica"}</span>
          </div>
          <button type="button" className="adm-icon-button adm-drawer-close" onClick={() => setDrawerOpen(false)} aria-label="Fechar menu">
            <Icon name="close" size={18} />
          </button>
        </div>

        <nav className="adm-nav" ref={navRef}>
          {pill && <span className="adm-nav-pill" aria-hidden="true"
            style={{ transform: `translate(${pill.x}px, ${pill.y}px)`, width: pill.w, height: pill.h }} />}
          {allowed.map((s) => (
            <a
              key={s.id}
              href={`/admin/${s.slug}`}
              className={`adm-nav-item${s.id === current.id ? " adm-nav-active" : ""}`}
              aria-current={s.id === current.id ? "page" : undefined}
              title={collapsed ? s.label : undefined}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                go(s.id);
              }}
            >
              <Icon name={s.icon} size={18} />
              <span className="adm-side-text">{s.label}</span>
            </a>
          ))}
        </nav>

        <div className="adm-side-foot">
          <div className="adm-me" title={me?.email}>
            <span className="adm-avatar" aria-hidden="true">{(me?.name ?? "?").trim().charAt(0).toUpperCase()}</span>
            <span className="adm-side-text">
              <strong>{me?.name}</strong>
              <span className="adm-role">{ROLE_LABEL[role]}</span>
            </span>
          </div>
          <button
            type="button"
            className="adm-nav-item adm-theme-toggle"
            onClick={() => setAdminTheme(theme === "dark" ? "light" : "dark")}
            aria-pressed={theme === "dark"}
            title={collapsed ? (theme === "dark" ? "Modo claro" : "Modo escuro") : undefined}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
            <span className="adm-side-text">{theme === "dark" ? "Modo claro" : "Modo escuro"}</span>
          </button>
          <button type="button" className="adm-nav-item adm-exit" onClick={leave} title={collapsed ? "Sair da administração" : undefined}>
            <Icon name="logout" size={18} />
            <span className="adm-side-text">Sair da administração</span>
          </button>
          <button
            type="button"
            className="adm-nav-item adm-collapse-toggle"
            onClick={() => setCollapsed((v) => !v)}
            aria-pressed={collapsed}
            title={collapsed ? "Expandir menu" : undefined}
          >
            <Icon name="sidebar" size={18} />
            <span className="adm-side-text">Recolher menu</span>
          </button>
        </div>
      </aside>

      <div className="adm-scrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />

      <div className="adm-main">
        <header className="adm-topbar">
          <button
            type="button"
            className="adm-icon-button adm-menu-button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Abrir menu"
            aria-controls="adm-side"
            aria-expanded={drawerOpen}
          >
            <Icon name="menu" size={20} />
          </button>
          <div className="adm-heading">
            <span className="adm-crumb">{role === "ADMIN" ? "Administração" : "Área técnica"}</span>
            <h1>{current.label}</h1>
            <p>{current.lead}</p>
          </div>
        </header>

        {/* key: ao mudar de secção o conteúdo entra de novo, com a transição curta (sobe e aparece). */}
        <section key={current.id} className="adm-body adm-enter" aria-label={current.label}>
          {current.id === "overview" && <OverviewTab onGoto={go} />}
          {current.id === "incidents" && <IncidentsTab detailId={detailIdFromPath(pathname)} />}
          {current.id === "devices" && <DevicesTab detailId={detailIdFromPath(pathname)} />}
          {current.id === "diagnostics" && <DiagnosticsTab />}
          {current.id === "installations" && <InstallationsTab api={adminApi} base="/admin/instalacoes" readOnly detailId={detailIdFromPath(pathname)} isNewTask={pathname.endsWith("/instalacoes/nova-tarefa")} />}
          {current.id === "orders" && <OrdersTab detailId={detailIdFromPath(pathname)} isNew={pathname.endsWith("/encomendas/nova")} />}
          {current.id === "installers" && <InstallersTab detailId={detailIdFromPath(pathname)} isNew={pathname.endsWith("/instaladores/novo")} />}
          {current.id === "users" && <UsersTab currentUserId={me?.id ?? null} />}
          {current.id === "audit" && <AuditTab />}
          {current.id === "fleet" && <FleetTab detailId={detailIdFromPath(pathname)} />}
        </section>

      </div>
    </div>
  );
}
