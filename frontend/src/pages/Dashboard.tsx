import { useCallback, useEffect, useState } from "react";
import { useVisiblePolling } from "../hooks/useVisiblePolling";
import { apiFetch, sessionClosed } from "../services/api";
import { listVehicles } from "../services/vehicles";
import { registerPush, unregisterPush } from "../services/push";
import { unregisterWebPush } from "../services/webpush";
import SentrixAssistant from "../components/assistant/SentrixAssistant";
import ControlCenter from "../components/control-center/ControlCenter";
import AddVehicleDialog from "../components/vehicle/AddVehicleDialog";
import EmergencyEmailDialog from "../components/account/EmergencyEmailDialog";
import Dialog from "../components/common/Dialog";
import BookingPanel from "../components/booking/BookingPanel";
import type { Vehicle } from "../types/vehicle";
import "./Dashboard.css";
import { SentrixLogo } from "../components/common/SentrixBrand";

const ACTIVE_VEHICLE_KEY = "sentrix_active_vehicle";
const VEHICLE_POLL_MS = 15_000;

function readActiveVehicle(): number | null {
  try {
    const stored = Number(localStorage.getItem(ACTIVE_VEHICLE_KEY));
    return Number.isInteger(stored) && stored > 0 ? stored : null;
  } catch {
    return null;
  }
}

function writeActiveVehicle(vehicleId: number) {
  try {
    localStorage.setItem(ACTIVE_VEHICLE_KEY, String(vehicleId));
  } catch {
    // Preferência de conveniência: sem armazenamento, escolhe o primeiro veículo.
  }
}

interface User {
  id: number;
  name: string;
  email: string;
  phoneEmergency?: string | null;
  emergencyEmail?: string | null;
  role?: "USER" | "INSTALLER" | "ADMIN";
}

