import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  adminApi, formatDate, timeAgo,
  type AuditEntry, type DeviceDetail as Detail, type DeviceDiagnostics, type DeviceEvent, type Page,
} from "../../services/admin";
import { ApiError } from "../../services/api";
import { getEventLabel, EVENT_SOURCE_LABELS } from "../../lib/eventLabels";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { TRUST_LABEL } from "./fleetLabels";
import Pager from "./Pager";
import DiagnosticChecks, { StatusPill } from "./DiagnosticChecks";
import { PinDialog } from "./AdminDialogs";
import { navigate } from "../../lib/navigation";
import Icon from "../common/Icon";
import Skeleton from "../common/Skeleton";


type Tab = "summary" | "events" | "health" | "comms" | "association" | "audit";
const TABS: { id: Tab; label: string }[] = [
  { id: "summary", label: "Resumo" },
  { id: "events", label: "Eventos" },
  { id: "health", label: "Diagnóstico" },
  { id: "comms", label: "Comunicação" },
  { id: "association", label: "Associação" },
  { id: "audit", label: "Auditoria" },
];

const STAGE_LABEL = { STOCK: "Em stock", SHIPPED: "Enviado", ASSOCIATED: "Associado" } as const;
const CLAIM_LABEL = { NONE: "Sem código", ACTIVE: "Código ativo", EXPIRED: "Código expirado", USED: "Código usado" } as const;
const MODE_LABEL: Record<string, string> = { PROTECTED: "Protegido", WORKSHOP: "Oficina", LONG_ABSENCE: "Ausência prolongada" };
const IMMOB_LABEL: Record<string, string> = { UNLOCKED: "Desbloqueado", LOCK_PENDING: "Bloqueio pendente", LOCKED: "Bloqueado", OFFLINE: "Sem estado" };
const VERIF_LABEL: Record<string, string> = { PENDING: "Por verificar", VERIFIED: "Verificado", REJECTED: "Rejeitado" };

const NO_DATA = "Sem dados";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="adm-dl-row">
      <dt>{label}</dt>
      <dd>{children}{hint && <span className="adm-sub">{hint}</span>}</dd>
    </div>
  );
}


