import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useVehicleLocation } from "../../hooks/useVehicleLocation";
import { useRouteGuard } from "../../hooks/useRouteGuard";
import { useNow } from "../../hooks/useNow";
import { COMPACT_QUERY, useMediaQuery } from "../../hooks/useMediaQuery";
import { getLocationState } from "../../lib/locationStatus";
import { describeVehicleOnRoute, distanceToRouteMeters } from "../../lib/routeGuard";
import RouteGuardPanel from "../routeguard/RouteGuardPanel";
import DocumentsPanel from "../documents/DocumentsPanel";
import SubscriptionCard, { SubscriptionBanner } from "../booking/SubscriptionCard";
import BookingPanel from "../booking/BookingPanel";
import InstallationAcceptance from "../documents/InstallationAcceptance";
import DeviceAnomalyBanner from "../device-health/DeviceAnomalyBanner";
import type { Vehicle } from "../../types/vehicle";
import sentrixLogo from "../../assets/sentrix-logo.png";
import OptionsPanel from "../options/OptionsPanel";
import { setTheme, useTheme } from "../../lib/theme";
import Icon, { type IconName } from "../common/Icon";
import SentrixAssistant from "../assistant/SentrixAssistant";
import NotificationsPrompt from "../account/NotificationsButton";
import EventsPanel from "../events/EventsPanel";
import RouteStepsCard from "../routeguard/RouteStepsCard";
import HistoryPanel from "../history/HistoryPanel";
import SentrixMapPanel from "../map/SentrixMapPanel";
import SecurityBar from "../security/SecurityBar";
import ModeControl from "../security/ModeControl";
import EditVehicleDialog from "../vehicle/EditVehicleDialog";
import PhoneKeyPanel from "../phonekey/PhoneKeyPanel";
import OccupantProtectionPanel from "../occupant/OccupantProtectionPanel";
import OccupantAlertDialog from "../occupant/OccupantAlertDialog";
import VehicleMenu from "../vehicle/VehicleMenu";
import VehicleViewerPanel from "../vehicle/VehicleViewerPanel";
import "./control-center.css";

const HIDE_3D_KEY = "sentrix_hide_vehicle_viewer";

type Drawer = "vehicles" | "history" | "phonekey" | "routeguard" | "documents" | "booking" | "occupant" | "options";

