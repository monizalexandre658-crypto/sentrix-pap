import { useCallback, useEffect, useState, type ReactNode } from "react";
import { adminApi, formatDate, timeAgo, type Fleet, type VehicleSheet } from "../../services/admin";
import { ApiError } from "../../services/api";
import { navigate } from "../../lib/navigation";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { resolveVehicleColor } from "../../lib/vehicleColor";
import Icon from "../common/Icon";
import FleetList from "./FleetList";
import { CATEGORY, TRUST_LABEL, vehicleCategory } from "./fleetLabels";
import Skeleton from "../common/Skeleton";

// Secção Frota: a lista de todos os veículos; tocar num abre a ficha (carro + contactos do dono).
export default function FleetTab({ detailId = null }: { detailId?: number | null }) {
  if (detailId) return <VehicleSheetView id={detailId} />;
  return <FleetListView />;
}

const toMap = (vehicleId: number) => navigate(`/admin/visao-geral?veiculo=${vehicleId}`);

function FleetListView() {
  const [fleet, setFleet] = useState<Fleet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setFleet(await adminApi.fleet());
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar a frota.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useVisiblePolling(load, 30_000);

  return (
    <div className="adm-tab adm-fleet-section">
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      <FleetList vehicles={fleet?.items ?? null} serverTime={fleet?.serverTime ?? null}
        onFocus={toMap} onSelect={(id) => navigate(`/admin/frota/${id}`)} />
    </div>
  );
}

const MODE_LABEL: Record<string, string> = { PROTECTED: "Protegido", WORKSHOP: "Oficina", LONG_ABSENCE: "Ausência prolongada" };
const IMMOB_LABEL: Record<string, string> = { UNLOCKED: "Desbloqueado", LOCK_PENDING: "Bloqueio pendente", LOCKED: "Bloqueado", OFFLINE: "Sem estado" };
const VERIF_LABEL: Record<string, string> = { PENDING: "Por verificar", VERIFIED: "Verificado", REJECTED: "Rejeitado" };

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="adm-dl-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

// Contacto clicável (email ou telefone) com botão de copiar.
function Contact({ kind, value }: { kind: "mail" | "tel"; value: string | null }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span className="adm-muted">Não indicado</span>;
  return (
    <span className="adm-contact">
      <a href={`${kind === "mail" ? "mailto" : "tel"}:${value}`}>{value}</a>
      <button type="button" className="adm-copy" onClick={async () => {
        try { await navigator.clipboard.writeText(value); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* sem acesso */ }
      }}>{copied ? "Copiado" : "Copiar"}</button>
    </span>
  );
}

