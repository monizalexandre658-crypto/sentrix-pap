
import { useEffect, useState } from "react";
import { apiFetch } from "../services/api";
import VehicleLocationMap from "../components/VehicleLocationMap";
import "./VehicleDetails.css";

interface Vehicle {
  id: number;
  brand: string;
  model: string;
  plate: string;
  country?: string | null;
  color?: string | null;
  verificationStatus?: string;
  verificationDate?: string | null;
  verificationNotes?: string | null;
}

interface VehicleDetailsProps {
  vehicleId: number;
  onBack: () => void;
}

function getVerificationInfo(status?: string) {
  switch (status) {
    case "VERIFIED":
      return { label: "Documento verificado", className: "verified" };
    case "REJECTED":
      return { label: "Documento rejeitado", className: "rejected" };
    case "UNDER_REVIEW":
      return { label: "Em análise", className: "review" };
    case "DOCUMENT_SUBMITTED":
      return { label: "Documento recebido", className: "review" };
    default:
      return { label: "Verificação pendente", className: "pending" };
  }
}

function VehicleDetails({ vehicleId, onBack }: VehicleDetailsProps) {
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let active = true;

    async function loadVehicle() {
      setLoading(true);
      setError("");

      try {
        const data = await apiFetch(`/api/vehicles/${vehicleId}`);

        if (active) {
          setVehicle(data.vehicle);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Não foi possível carregar o veículo.",
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadVehicle();

    return () => {
      active = false;
    };
  }, [vehicleId]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMenuOpen(false);
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  if (loading) {
    return (
      <main className="vehicle-details-page">
        <div className="vehicle-details-status">A carregar o veículo...</div>
      </main>
    );
  }

  if (error || !vehicle) {
    return (
      <main className="vehicle-details-page">
        <div className="vehicle-details-error">
          <h1>Não foi possível carregar o veículo</h1>
          <p>{error || "O veículo não foi encontrado."}</p>
          <button type="button" className="back-button" onClick={onBack}>
            Voltar aos meus veículos
          </button>
        </div>
      </main>
    );
  }

  const verification = getVerificationInfo(vehicle.verificationStatus);

  return (
    <main className="vehicle-details-page">
      <header className="vehicle-details-header">
        <button
          type="button"
          className="vehicle-brand"
          onClick={onBack}
          aria-label="Voltar à área pessoal SentriX"
        >
          <span className="vehicle-brand-name">
            SENTRI<span className="vehicle-brand-x">X</span>
            <span className="vehicle-brand-dot" />
          </span>
          <span className="vehicle-brand-slogan">
            O seu Caminho com Segurança.
          </span>
        </button>

        <button
          type="button"
          className="vehicle-menu-button"
          aria-label={menuOpen ? "Fechar informações" : "Abrir informações do veículo"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? (
            <span className="vehicle-menu-close">×</span>
          ) : (
            <span className="vehicle-menu-lines" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          )}
        </button>
      </header>

      <section className="vehicle-map-topbar">
        <button
          type="button"
          className="vehicle-back-link"
          onClick={onBack}
        >
          <span aria-hidden="true">←</span>
          <span>Os meus veículos</span>
        </button>

        <div className="vehicle-primary-info">
          <div className="vehicle-title-group">
            <span className="vehicle-make">{vehicle.brand}</span>
            <h1>{vehicle.model}</h1>
          </div>

          <div className="vehicle-plate" aria-label={`Matrícula ${vehicle.plate}`}>
            {vehicle.plate}
          </div>

          <span className={`vehicle-verification ${verification.className}`}>
            <span className="verification-indicator" />
            {verification.label}
          </span>
        </div>
      </section>

      <section className="vehicle-map-stage" aria-label="Mapa e localização do veículo">
        <VehicleLocationMap vehicleId={vehicle.id} />
      </section>

      {menuOpen && (
        <>
          <button
            type="button"
            className="vehicle-panel-backdrop"
            aria-label="Fechar painel de informações"
            onClick={() => setMenuOpen(false)}
          />

          <aside
            className="vehicle-info-panel"
            aria-label="Informações do veículo"
          >
            <div className="vehicle-panel-heading">
              <div>
                <span className="vehicle-panel-eyebrow">SENTRIX</span>
                <h2>O seu veículo</h2>
              </div>
              <button
                type="button"
                className="vehicle-panel-close"
                onClick={() => setMenuOpen(false)}
                aria-label="Fechar painel"
              >
                ×
              </button>
            </div>

            <div className="vehicle-panel-identity">
              <span className="vehicle-panel-brand">{vehicle.brand}</span>
              <h3>{vehicle.model}</h3>
              <div className="vehicle-plate vehicle-panel-plate">
                {vehicle.plate}
              </div>
              <span className={`vehicle-verification ${verification.className}`}>
                <span className="verification-indicator" />
                {verification.label}
              </span>
            </div>

            <div className="vehicle-panel-section">
              <h3>Dados do veículo</h3>

              <div className="vehicle-panel-row">
                <span>Marca</span>
                <strong>{vehicle.brand}</strong>
              </div>
              <div className="vehicle-panel-row">
                <span>Modelo</span>
                <strong>{vehicle.model}</strong>
              </div>
              <div className="vehicle-panel-row">
                <span>Matrícula</span>
                <strong>{vehicle.plate}</strong>
              </div>
              <div className="vehicle-panel-row">
                <span>Cor</span>
                <strong>{vehicle.color || "Não definida"}</strong>
              </div>
              <div className="vehicle-panel-row">
                <span>País</span>
                <strong>{vehicle.country || "Não definido"}</strong>
              </div>
            </div>

            <div className="vehicle-panel-section">
              <h3>Documentação</h3>

              <div className="vehicle-panel-row">
                <span>Estado</span>
                <strong className={`verification-text ${verification.className}`}>
                  {verification.label}
                </strong>
              </div>

              {vehicle.verificationDate && (
                <div className="vehicle-panel-row">
                  <span>Data de verificação</span>
                  <strong>
                    {new Intl.DateTimeFormat("pt-PT", {
                      dateStyle: "medium",
                    }).format(new Date(vehicle.verificationDate))}
                  </strong>
                </div>
              )}

              {vehicle.verificationNotes && (
                <div className="vehicle-verification-notes">
                  {vehicle.verificationNotes}
                </div>
              )}
            </div>

            <p className="vehicle-panel-footnote">
              Para consultar a posição, fecha este painel e observa o mapa.
            </p>

            <button
              type="button"
              className="vehicle-panel-back"
              onClick={onBack}
            >
              Voltar aos meus veículos
            </button>
          </aside>
        </>
      )}
    </main>
  );
}

export default VehicleDetails;