export default function DeviceDetail({ id, onBack }: { id: number; onBack: () => void }) {
  // ?tab=diagnostico abre logo o diagnóstico (ex.: a partir da secção Diagnóstico).
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(window.location.search).get("tab") === "diagnostico" ? "health" : "summary"));
  const [diag, setDiag] = useState<DeviceDiagnostics | null>(null);
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [events, setEvents] = useState<Page<DeviceEvent> | null>(null);
  const [eventsPage, setEventsPage] = useState(1);
  const [audit, setAudit] = useState<Page<AuditEntry> | null>(null);
  const [auditPage, setAuditPage] = useState(1);

  const load = useCallback(async () => {
    try {
      setData(await adminApi.device(id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar o dispositivo.");
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);
  useVisiblePolling(load, 30_000);

  // Cada separador carrega os seus dados quando é aberto.
  useEffect(() => {
    if (tab !== "health") return;
    adminApi.deviceDiagnostics(id).then(setDiag).catch(() => setDiag(null));
  }, [tab, id, data?.device.lastContactAt]);
  useEffect(() => {
    if (tab !== "events") return;
    adminApi.deviceEvents(id, eventsPage).then(setEvents).catch(() => setEvents(null));
  }, [tab, id, eventsPage]);
  useEffect(() => {
    if (tab !== "audit") return;
    adminApi.deviceAudit(id, auditPage).then(setAudit).catch(() => setAudit(null));
  }, [tab, id, auditPage]);

  if (!data) {
    return (
      <div className="adm-tab">
        <button type="button" className="adm-linkish adm-back" onClick={onBack}>← Dispositivos</button>
        {error ? <div className="adm-empty">{error}</div> : <Skeleton variant="block" label="A carregar…" />}
      </div>
    );
  }

  const { device: d, vehicle: v, health: hr, security: sec } = data;
  const h = hr?.health ?? null;
  const nextExpected = hr?.reportIntervalSec && d.lastContactAt
    ? new Date(new Date(d.lastContactAt).getTime() + hr.reportIntervalSec * 1000).toISOString()
    : null;

  return (
    <div className="adm-tab adm-device">
      <button type="button" className="adm-linkish adm-back" onClick={onBack}>← Dispositivos</button>

      <header className="adm-panel adm-device-head">
        <div>
          <span className="adm-kicker">Dispositivo</span>
          <h2 className="adm-serial adm-serial-lg">{d.serial}</h2>
          <span className="adm-sub">
            {STAGE_LABEL[d.stage]}{v ? ` · ${v.plate} · ${v.brand} ${v.model}` : ""} · atualizado {formatDate(data.serverTime)}
          </span>
        </div>
        <div className="adm-result-actions">
          <span className={`adm-pill ${d.online ? "adm-pill-ok" : d.lastContactAt ? "adm-pill-warn" : "adm-pill-idle"}`}>
            <span className="adm-dot" />{d.online ? "Ligado" : d.lastContactAt ? `Sem contacto ${timeAgo(d.lastContactAt)}` : "Nunca ligou"}
          </span>
          {v && <span className={`adm-chip adm-trust-${v.trustState.toLowerCase()}`}>{TRUST_LABEL[v.trustState]}</span>}
          {v && data.location && (
            <button type="button" className="adm-action adm-action-map" onClick={() => navigate(`/admin/visao-geral?veiculo=${v.id}`)}>
              <Icon name="locate" size={14} /> Ver no mapa
            </button>
          )}
          <button type="button" className="adm-action" onClick={() => void load()}>Atualizar</button>
          {!v && <button type="button" className="adm-action adm-action-danger" onClick={() => setDeleting(true)}>Eliminar</button>}
        </div>
      </header>
      {deleting && (
        <PinDialog
          title="Eliminar dispositivo"
          lead={<p><code>{d.serial}</code> é apagado da plataforma. Só é possível se nunca tiver comunicado de forma cifrada (esse histórico é prova e fica guardado). Fica registado na auditoria.</p>}
          confirmLabel="Eliminar"
          danger
          onClose={() => setDeleting(false)}
          onConfirm={async (pin) => {
            await adminApi.deleteDevice(d.id, pin);
            setDeleting(false);
            onBack();
          }}
        />
      )}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      <nav className="adm-subtabs" role="tablist" aria-label="Detalhe do dispositivo">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
            className={`adm-subtab${tab === t.id ? " adm-subtab-active" : ""}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>

      <section className="adm-panel" role="tabpanel">
        {tab === "summary" && (
          <dl className="adm-dl">
            <Field label="Estado">{d.online ? "Ligado" : d.lastContactAt ? "Sem contacto recente" : "Nunca contactou o servidor"}</Field>
            <Field label="Último contacto" hint={d.lastContactAt ? formatDate(d.lastContactAt) : undefined}>{timeAgo(d.lastContactAt)}</Field>
            <Field label="Última posição" hint={data.location ? formatDate(data.location.measuredAt) : undefined}>
              {data.location && v ? (
                <button type="button" className="adm-linkish" onClick={() => navigate(`/admin/visao-geral?veiculo=${v.id}`)}>
                  {data.location.latitude.toFixed(5)}, {data.location.longitude.toFixed(5)} · ver no mapa
                </button>
              ) : NO_DATA}
            </Field>
            <Field label="Veículo">{v ? `${v.plate} · ${v.brand} ${v.model}` : "Sem veículo"}</Field>
            <Field label="Dono">{v ? v.owner.name : "—"}</Field>
            <Field label="Estado de segurança">{v ? TRUST_LABEL[v.trustState] : "—"}</Field>
            <Field label="Firmware">{h?.firmwareVersion ?? NO_DATA}</Field>
            <Field label="Últimas 24 h">{plural(data.activity.positions24h, "posição", "posições")} · {plural(data.activity.events24h, "evento", "eventos")}</Field>
          </dl>
        )}

        {tab === "events" && (
          <>
            {!events && <Skeleton count={3} />}
            {events && events.total === 0 && <p className="adm-muted">{v ? "Este veículo ainda não tem eventos." : "Sem veículo associado: ainda não há eventos."}</p>}
            {events && events.items.length > 0 && (
              <ol className="adm-feed-list adm-timeline">
                {events.items.map((e) => (
                  <li key={e.id} className={e.newTrustState === "CRITICO" || e.newTrustState === "ROUBO_PROVAVEL" ? "adm-feed-alert" : e.newTrustState === "SUSPEITO" ? "adm-feed-warn" : undefined}>
                    <span className="adm-feed-mark" aria-hidden="true" />
                    <div>
                      <strong>{getEventLabel(e.type)}</strong>
                      {e.newTrustState && <span className="adm-sub">{e.previousTrustState ? `${TRUST_LABEL[e.previousTrustState]} → ` : ""}{TRUST_LABEL[e.newTrustState]}</span>}
                      <span className="adm-sub">
                        {formatDate(e.occurredAt)} · {EVENT_SOURCE_LABELS[e.source] ?? e.source}
                        {typeof e.speed === "number" ? ` · ${Math.round(e.speed)} km/h` : ""}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            {events && events.total > 0 && <Pager page={events.page} pageSize={events.pageSize} total={events.total} onPage={setEventsPage} noun="eventos" />}
          </>
        )}

        {tab === "health" && (
          diag ? (
            <>
              <div className="adm-diag-summary">
                <StatusPill status={diag.overall} />
                <span className="adm-sub">
                  {diag.healthReceivedAt ? `Último relatório de saúde ${timeAgo(diag.healthReceivedAt)} (${formatDate(diag.healthReceivedAt)}). Só o mais recente fica guardado.` : "Este dispositivo ainda não enviou relatório de saúde."}
                </span>
              </div>
              <DiagnosticChecks checks={diag.checks} />
            </>
          ) : <Skeleton count={3} />
        )}

        {tab === "comms" && (
          <dl className="adm-dl">
            <Field label="Último contacto" hint={d.lastContactAt ? formatDate(d.lastContactAt) : undefined}>{timeAgo(d.lastContactAt)}</Field>
            <Field label="Última posição GNSS" hint={d.lastGnssAt ? formatDate(d.lastGnssAt) : undefined}>{timeAgo(d.lastGnssAt)}</Field>
            <Field label="Última sincronização" hint={d.lastSyncAt ? formatDate(d.lastSyncAt) : undefined}>{timeAgo(d.lastSyncAt)}</Field>
            <Field label="Conta como ligado">até {data.onlineWindowMinutes} min depois do último contacto</Field>
            <Field label="Próximo relatório esperado" hint={nextExpected ? formatDate(nextExpected) : undefined}>
              {nextExpected ? (new Date(nextExpected).getTime() < new Date(data.serverTime).getTime() ? "Atrasado" : "No prazo") : NO_DATA}
            </Field>
            <Field label="Credencial do dispositivo">{d.provisioned ? "Emitida" : "Ainda não emitida"}</Field>
            <Field label="Sessão cifrada">
              {sec.session ? `Versão ${sec.session.sessionVersion}` : "Sem sessão"}
            </Field>
            <Field label="Suspeita de clonagem">{sec.session ? (sec.session.cloneSuspected ? "Sim — verificar" : "Não") : "—"}</Field>
            <Field label="Chaves">{sec.keys.total} ({sec.keys.revoked} revogadas)</Field>
            <Field label="Envelopes recebidos">{sec.envelopes ?? NO_DATA}</Field>
          </dl>
        )}

        {tab === "association" && (
          <dl className="adm-dl">
            <Field label="Fase">{STAGE_LABEL[d.stage]}</Field>
            {d.shipping.shippedAt && <Field label="Enviado" hint={d.shipping.reference ?? undefined}>{formatDate(d.shipping.shippedAt)}</Field>}
            <Field label="Código de associação" hint={d.claim.state === "ACTIVE" && d.claim.expiresAt ? `válido até ${formatDate(d.claim.expiresAt)}` : d.claim.usedAt ? `usado em ${formatDate(d.claim.usedAt)}` : undefined}>
              {CLAIM_LABEL[d.claim.state]}
            </Field>
            <Field label="Criado">{formatDate(d.createdAt)}</Field>
            {v ? (
              <>
                <Field label="Veículo">{v.plate} · {v.brand} {v.model}{v.year ? ` (${v.year})` : ""}{v.color ? ` · ${v.color}` : ""}</Field>
                <Field label="Documento do veículo">{VERIF_LABEL[v.verificationStatus] ?? v.verificationStatus}</Field>
                <Field label="Dono" hint={v.owner.email}>{v.owner.name}</Field>
                <Field label="Modo de vigilância">{v.mode ? MODE_LABEL[v.mode] ?? v.mode : NO_DATA}</Field>
                <Field label="Imobilizador">{IMMOB_LABEL[v.immobilizerState] ?? v.immobilizerState}</Field>
              </>
            ) : (
              <Field label="Veículo">Ainda não associado</Field>
            )}
          </dl>
        )}

        {tab === "audit" && (
          <>
            {!audit && <Skeleton count={3} />}
            {audit && audit.items.length === 0 && <p className="adm-muted">Sem registos.</p>}
            {audit && audit.items.length > 0 && (
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead><tr><th>Quando</th><th>Ação</th><th>Resultado</th><th>Quem</th></tr></thead>
                  <tbody>
                    {audit.items.map((a) => (
                      <tr key={a.id}>
                        <td data-label="Quando">{formatDate(a.createdAt)}</td>
                        <td data-label="Ação" className="adm-mono">{a.action}</td>
                        <td data-label="Resultado"><span className={`adm-outcome${a.outcome === "OK" ? "" : " adm-outcome-bad"}`}>{a.outcome}</span></td>
                        <td data-label="Quem">{a.userEmail ?? (a.userId ? `#${a.userId}` : "Sistema")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {audit && audit.total > 0 && <Pager page={audit.page} pageSize={audit.pageSize} total={audit.total} onPage={setAuditPage} noun="registos" />}
          </>
        )}
      </section>
    </div>
  );
}