function readHiddenPreference(): boolean {
  try {
    return localStorage.getItem(HIDE_3D_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHiddenPreference(hidden: boolean) {
  try {
    localStorage.setItem(HIDE_3D_KEY, hidden ? "1" : "0");
  } catch {
    // Preferência de conveniência: sem armazenamento, volta ao valor por omissão.
  }
}

function DockButton({
  icon,
  label,
  active,
  onClick,
}: {
  icon: IconName;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="tx-dock-button" onClick={onClick} aria-pressed={active}>
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  );
}

function DrawerPanel({ title, onClose, onBack, children }: { title: string; onClose: () => void; onBack?: () => void; children: ReactNode }) {
  return (
    <aside className="tx-drawer" aria-label={title}>
      <header className="tx-drawer-header">
        {onBack && (
          <button type="button" className="tx-drawer-back" onClick={onBack} aria-label="Voltar ao menu">
            <Icon name="back" size={18} />
            <span>Voltar</span>
          </button>
        )}
        <h2>{title}</h2>
        <button type="button" className="cc-dialog-close" onClick={onClose} aria-label="Fechar painel">
          <Icon name="close" size={16} />
        </button>
      </header>
      {children}
    </aside>
  );
}

interface ControlCenterProps {
  vehicle: Vehicle;
  vehicles: Vehicle[];
  userName: string;
  emergencyPhone: string | null;
  onSelectVehicle: (vehicleId: number) => void;
  onAddVehicle: () => void;
  onVehicleChanged: () => void;
  onLogout: () => void;
  /** Conta: separa os locais guardados do RouteGuard neste dispositivo. */
  accountId: number | string;
  // Só existe para administradores: abre /admin.
  onOpenAdmin?: () => void;
  adminLabel?: string;
}

export default function ControlCenter({
  vehicle,
  vehicles,
  userName,
  emergencyPhone,
  onSelectVehicle,
  onAddVehicle,
  onVehicleChanged,
  onLogout,
  accountId,
  onOpenAdmin,
  adminLabel = "Admin",
}: ControlCenterProps) {
  const tracking = useVehicleLocation(vehicle.id);
  // A posição só serve de origem do RouteGuard se for válida (nunca uma posição rejeitada).
  const clock = useNow(15_000);
  const locationValid =
    tracking.location !== null &&
    getLocationState(tracking.location, clock + tracking.clockOffsetMs, tracking.recentThresholdMs) !== "invalid";
  const routeGuard = useRouteGuard(vehicle.id, tracking.location, locationValid);
  const [hide3d, setHide3d] = useState(readHiddenPreference);
  const [mapExpanded, setMapExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [eventsKey, setEventsKey] = useState(0);
  // Histórico junta os eventos e os percursos num só painel, com dois separadores.
  const [historyTab, setHistoryTab] = useState<"events" | "trips">("events");
  // Relatório aberto a partir do menu: a SecurityBar (que tem o contexto do roubo) abre o diálogo.
  const [reportSignal, setReportSignal] = useState(0);
  // Avisos por cima do mapa: um de cada vez. A confirmação da instalação passa à frente da anuidade.
  const [installNotice, setInstallNotice] = useState(false);
  // Anomalia no dispositivo (fase B): vem a seguir à instalação e antes da anuidade.
  const [anomalyNotice, setAnomalyNotice] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // O computador usa o mesmo layout do telemóvel: mapa no ecrã todo, painel do veículo translúcido pela
  // esquerda e as funções numa barra em baixo. No computador o painel começa aberto, porque há espaço.
  const phone = useMediaQuery(COMPACT_QUERY);
  const compact = true;
  const theme = useTheme();
  const [menuOpen, setMenuOpen] = useState(() => !window.matchMedia(COMPACT_QUERY).matches);
  // Painel aberto a partir do menu: "voltar" regressa ao menu.
  const [fromMenu, setFromMenu] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // ── Voltar (botão da app e botão "voltar" do Android/navegador) ──
  // Cada camada aberta (menu, painel) acrescenta um passo ao histórico; voltar tira o de cima. Fechar pelo ✕
  // apaga os passos que sobram, para o botão do telemóvel não ficar "preso" em passos vazios.
  const depth = phone ? (menuOpen || (drawer && fromMenu) ? 1 : 0) + (drawer ? 1 : 0) : 0;
  const pushedRef = useRef(0);
  const drawerRef = useRef(drawer);
  useEffect(() => {
    drawerRef.current = drawer;
  }, [drawer]);
  const ignorePopRef = useRef(false);
  useEffect(() => {
    if (depth > pushedRef.current) {
      for (let level = pushedRef.current + 1; level <= depth; level++) window.history.pushState({ sxLayer: level }, "");
      pushedRef.current = depth;
    } else if (depth < pushedRef.current) {
      ignorePopRef.current = true;
      window.history.go(depth - pushedRef.current);
      pushedRef.current = depth;
    }
  }, [depth]);
  useEffect(() => {
    function handlePop(event: PopStateEvent) {
      if (ignorePopRef.current) {
        ignorePopRef.current = false;
        return;
      }
      const target = typeof event.state?.sxLayer === "number" ? event.state.sxLayer : 0;
      pushedRef.current = target;
      // Fecha a camada de cima: o painel (e regressa ao menu, se veio de lá) ou o menu.
      if (drawerRef.current) {
        setDrawer(null);
        setFromMenu(false);
      }
      setMenuOpen(target >= 1);
    }
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, []);
  // Sem camadas no histórico (no computador não se acrescentam), fecha-se diretamente: o "voltar" do
  // browser sairia da página.
  const goBack = () => {
    if (pushedRef.current > 0) {
      window.history.back();
      return;
    }
    if (drawerRef.current) {
      setDrawer(null);
      setFromMenu(false);
    } else {
      setMenuOpen(false);
    }
  };

  // ── Folha do veículo no telemóvel: sobe de baixo e fecha para baixo (pelo mesmo caminho por onde veio).
  // Fecha com o ✕, tocando no mapa escurecido ou arrastando a pega para baixo.
  const sheetRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ startX: number; dx: number } | null>(null);
  const edgeRef = useRef<{ startX: number; startY: number } | null>(null);
  const [sheetClosing, setSheetClosing] = useState(false);
  useEffect(() => {
    if (!menuOpen) setSheetClosing(false);
  }, [menuOpen]);
  function closeSheet() {
    if (sheetClosing) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      goBack();
      return;
    }
    setSheetClosing(true);
    window.setTimeout(goBack, 220);
  }
  // Arrastar o painel para a esquerda fecha-o (pelo mesmo caminho por onde veio).
  function onGrabDown(event: ReactPointerEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest("button")) return;
    dragRef.current = { startX: event.clientX, dx: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onGrabMove(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || !sheetRef.current) return;
    drag.dx = Math.min(0, event.clientX - drag.startX);
    sheetRef.current.style.transition = "none";
    sheetRef.current.style.transform = `translateX(${drag.dx}px)`;
  }
  function onGrabUp() {
    const drag = dragRef.current;
    dragRef.current = null;
    const sheet = sheetRef.current;
    if (!drag || !sheet) return;
    sheet.style.transition = "";
    if (drag.dx < -80) {
      closeSheet();
    } else {
      // Não chegou ao limite: volta ao lugar, como uma mola.
      sheet.style.transform = "";
    }
  }
  // Puxar a partir da margem esquerda do ecrã abre o painel.
  function onEdgeDown(event: ReactPointerEvent<HTMLElement>) {
    edgeRef.current = { startX: event.clientX, startY: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onEdgeMove(event: ReactPointerEvent<HTMLElement>) {
    const edge = edgeRef.current;
    if (!edge) return;
    if (event.clientX - edge.startX > 40 && Math.abs(event.clientY - edge.startY) < 60) {
      edgeRef.current = null;
      setMenuOpen(true);
    }
  }
  function onEdgeUp() {
    edgeRef.current = null;
  }

  // Sair do ecrã completo pela tecla do navegador também tem de reduzir o mapa.
  useEffect(() => {
    function handleFullscreenChange() {
      const active = document.fullscreenElement === rootRef.current;
      setFullscreen(active);
      if (!active) setMapExpanded(false);
    }
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
      setDrawer(null);
      setMenuOpen(false);
      setFromMenu(false);
      setMapExpanded(false);
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  function toggle3d() {
    setHide3d((hidden) => {
      writeHiddenPreference(!hidden);
      return !hidden;
    });
  }

  function toggleDrawer(next: Drawer) {
    setFromMenu(compact && menuOpen);
    setMenuOpen(false);
    setDrawer((current) => (current === next ? null : next));
  }

  function closeDrawer() {
    setDrawer(null);
    setFromMenu(false);
  }

  function toggleExpanded() {
    setDrawer(null);

    if (mapExpanded) {
      setMapExpanded(false);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      return;
    }

    // Onde o navegador recusa (como no iPhone), o mapa ocupa só a janela.
    setMapExpanded(true);
    if (document.fullscreenEnabled) void rootRef.current?.requestFullscreen?.().catch(() => undefined);
  }

  const expandLabel = fullscreen
    ? "Sair de ecrã completo"
    : mapExpanded
      ? "Reduzir mapa"
      : document.fullscreenEnabled
        ? "Ver o mapa em ecrã completo"
        : "Expandir mapa";

  function handleSecurityChanged() {
    setEventsKey((value) => value + 1);
    onVehicleChanged();
  }

  // Resumo do percurso escolhido no cartão do mapa, com a posição do veículo em relação a ele.
  const selectedRoute = routeGuard.result?.routes.find((route) => route.id === routeGuard.selectedId) ?? null;
  const vehicleOnRoute =
    selectedRoute && tracking.location && locationValid
      ? describeVehicleOnRoute(
          distanceToRouteMeters([tracking.location.longitude, tracking.location.latitude], selectedRoute.geometry.coordinates),
          tracking.location.accuracy ?? null,
        )
      : null;
  const routeInfo = selectedRoute ? (
    // key: um percurso novo recomeça no primeiro passo.
    <RouteStepsCard
      key={selectedRoute.id}
      route={selectedRoute}
      vehicleOnRoute={vehicleOnRoute}
      onDetails={() => toggleDrawer("routeguard")}
      onClear={routeGuard.clear}
    />
  ) : null;

  const isSimulated = vehicle.device?.serial.startsWith("SIM-") ?? false;
  const device = tracking.device ?? vehicle.device ?? null;
  // No telemóvel a coluna esquerda só existe com o menu aberto (e liberta o 3D ao fechar).
  const showLeft = compact ? menuOpen : !mapExpanded;
  const dockButtons = (
    <>
      <DockButton icon="car" label="Veículos" active={drawer === "vehicles"} onClick={() => toggleDrawer("vehicles")} />
      <DockButton icon="history" label="Histórico" active={drawer === "history"} onClick={() => toggleDrawer("history")} />
      <DockButton icon="navigation" label="Rotas" active={drawer === "routeguard"} onClick={() => toggleDrawer("routeguard")} />
      <DockButton icon="list" label="Documentos" active={drawer === "documents"} onClick={() => toggleDrawer("documents")} />
      <DockButton icon="wrench" label="Instalação" active={drawer === "booking"} onClick={() => toggleDrawer("booking")} />
      <DockButton icon="key" label="Chave" active={drawer === "phonekey"} onClick={() => toggleDrawer("phonekey")} />
      <DockButton icon="users" label="Ocupantes" active={drawer === "occupant"} onClick={() => toggleDrawer("occupant")} />
      <DockButton icon="alert" label="Relatório" onClick={() => { setMenuOpen(false); setReportSignal((n) => n + 1); }} />
      {onOpenAdmin && <DockButton icon="shield" label={adminLabel} onClick={onOpenAdmin} />}
    </>
  );

  return (
    <div
      ref={rootRef}
      data-trust={vehicle.trustState ?? "NORMAL"}
      className={`tx-root${mapExpanded ? " tx-root-expanded" : ""}${compact ? " tx-compact" : ""}${compact && menuOpen ? " tx-menu-open" : ""}`}
    >
      {/* Telemóvel: o painel do veículo sai do lado esquerdo — pelo botão do carro no canto ou arrastando o dedo
          a partir da margem esquerda. Os botões das funções ficam numa barra em baixo, que desliza para o lado. */}
      {compact && !mapExpanded && (
        <>
          {!menuOpen && (<button
            type="button"
            className="tx-panel-button"
            onClick={() => setMenuOpen(true)}
            aria-label={`Abrir o painel do ${vehicle.brand} ${vehicle.model}`}
            aria-expanded={menuOpen}
            aria-controls="tx-vehicle-menu"
          >
            <Icon name="car" size={20} />
          </button>)}
          {!menuOpen && <div className="tx-edge-swipe" onPointerDown={onEdgeDown} onPointerMove={onEdgeMove} onPointerUp={onEdgeUp} onPointerCancel={onEdgeUp} aria-hidden="true" />}
          {/* No computador a barra fica à vista mesmo com o painel aberto. */}
          {(!menuOpen || !phone) && <nav className="tx-bottom-nav" aria-label="Opções">{dockButtons}</nav>}
        </>
      )}
      <NotificationsPrompt />
      {phone && menuOpen && <div className={`tx-sheet-backdrop${sheetClosing ? " is-closing" : ""}`} onClick={closeSheet} aria-hidden="true" />}

      {/* Com o mapa expandido só ficam o mapa e os botões; sair daqui também liberta o contexto WebGL do 3D. */}
      {showLeft && (
        <section
          id="tx-vehicle-menu"
          ref={sheetRef}
          className={`tx-left${compact ? " tx-sheet" : ""}${sheetClosing ? " is-closing" : ""}`}
          aria-label="Veículo selecionado"
        >
          {compact && (
            <div className="tx-sheet-grab" onPointerDown={onGrabDown} onPointerMove={onGrabMove} onPointerUp={onGrabUp} onPointerCancel={onGrabUp} aria-hidden="true">
              <span />
            </div>
          )}
          <header className="tx-left-top">
            <img src={sentrixLogo} alt="SENTRIX" className="tx-logo" />
            {isSimulated && <span className="tx-sim-chip">Dispositivo simulado</span>}
            {/* Opções de conta e de vista: pequenas, no topo, separadas das funções do veículo. */}
            <span className="tx-left-actions">
              {/* Fundo claro/escuro num só toque: a lua leva ao escuro, o sol ao claro. */}
              <button
                type="button"
                className="tx-head-button tx-head-icon tx-theme-toggle"
                onClick={() => setTheme(theme === "light" ? "dark" : "light")}
                aria-label={theme === "light" ? "Mudar para o modo escuro" : "Mudar para o modo claro"}
                title={theme === "light" ? "Modo escuro" : "Modo claro"}
              >
                <span key={theme} className="tx-theme-icon"><Icon name={theme === "light" ? "moon" : "sun"} size={15} /></span>
              </button>
              <button type="button" className="tx-head-button" onClick={toggle3d} aria-pressed={hide3d}>
                <Icon name="cube" size={15} />
                <span>{hide3d ? "Mostrar 3D" : "Ocultar 3D"}</span>
              </button>
              <button type="button" className="tx-head-button tx-head-logout" onClick={onLogout}>
                <Icon name="logout" size={15} />
                <span>Sair</span>
              </button>
            </span>
            {compact && (
              <button type="button" className="tx-sheet-close" onClick={closeSheet} aria-label="Fechar o painel">
                <Icon name="close" size={18} />
              </button>
            )}
          </header>

          <VehicleViewerPanel vehicle={vehicle} device={device} show3d={!hide3d} onVehicleChanged={onVehicleChanged} />

          {/* No telemóvel estes botões ficam na barra de baixo do mapa, sempre à vista. */}
          {!compact && (
            <footer className="tx-dock">
              <nav className="tx-dock-nav" aria-label="Opções">{dockButtons}</nav>
            </footer>
          )}
        </section>
      )}

      <SentrixMapPanel
        vehicleId={vehicle.id}
        tracking={tracking}
        userName={userName}
        expanded={mapExpanded}
        expandLabel={expandLabel}
        onToggleExpanded={toggleExpanded}
        // O modo fica sempre por baixo das ferramentas do mapa, no telemóvel e no computador.
        belowTools={<ModeControl key={vehicle.id} vehicle={vehicle} className="tx-mode-chip-map" />}
        route={routeGuard.mapRoute}
        routeInfo={routeInfo}
      />

      {/* Telemóvel: os botões de segurança ficam sempre ao centro, em baixo (o modo está por baixo das ferramentas). */}
      {compact && (
        <div className="tx-compact-security">
          <SecurityBar vehicle={vehicle} emergencyPhone={emergencyPhone} onChanged={handleSecurityChanged} showMode={false} showReport={false} reportSignal={reportSignal} />
        </div>
      )}

      {/* Computador: SOS e Declarar roubo ficam sempre no mapa, como no telemóvel — são as funções principais.
          Com o mapa expandido o menu não está à vista, por isso o Relatório junta-se a eles. */}
      {!compact && (
        <div className="tx-floating-security">
          <SecurityBar vehicle={vehicle} emergencyPhone={emergencyPhone} onChanged={handleSecurityChanged} showMode={false} showReport={mapExpanded} reportSignal={reportSignal} />
        </div>
      )}

      {drawer === "vehicles" && (
        <DrawerPanel title="Os meus veículos" onClose={closeDrawer} onBack={compact && fromMenu ? goBack : undefined}>
          <VehicleMenu
            vehicles={vehicles}
            activeVehicleId={vehicle.id}
            onSelect={onSelectVehicle}
            onAdd={onAddVehicle}
          />
        </DrawerPanel>
      )}

      {drawer === "history" && (
        <DrawerPanel title="Histórico" onClose={closeDrawer} onBack={compact && fromMenu ? goBack : undefined}>
          <div className="tx-tabs" role="tablist" aria-label="Histórico">
            <button type="button" role="tab" className="tx-tab" aria-selected={historyTab === "events"} onClick={() => setHistoryTab("events")}>Eventos</button>
            <button type="button" role="tab" className="tx-tab" aria-selected={historyTab === "trips"} onClick={() => setHistoryTab("trips")}>Percursos</button>
          </div>
          {historyTab === "events"
            ? <EventsPanel vehicleId={vehicle.id} refreshKey={eventsKey} isSimulated={isSimulated} />
            : <HistoryPanel vehicleId={vehicle.id} />}
        </DrawerPanel>
      )}

      {drawer === "routeguard" && (
        <DrawerPanel title="Rotas" onClose={closeDrawer} onBack={compact && fromMenu ? goBack : undefined}>
          <RouteGuardPanel guard={routeGuard} accountId={accountId} onShowOnMap={compact ? closeDrawer : undefined} />
        </DrawerPanel>
      )}

      {drawer === "documents" && (
        <DrawerPanel title="Documentos" onClose={closeDrawer} onBack={compact && fromMenu ? goBack : undefined}>
          <button type="button" className="cc-button tx-edit-vehicle" onClick={() => setEditing(true)}>
            <Icon name="edit" size={16} />
            Editar dados do veículo
          </button>
          <SubscriptionCard key={vehicle.id} vehicleId={vehicle.id} />
          <DocumentsPanel />
        </DrawerPanel>
      )}

      {drawer === "booking" && (
        <DrawerPanel title="Marcar instalação" onClose={closeDrawer} onBack={compact && fromMenu ? goBack : undefined}>
          <BookingPanel />
        </DrawerPanel>
      )}

      {drawer === "phonekey" && (
        <DrawerPanel title="Chave do telemóvel" onClose={closeDrawer} onBack={compact && fromMenu ? goBack : undefined}>
          <PhoneKeyPanel key={vehicle.id} vehicle={vehicle} />
        </DrawerPanel>
      )}

      {drawer === "occupant" && (
        <DrawerPanel title="Ninguém fica para trás" onClose={closeDrawer} onBack={compact && fromMenu ? goBack : undefined}>
          <OccupantProtectionPanel key={vehicle.id} vehicle={vehicle} />
        </DrawerPanel>
      )}

      {drawer === "options" && (
        <DrawerPanel title="Opções" onClose={closeDrawer} onBack={compact && fromMenu ? goBack : undefined}>
          <OptionsPanel />
        </DrawerPanel>
      )}

      {/* "Ninguém fica para trás": aviso urgente por cima de tudo quando o carro sente alguém lá dentro. */}
      <OccupantAlertDialog key={`occupant-${vehicle.id}`} vehicle={vehicle} emergencyPhone={emergencyPhone} />

      {/* Instalação concluída pelo técnico: o dono confirma aqui (PIN) e recebe o certificado e a garantia. */}
      <div className="dc-banner-slot">
        <InstallationAcceptance key={vehicle.id} vehicleId={vehicle.id} onOpenDocuments={() => toggleDrawer("documents")} onVisibleChange={setInstallNotice} />
        {!installNotice && <DeviceAnomalyBanner key={`anomaly-${vehicle.id}`} vehicleId={vehicle.id} onVisibleChange={setAnomalyNotice} />}
        {drawer !== "documents" && !installNotice && !anomalyNotice && <SubscriptionBanner key={`sub-${vehicle.id}`} vehicleId={vehicle.id} onOpen={() => toggleDrawer("documents")} />}
      </div>

      <SentrixAssistant />

      {editing && (
        <EditVehicleDialog
          vehicle={vehicle}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onVehicleChanged();
          }}
        />
      )}
    </div>
  );
}
