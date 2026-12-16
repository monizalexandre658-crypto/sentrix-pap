
import { useEffect, useState } from "react";
import { apiFetch } from "../services/api";
import VehicleLocationMap from "../components/VehicleLocationMap";
import { getCommStatus, getGnssStatus, type StatusBadge } from "../lib/deviceStatus";
import { EVENT_SOURCE_LABELS, getEventLabel } from "../lib/eventLabels";
import type { ImmobilizerState, TrustState, Vehicle, VehicleEvent } from "../types/vehicle";
import "./VehicleDetails.css";

interface VehicleDetailsProps {
  vehicleId: number;
  onBack: () => void;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("pt-PT", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(iso));
}

function getTrustInfo(state?: TrustState | null): StatusBadge {
  switch (state) {
    case "NORMAL":
      return { label: "Normal", className: "security-ok" };
    case "SUSPEITO":
      return { label: "Suspeito", className: "security-warn" };
    case "CRITICO":
      return { label: "Crítico", className: "security-alert" };
    case "ROUBO_PROVAVEL":
      return { label: "Roubo provável", className: "security-critical" };
    default:
      return { label: "Desconhecido", className: "security-unknown" };
  }
}

function getImmobilizerInfo(state?: ImmobilizerState | null): StatusBadge {
  switch (state) {
    case "UNLOCKED":
      return { label: "Desbloqueado", className: "security-ok" };
    case "LOCK_PENDING":
      return { label: "Bloqueio pendente", className: "security-warn" };
    case "LOCKED":
      return { label: "Bloqueado", className: "security-ok" };
    case "UNLOCK_PENDING":
      return { label: "Desbloqueio pendente", className: "security-warn" };
    case "OFFLINE":
      return { label: "Offline", className: "security-unknown", note: "Estado físico não confirmado" };
    case "FAULT":
      return { label: "Falha", className: "security-alert", note: "Requer verificação" };
    default:
      return { label: "Desconhecido", className: "security-unknown" };
  }
}

function getVerificationInfo(status?: string | null) {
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
  const [events, setEvents] = useState<VehicleEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState("");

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
    let active = true;

    async function loadEvents() {
      setEventsLoading(true);
      setEventsError("");
      try {
        const data = await apiFetch(`/api/vehicles/${vehicleId}/events`);
        if (active) setEvents(data.events ?? []);
      } catch (err) {
        if (active) {
          setEventsError(
            err instanceof Error ? err.message : "Não foi possível carregar o histórico."
          );
        }
      } finally {
        if (active) setEventsLoading(false);
      }
    }

    void loadEvents();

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
  const trustInfo = getTrustInfo(vehicle.trustState);
  const commStatus = getCommStatus(vehicle.device?.lastContactAt);
  const gnssStatus = getGnssStatus(vehicle.device?.lastGnssAt, vehicle.device?.lastContactAt);
  const immobInfo = getImmobilizerInfo(vehicle.immobilizerState);
  const isSimulation = vehicle.device?.serial?.startsWith("SIM-") ?? false;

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

            <div className="vehicle-panel-section security-section">
              <h3>
                Estado de segurança
                {isSimulation && (
                  <span className="security-sim-note">SIMULAÇÃO</span>
                )}
              </h3>

              <div className="security-trust-row">
                <span className="security-trust-label">Confiança</span>
                <span className={`security-trust-badge ${trustInfo.className}`}>
                  {trustInfo.label}
                </span>
              </div>

              <div className="security-indicators">
                <div className={`security-indicator ${commStatus.className}`}>
                  <span className="security-indicator-dot" aria-hidden="true" />
                  <div className="security-indicator-body">
                    <span className="security-indicator-name">Comunicação</span>
                    <span className="security-indicator-value">{commStatus.label}</span>
                    {commStatus.note && (
                      <span className="security-indicator-note">{commStatus.note}</span>
                    )}
                  </div>
                </div>

                <div className={`security-indicator ${gnssStatus.className}`}>
                  <span className="security-indicator-dot" aria-hidden="true" />
                  <div className="security-indicator-body">
                    <span className="security-indicator-name">GNSS</span>
                    <span className="security-indicator-value">{gnssStatus.label}</span>
                    {gnssStatus.note && (
                      <span className="security-indicator-note">{gnssStatus.note}</span>
                    )}
                  </div>
                </div>

                <div className={`security-indicator ${immobInfo.className}`}>
                  <span className="security-indicator-dot" aria-hidden="true" />
                  <div className="security-indicator-body">
                    <span className="security-indicator-name">Imobilizador</span>
                    <span className="security-indicator-value">{immobInfo.label}</span>
                    {immobInfo.note && (
                      <span className="security-indicator-note">{immobInfo.note}</span>
                    )}
                  </div>
                </div>
              </div>

              {isSimulation && (
                <p className="security-sim-disclaimer">
                  O imobilizador está em modo simulação. Os estados apresentados não correspondem a hardware físico.
                </p>
              )}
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

            <div className="vehicle-panel-section">
              <h3>Dispositivo</h3>

              {vehicle.device ? (
                <>
                  <div className="vehicle-panel-row">
                    <span>Número de série</span>
                    <strong className="vehicle-device-serial">
                      {vehicle.device.serial}
                      {vehicle.device.serial.startsWith("SIM-") && (
                        <span className="vehicle-device-sim-badge">SIMULAÇÃO</span>
                      )}
                    </strong>
                  </div>
                  <div className="vehicle-panel-row">
                    <span>Último contacto</span>
                    <strong>{formatDate(vehicle.device.lastContactAt)}</strong>
                  </div>
                  <div className="vehicle-panel-row">
                    <span>Último GNSS</span>
                    <strong>{formatDate(vehicle.device.lastGnssAt)}</strong>
                  </div>
                </>
              ) : (
                <div className="vehicle-panel-row">
                  <span>Estado</span>
                  <strong className="vehicle-device-none">Sem dispositivo associado</strong>
                </div>
              )}
            </div>

            <div className="vehicle-panel-section">
              <h3>Histórico de eventos</h3>

              {eventsLoading && (
                <p className="events-loading">A carregar eventos...</p>
              )}

              {!eventsLoading && eventsError && (
                <p className="events-error">{eventsError}</p>
              )}

              {!eventsLoading && !eventsError && events.length === 0 && (
                <p className="events-empty">Sem eventos registados.</p>
              )}

              {!eventsLoading && !eventsError && events.length > 0 && (
                <ul className="events-list" aria-label="Histórico de eventos do veículo">
                  {events.map((ev) => {
                    const isSimEvent =
                      ev.source === "DEVICE" &&
                      vehicle?.device?.serial?.startsWith("SIM-");
                    return (
                      <li key={ev.id} className="event-item">
                        <div className="event-header">
                          <span className="event-time">{formatDate(ev.occurredAt)}</span>
                          <span className="event-source">{EVENT_SOURCE_LABELS[ev.source] ?? ev.source}</span>
                          {isSimEvent && (
                            <span className="event-sim-badge">SIM</span>
                          )}
                        </div>
                        <span className="event-type">{getEventLabel(ev.type)}</span>
                        {ev.previousTrustState != null && ev.newTrustState != null && (
                          <span className="event-detail">
                            {getTrustInfo(ev.previousTrustState as TrustState).label}
                            {" → "}
                            {getTrustInfo(ev.newTrustState as TrustState).label}
                          </span>
                        )}
                        {ev.latitude != null && ev.longitude != null && (
                          <span className="event-detail">
                            {ev.latitude.toFixed(5)}, {ev.longitude.toFixed(5)}
                            {ev.speed != null && ` · ${ev.speed} km/h`}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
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
