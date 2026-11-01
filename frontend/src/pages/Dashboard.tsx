import { useEffect, useState } from "react";
import { apiFetch } from "../services/api";
import "./Dashboard.css";

interface User {
  id: number;
  name: string;
  email: string;
}

interface Vehicle {
  id: number;
  brand: string;
  model: string;
  plate: string;
  color?: string | null;
  verificationStatus?: string | null;
}

interface DashboardProps {
  onVehicleSelect: (vehicleId: number) => void;
}

function getVerificationLabel(status?: string | null): string {
  switch (status?.toUpperCase()) {
    case "VERIFIED":
      return "Documentos verificados";
    case "REJECTED":
      return "Verificação recusada";
    case "UNDER_REVIEW":
      return "Em análise";
    case "DOCUMENT_SUBMITTED":
      return "Documento submetido";
    case "PENDING":
    case undefined:
    case null:
    case "":
      return "Pendente";
    default:
      return "Estado por confirmar";
  }
}

function getVerificationClass(status?: string | null): string {
  switch (status?.toUpperCase()) {
    case "VERIFIED":
      return "verification-badge verification-verified";
    case "REJECTED":
      return "verification-badge verification-rejected";
    case "UNDER_REVIEW":
    case "DOCUMENT_SUBMITTED":
      return "verification-badge verification-review";
    default:
      return "verification-badge verification-pending";
  }
}

function Dashboard({ onVehicleSelect }: DashboardProps) {
  const [user, setUser] = useState<User | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    async function loadDashboard() {
      try {
        const userData = await apiFetch("/api/auth/me");
        const vehicleData = await apiFetch("/api/vehicles");

        if (!active) return;

        setUser(userData.user);
        setVehicles(
          Array.isArray(vehicleData.vehicles)
            ? vehicleData.vehicles
            : [],
        );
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

  function handleLogout() {
    localStorage.removeItem("sentrix_token");
    window.location.reload();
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

  return (
    <main className="dashboard-page">
      <header className="dashboard-header">
        <a className="dashboard-brand" href="#" aria-label="SentriX — página inicial">
          <span className="brand-mark" aria-hidden="true">
            S
            <span className="brand-dot" />
          </span>
          <span className="brand-word">SENTRIX</span>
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
          <p className="welcome-description">
            Consulte os seus veículos e acompanhe a respetiva informação num só lugar.
          </p>
          {user?.email && (
            <p className="account-email">{user.email}</p>
          )}
        </section>

        <section className="vehicles-section" aria-labelledby="vehicles-heading">
          <div className="section-header">
            <div>
              <p className="eyebrow">GESTÃO DE VEÍCULOS</p>
              <h2 id="vehicles-heading">Os meus veículos</h2>
              <p className="section-description">
                A informação dos veículos associados à sua conta.
              </p>
            </div>

            <div className="vehicle-count" aria-label={`${vehicles.length} veículos`}>
              <span className="vehicle-count-number">{vehicles.length}</span>
              <span>{vehicles.length === 1 ? "veículo" : "veículos"}</span>
            </div>
          </div>

          {vehicles.length === 0 ? (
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
                Quando adicionar um veículo, poderá consultar aqui os respetivos detalhes.
              </p>
            </div>
          ) : (
            <div className="vehicles-grid">
              {vehicles.map((vehicle) => (
                <article className="vehicle-card" key={vehicle.id}>
                  <div className="vehicle-card-top">
                    <div className="vehicle-identity">
                      <span className="vehicle-brand">{vehicle.brand}</span>
                      <h3>{vehicle.model}</h3>
                    </div>
                    <span className="vehicle-number" aria-label={`Veículo ${vehicle.id}`}>
                      {String(vehicle.id).padStart(2, "0")}
                    </span>
                  </div>

                  <div className="vehicle-plate">
                    <span className="plate-country">PT</span>
                    <strong>{vehicle.plate || "Matrícula não definida"}</strong>
                  </div>

                  <div className="vehicle-details">
                    <div className="vehicle-detail-row">
                      <span>Cor</span>
                      <strong>{vehicle.color || "Não definida"}</strong>
                    </div>
                    <div className="vehicle-detail-row verification-row">
                      <span>Documentação</span>
                      <span className={getVerificationClass(vehicle.verificationStatus)}>
                        <span className="status-dot" aria-hidden="true" />
                        {getVerificationLabel(vehicle.verificationStatus)}
                      </span>
                    </div>
                  </div>

                  <button
                    className="vehicle-button"
                    type="button"
                    onClick={() => onVehicleSelect(vehicle.id)}
                    aria-label={`Consultar detalhes do ${vehicle.brand} ${vehicle.model}`}
                  >
                    Consultar veículo
                    <span aria-hidden="true">→</span>
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>

        <footer className="dashboard-footer">
          <span>SENTRIX</span>
          <span>A segurança do seu veículo, sempre consigo.</span>
        </footer>
      </div>
    </main>
  );
}

export default Dashboard;