function Dashboard() {
  const [user, setUser] = useState<User | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeVehicleId, setActiveVehicleId] = useState<number | null>(readActiveVehicle);
  const [adding, setAdding] = useState(false);
  // F7: marcar a instalação online (quem ainda não tem o dispositivo).
  const [booking, setBooking] = useState(false);

  const reloadVehicles = useCallback(async () => {
    try {
      setVehicles(await listVehicles());
    } catch {
      // Mantém a lista atual; a próxima consulta volta a tentar e os painéis mostram os seus próprios erros.
    }
  }, []);

  // Mantém atualizados a confiança, o imobilizador e a documentação de todos os veículos.
  useVisiblePolling(reloadVehicles, VEHICLE_POLL_MS, !loading && !error);

  useEffect(() => {
    let active = true;

    async function loadDashboard() {
      try {
        const userData = await apiFetch("/api/auth/me");
        const vehicleList = await listVehicles();

        if (!active) return;

        setUser(userData.user);
        setVehicles(vehicleList);
      } catch (err) {
        if (!active) return;

        setError(
          err instanceof Error
            ? err.message
            : "Não foi possível carregar os dados.",
        );
      } finally {
        if (active) setLoading(false);
      }
    }

    loadDashboard();

    return () => {
      active = false;
    };
  }, []);

  // Avisos urgentes no telemóvel (Android): pede autorização uma vez por arranque; sem Firebase não faz nada.
  useEffect(() => { void registerPush(); }, []);

  function handleLogout() {
    // Sair termina a sessão de vez: depois, só com email e palavra-passe.
    unregisterPush();
    unregisterWebPush();
    localStorage.removeItem("sentrix_token");
    localStorage.removeItem("sentrix_expired_token");
    sessionClosed();
    window.dispatchEvent(new Event("sentrix:session-expired"));
  }

  if (loading) {
    return (
      <main className="dashboard-page dashboard-centered">
        <div className="dashboard-loading" role="status">
          <span className="loading-indicator" aria-hidden="true" />
          <p>A preparar o seu espaço SentriX...</p>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="dashboard-page dashboard-centered">
        <section className="dashboard-message-card" role="alert">
          <span className="message-symbol" aria-hidden="true">!</span>
          <p className="eyebrow">SENTRIX</p>
          <h1>Não foi possível carregar os dados</h1>
          <p className="message-description">{error}</p>
          <button className="primary-button" onClick={handleLogout}>
            Voltar ao início de sessão
          </button>
        </section>
      </main>
    );
  }

  const firstName = user?.name?.trim().split(/\s+/)[0] || "Condutor";
  // Contas antigas: o email do contacto de emergência passou a ser obrigatório e é pedido antes de continuar.
  const emergencyGate = user && !user.emergencyEmail ? (
    <EmergencyEmailDialog
      accountEmail={user.email}
      onSaved={(emergencyEmail) => setUser((u) => (u ? { ...u, emergencyEmail } : u))}
      onLogout={handleLogout}
    />
  ) : null;
  const activeVehicle = vehicles.find((vehicle) => vehicle.id === activeVehicleId) ?? vehicles[0] ?? null;

  function selectVehicle(vehicleId: number) {
    setActiveVehicleId(vehicleId);
    writeActiveVehicle(vehicleId);
  }

  function handleCreated(vehicle: Vehicle) {
    setAdding(false);
    selectVehicle(vehicle.id);
    void reloadVehicles();
  }

  if (activeVehicle) {
    return (
      <main className="dashboard-control-center">
        <ControlCenter
          key={activeVehicle.id}
          vehicle={activeVehicle}
          vehicles={vehicles}
          userName={firstName}
          emergencyPhone={user?.phoneEmergency ?? null}
          onSelectVehicle={selectVehicle}
          onAddVehicle={() => setAdding(true)}
          onVehicleChanged={() => void reloadVehicles()}
          onLogout={handleLogout}
          accountId={user?.id ?? "sem-conta"}
        />
        {adding && <AddVehicleDialog onClose={() => setAdding(false)} onCreated={handleCreated} />}
        {emergencyGate}
      </main>
    );
  }

  return (
    <main className="dashboard-page">
      <header className="dashboard-header">
        <a className="dashboard-brand" href="#" aria-label="SentriX — página inicial">
          <SentrixLogo layout="horizontal" label="SENTRIX" className="dashboard-brand-logo" />
        </a>

        <div className="header-actions">
          <span className="account-label">Área pessoal</span>
          <button
            className="logout-button"
            type="button"
            onClick={handleLogout}
          >
            Terminar sessão
          </button>
        </div>
      </header>

      <div className="dashboard-content">
        <section className="dashboard-welcome">
          <p className="eyebrow">O SEU ESPAÇO PESSOAL</p>
          <h1>Bem-vindo, {firstName}.</h1>
          {user?.email && (
            <p className="account-email">{user.email}</p>
          )}
        </section>

        <section className="vehicles-section" aria-label="Os meus veículos">
          <div className="empty-state">
            <div className="empty-state-icon" aria-hidden="true">
              <svg viewBox="0 0 48 48" fill="none">
                <path d="M8 27l3-10a5 5 0 014.8-3.5h16.4A5 5 0 0137 17l3 10v10h-5v-4H13v4H8V27z" />
                <path d="M11 26h26M15 20h18M15 27h.1M33 27h.1" />
              </svg>
            </div>
            <h3>A sua garagem começa aqui</h3>
            <p>
              Ainda não existem veículos associados à sua conta.
              Para adicionar um, precisa do número de série e do código de associação do seu dispositivo SentriX.
            </p>
            <button type="button" className="primary-button" onClick={() => setAdding(true)}>
              Adicionar veículo
            </button>
            <div className="empty-state-booking">
              <p>Ainda não tem o dispositivo? Marque a instalação: um técnico SentriX vai ter consigo à hora marcada e paga no dia.</p>
              <button type="button" className="secondary-button" onClick={() => setBooking(true)}>
                Marcar instalação
              </button>
            </div>
          </div>
        </section>

        <footer className="dashboard-footer">
          <span>SENTRIX</span>
          <span>Segurança que acompanha o seu caminho.</span>
        </footer>
      </div>

      <SentrixAssistant />

      {adding && <AddVehicleDialog onClose={() => setAdding(false)} onCreated={handleCreated} />}
      {booking && (
        <Dialog title="Marcar instalação" onClose={() => setBooking(false)}>
          <div className="cc-dialog-body"><BookingPanel /></div>
        </Dialog>
      )}
      {emergencyGate}
    </main>
  );
}

export default Dashboard;