function VehicleSheetView({ id }: { id: number }) {
  const [data, setData] = useState<VehicleSheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await adminApi.vehicleSheet(id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar o veículo.");
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useVisiblePolling(load, 30_000);

  const back = <button type="button" className="adm-linkish adm-back" onClick={() => navigate("/admin/frota")}>← Frota</button>;
  if (!data) return <div className="adm-tab">{back}{error ? <div className="adm-empty">{error}</div> : <Skeleton variant="block" label="A carregar…" />}</div>;

  const { vehicle: v, owner: o, device: d, location: loc } = data;
  const cat = vehicleCategory({ trustState: v.trustState, positionState: loc ? (loc.freshness === "RECENT" && d?.online ? "REALTIME" : "LAST_KNOWN") : "UNAVAILABLE" });
  const swatch = resolveVehicleColor(v.color);

  return (
    <div className="adm-tab adm-device">
      {back}
      <header className={`adm-panel adm-device-head adm-sheet-head adm-sheet-${cat}`}>
        <div>
          <span className="adm-kicker">Veículo</span>
          <h2 className="adm-inc-title"><span className="adm-serial">{v.plate}</span> · {v.brand} {v.model}</h2>
          <span className="adm-sub">
            {v.color && <><span className="adm-swatch" style={{ background: swatch ?? "transparent" }} aria-hidden="true" />{v.color} · </>}
            {v.year ?? "Ano não indicado"}{v.nickname ? ` · "${v.nickname}"` : ""}
          </span>
        </div>
        <div className="adm-result-actions">
          <span className={`adm-chip adm-trust-${v.trustState.toLowerCase()}`}>{TRUST_LABEL[v.trustState]}</span>
          <span className="adm-pill adm-pill-idle"><span className={`adm-filter-dot adm-cat-${cat}`} aria-hidden="true" />{loc ? CATEGORY[cat].label : "Sem posição"}</span>
          {loc && (
            <button type="button" className="adm-action adm-action-map" onClick={() => toMap(v.id)}>
              <Icon name="locate" size={14} /> Ver no mapa
            </button>
          )}
          {d && <button type="button" className="adm-action" onClick={() => navigate(`/admin/dispositivos/${d.id}`)}>Dispositivo</button>}
          {data.incident && <button type="button" className="adm-action adm-action-danger" onClick={() => navigate(`/admin/ocorrencias/${data.incident!.id}`)}>Ocorrência ativa</button>}
        </div>
      </header>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      <div className="adm-sheet-grid">
        <section className="adm-panel">
          <span className="adm-kicker">Características</span>
          <dl className="adm-dl">
            <Field label="Matrícula"><span className="adm-serial">{v.plate}</span>{v.country ? ` · ${v.country}` : ""}</Field>
            <Field label="Marca">{v.brand}</Field>
            <Field label="Modelo">{v.model}</Field>
            <Field label="Cor">{v.color ? <><span className="adm-swatch" style={{ background: swatch ?? "transparent" }} aria-hidden="true" />{v.color}</> : <span className="adm-muted">Não indicada</span>}</Field>
            <Field label="Ano">{v.year ?? <span className="adm-muted">Não indicado</span>}</Field>
            <Field label="Documento">{VERIF_LABEL[v.verificationStatus] ?? v.verificationStatus}{v.verificationDate ? ` em ${formatDate(v.verificationDate)}` : ""}</Field>
            <Field label="Registado">{formatDate(v.createdAt)}</Field>
            <Field label="Modo de vigilância">{v.mode ? MODE_LABEL[v.mode] ?? v.mode : <span className="adm-muted">Sem dados</span>}</Field>
            <Field label="Imobilizador">{IMMOB_LABEL[v.immobilizerState] ?? v.immobilizerState}</Field>
          </dl>
        </section>

        <section className="adm-panel">
          <span className="adm-kicker">Dono e contactos</span>
          <dl className="adm-dl">
            <Field label="Nome">{o.name}{o.suspendedAt && <span className="adm-pill adm-pill-alert adm-inline-pill">Conta suspensa</span>}</Field>
            <Field label="Email"><Contact kind="mail" value={o.email} />{!o.emailVerified && <span className="adm-sub">Email por verificar</span>}</Field>
            <Field label="Telemóvel"><Contact kind="tel" value={o.phone} /></Field>
            <Field label="Contacto de emergência"><Contact kind="tel" value={o.phoneEmergency} /></Field>
            <Field label="Email de emergência"><Contact kind="mail" value={o.emergencyEmail} /></Field>
            <Field label="Conta">{o.authProvider === "google" ? "Google" : "Email"} · desde {formatDate(o.createdAt)}</Field>
            <Field label="Na SentriX">{o.vehicles} {o.vehicles === 1 ? "veículo" : "veículos"} · {o.guardians} {o.guardians === 1 ? "contacto de confiança" : "contactos de confiança"}</Field>
          </dl>
          <p className="adm-note">Dados pessoais: abrir esta ficha fica registado na auditoria.</p>
        </section>

        <section className="adm-panel">
          <span className="adm-kicker">Dispositivo e posição</span>
          <dl className="adm-dl">
            <Field label="Dispositivo">{d ? <span className="adm-serial">{d.serial}</span> : <span className="adm-muted">Sem dispositivo</span>}</Field>
            <Field label="Comunicação">{d ? (d.online ? "Ligado" : `Último contacto ${timeAgo(d.lastContactAt)}`) : "—"}</Field>
            <Field label="Última posição">{loc ? `${formatDate(loc.measuredAt)} (${timeAgo(loc.measuredAt)})` : <span className="adm-muted">Ainda não enviou posição</span>}</Field>
          </dl>
        </section>
      </div>
    </div>
  );
}
