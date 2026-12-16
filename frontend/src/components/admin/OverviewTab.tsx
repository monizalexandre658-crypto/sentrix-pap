import { useCallback, useEffect, useState } from "react";
import { adminApi, formatDate, timeAgo, type AdminOverview, type AttentionItem, type ActivityItem, type Fleet, type Tone } from "../../services/admin";
import { ApiError } from "../../services/api";
import CountUp from "./CountUp";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { POSITION_LABEL, TRUST_LABEL } from "./fleetLabels";
import { navigate } from "../../lib/navigation";
import Icon, { type IconName } from "../common/Icon";
import FleetMapPanel from "./FleetMapPanel";
import Skeleton from "../common/Skeleton";

const ATTENTION_ICON: Record<string, IconName> = {
  VEHICLE_AT_RISK: "alert", CLONE_SUSPECTED: "key", DEVICE_SILENT: "chip", EMAIL_FAILED: "info",
  VEHICLE_PENDING: "car", ACCOUNTS_SUSPENDED: "userx",
};
const ACTIVITY_ICON: Record<string, IconName> = {
  ACCOUNT_CREATED: "users", STAFF_CREATED: "shield", VEHICLE_ADDED: "car", VEHICLE_VERIFIED: "check",
  ADMIN_USER_SUSPENDED: "userx", ADMIN_USER_REACTIVATED: "check", ADMIN_USER_EMAIL_VERIFIED: "check",
  ADMIN_USER_ROLE_CHANGED: "shield", DEVICE_CLAIM: "chip", ADMIN_DEVICE_CREATED: "chip", ADMIN_DEVICE_SHIPPED: "chip",
  VEHICLE_DELETED: "car", THEFT_DECLARED: "alert", THEFT_CLEARED: "check", DURESS_TRIGGERED: "alert", ADMIN_LOGIN: "key",
};

const REFRESH_MS = 30_000;

const EMAIL_LABEL: Record<string, string> = {
  QUEUED: "Em fila", SENDING: "A enviar", ACCEPTED_BY_PROVIDER: "Aceites pela Brevo", DELIVERY_CONFIRMED: "Entregues",
  DELIVERY_FAILED: "Falharam", DELIVERY_UNKNOWN: "Sem confirmação", BOUNCED: "Devolvidos", COMPLAINT: "Queixas",
};
const EMAIL_BAD = new Set(["DELIVERY_FAILED", "BOUNCED", "COMPLAINT"]);
function uptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${m} min` : `${m} min`;
}

// Filtro do painel: cada indicador mostra os seus veículos no mapa e na lista da frota.
type View = "all" | "monitored" | "live" | "risk" | "online" | "nopos" | "alerts";
const VIEW_LABEL: Record<View, string> = {
  all: "Todos", monitored: "Veículos monitorizados", live: "Em tempo real", risk: "Em risco",
  online: "Dispositivos ligados", nopos: "Sem posição", alerts: "Alertas · 24 h",
};

// Meio anel: a fração de 0 a 1 (por exemplo dispositivos ligados / total). Só desenho: o número está ao lado.
function Gauge({ ratio }: { ratio: number }) {
  const r = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  // pathLength 100: o arco enche de 0 até r ao aparecer (animação em CSS, a partir de --adm-gauge-from).
  return (
    <svg className="adm-gauge" viewBox="0 0 100 56" aria-hidden="true">
      <path d="M10 50 A40 40 0 0 1 90 50" className="adm-gauge-track" pathLength={100} />
      <path d="M10 50 A40 40 0 0 1 90 50" className="adm-gauge-fill" pathLength={100}
        strokeDasharray="100 100" style={{ strokeDashoffset: 100 - r * 100 }} />
    </svg>
  );
}

function Kpi({ icon, label, value, hint, tone, emphasis, active, onClick, gauge, hero }: {
  icon: IconName; label: string; value: number | string; hint?: string; tone?: "ok" | "warn" | "alert" | "info" | "idle"; emphasis?: boolean;
  active?: boolean; onClick?: () => void; gauge?: number; hero?: boolean;
}) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} title={active ? "Mostrar todos" : `Mostrar: ${label}`}
      className={`adm-stat adm-kpi${tone ? ` adm-stat-${tone}` : ""}${emphasis ? " adm-kpi-emphasis" : ""}${active ? " adm-kpi-active" : ""}${hero ? " adm-kpi-hero" : ""}${gauge !== undefined ? " adm-kpi-gauge" : ""}`}>
      <span className="adm-kpi-icon" aria-hidden="true"><Icon name={icon} size={17} /></span>
      {gauge !== undefined && <Gauge ratio={gauge} />}
      <span className="adm-stat-label">{label}</span>
      <strong className="adm-stat-value"><CountUp value={value} /></strong>
      {hint && <span className="adm-stat-hint">{hint}</span>}
    </button>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: number | string; hint?: string; tone?: "ok" | "warn" | "alert" }) {
  return (
    <div className={`adm-stat${tone ? ` adm-stat-${tone}` : ""}`}>
      <span className="adm-stat-label">{label}</span>
      <strong className="adm-stat-value"><CountUp value={value} /></strong>
      {hint && <span className="adm-stat-hint">{hint}</span>}
    </div>
  );
}

export default function OverviewTab({ onGoto }: { onGoto: (tab: "devices" | "users" | "audit") => void }) {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [fleet, setFleet] = useState<Fleet | null>(null);
  const [insights, setInsights] = useState<{ attention: AttentionItem[]; activity: ActivityItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("all");
  // "Ver no mapa" no detalhe de um dispositivo chega como /admin/visao-geral?veiculo=<id>.
  const [focus] = useState<{ id: number; n: number } | null>(() => {
    const n = Number(new URLSearchParams(window.location.search).get("veiculo"));
    return Number.isInteger(n) && n > 0 ? { id: n, n: 1 } : null;
  });

  // Cada parte falha sozinha: um erro na frota não esconde os indicadores, e vice-versa.
  const load = useCallback(async () => {
    setLoading(true);
    const [o, f, i] = await Promise.allSettled([adminApi.overview(), adminApi.fleet(), adminApi.insights(20)]);
    if (o.status === "fulfilled") setData(o.value);
    if (f.status === "fulfilled") setFleet(f.value);
    if (i.status === "fulfilled") setInsights(i.value);
    const failed = [o, f, i].find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    setError(failed ? (failed.reason instanceof ApiError ? failed.reason.message : "Não foi possível atualizar tudo.") : null);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);
  useVisiblePolling(load, REFRESH_MS);

  function openLink(a: AttentionItem) {
    if (!a.link) return;
    if (a.link.section === "devices" && a.link.id) navigate(`/admin/dispositivos/${a.link.id}`);
    else if (a.link.section === "incidents") navigate(a.link.id ? `/admin/ocorrencias/${a.link.id}` : "/admin/ocorrencias");
    else onGoto(a.link.section);
  }

  if (!data) {
    return error ? <div className="adm-empty">{error}</div> : <Skeleton variant="card" count={3} label="A carregar o painel…" />;
  }

  const risky = (data.vehicles.byTrust.CRITICO ?? 0) + (data.vehicles.byTrust.ROUBO_PROVAVEL ?? 0);
  const emailRows = Object.entries(data.emails).sort((a, b) => b[1] - a[1]);
  const failedEmails = emailRows.filter(([k]) => EMAIL_BAD.has(k)).reduce((s, [, n]) => s + n, 0);
  const queued = (data.emails.QUEUED ?? 0) + (data.emails.SENDING ?? 0);

  const monitored = fleet?.items.filter((v) => v.device) ?? [];
  const realtime = fleet?.items.filter((v) => v.positionState === "REALTIME").length ?? 0;
  const lastKnown = fleet?.items.filter((v) => v.positionState === "LAST_KNOWN").length ?? 0;
  const noPosition = monitored.filter((v) => v.positionState === "UNAVAILABLE");
  const atRisk = fleet?.items.filter((v) => v.trustState !== "NORMAL") ?? [];

  const shown = (fleet?.items ?? []).filter((v) => {
    switch (view) {
      case "monitored": return Boolean(v.device);
      case "live": return v.positionState === "REALTIME";
      case "risk": return v.trustState === "CRITICO" || v.trustState === "ROUBO_PROVAVEL";
      case "online": return Boolean(v.device?.online);
      case "nopos": return Boolean(v.device) && v.positionState === "UNAVAILABLE";
      default: return true;
    }
  });
  const toggleView = (next: View) => {
    setView((cur) => (cur === next ? "all" : next));
    if (next === "alerts") {
      window.setTimeout(() => document.querySelector(".adm-activity")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    }
  };
  const activity = insights
    ? (view === "alerts" ? insights.activity.filter((a) => a.kind.endsWith("_ALERT") || a.tone === "alert") : insights.activity)
    : null;

  const alerts = insights?.attention.filter((a) => a.tone === "alert").length ?? 0;
  const warnings = insights?.attention.filter((a) => a.tone === "warn").length ?? 0;
  const statusTone: Tone = alerts > 0 ? "alert" : warnings > 0 ? "warn" : "ok";
  const statusText = alerts > 0
    ? `${alerts} ${alerts === 1 ? "situação crítica" : "situações críticas"}${warnings > 0 ? ` e ${warnings} a vigiar` : ""}`
    : warnings > 0 ? `${warnings} ${warnings === 1 ? "situação a vigiar" : "situações a vigiar"}` : "Tudo normal";

  return (
    <div className="adm-overview">
      <section className={`adm-status adm-status-${statusTone}`} aria-live="polite">
        <span className="adm-status-icon" aria-hidden="true"><Icon name={statusTone === "ok" ? "check" : "alert"} size={22} /></span>
        <div className="adm-status-text">
          <span className="adm-kicker">Estado da operação</span>
          <strong>{statusText}</strong>
          <span className="adm-sub">Atualizado {formatDate(fleet?.serverTime ?? data.generatedAt)} · atualiza sozinho a cada {REFRESH_MS / 1000} s</span>
        </div>
        <button type="button" className="adm-action" onClick={load} disabled={loading}>
          <Icon name="refresh" size={15} /> {loading ? "A atualizar..." : "Atualizar"}
        </button>
      </section>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      <section className="adm-kpis" aria-label="Indicadores">
        <Kpi icon="car" label="Veículos monitorizados" value={monitored.length} hint={`de ${data.vehicles.total} registados`} tone="info" hero active={view === "monitored"} onClick={() => toggleView("monitored")} />
        <Kpi icon="pulse" label="Em tempo real" value={realtime} hint={lastKnown > 0 ? `${lastKnown} sem comunicação recente` : "posição dos últimos minutos"} tone="ok" active={view === "live"} onClick={() => toggleView("live")} />
        <Kpi icon="alert" label="Em risco" value={risky} hint="crítico ou roubo provável" tone="alert" emphasis={risky > 0} active={view === "risk"} onClick={() => toggleView("risk")} />
        <Kpi icon="chip" label="Dispositivos ligados" value={`${data.devices.online}/${data.devices.total}`} hint={`últimos ${data.devices.onlineWindowMinutes} min`}
          tone={data.devices.total === 0 ? "idle" : data.devices.online === data.devices.total ? "ok" : data.devices.online > 0 ? "warn" : "idle"}
          gauge={data.devices.total > 0 ? data.devices.online / data.devices.total : 0}
          active={view === "online"} onClick={() => toggleView("online")} />
        <Kpi icon="bell" label="Alertas · 24 h" value={data.activity.alerts24h} hint="enviados aos contactos" tone="warn" emphasis={data.activity.alerts24h > 0} active={view === "alerts"} onClick={() => toggleView("alerts")} />
        <Kpi icon="info" label="Sem posição" value={noPosition.length} hint="com dispositivo, nunca enviaram" tone={noPosition.length > 0 ? "warn" : "idle"} active={view === "nopos"} onClick={() => toggleView("nopos")} />
      </section>

      {view !== "all" && (
        <div className="adm-viewbar" role="status">
          <span>A mostrar: <strong>{VIEW_LABEL[view]}</strong>{view !== "alerts" && <> · {shown.length} {shown.length === 1 ? "veículo" : "veículos"}</>}</span>
          {view === "nopos" && (
            <span className="adm-viewbar-list">
              {shown.length === 0 ? <span className="adm-sub">Nenhum.</span> : shown.slice(0, 30).map((v) => (
                <button key={v.id} type="button" className="adm-chipbtn" onClick={() => navigate(`/admin/frota/${v.id}`)} title="Abrir a ficha">
                  <span className="adm-serial">{v.plate}</span>
                </button>
              ))}
              {shown.length > 30 && <span className="adm-sub">e mais {shown.length - 30}</span>}
            </span>
          )}
          <button type="button" className="adm-action" onClick={() => setView("all")}>Mostrar todos</button>
        </div>
      )}

      <section className="adm-live">
        <div className="adm-live-map">
          {fleet
            ? <FleetMapPanel vehicles={view === "alerts" ? fleet.items : shown} serverTime={fleet.serverTime} focusId={focus?.id ?? null} focusNonce={focus?.n ?? 0} fitKey={view}
                headline={{ tone: statusTone, text: statusText }}
                onOpenDevice={(id) => navigate(`/admin/dispositivos/${id}`)} />
            : <div className="adm-map adm-map-loading">{error ?? "A carregar o mapa..."}</div>}
          {fleet?.truncated && <p className="adm-note">Mostra os primeiros 1000 veículos.</p>}
        </div>

        <aside className="adm-panel adm-feed adm-attention" aria-label="Precisa de atenção">
          <header className="adm-feed-head">
            <span className="adm-kicker">Precisa de atenção</span>
            {insights && <span className={`adm-count adm-count-${statusTone}`}>{insights.attention.length}</span>}
          </header>
          {!insights && <div className="adm-feed-pad"><Skeleton count={3} /></div>}
          {insights && insights.attention.length === 0 && (
            <div className="adm-allclear"><Icon name="check" size={26} /><p>Sem anomalias. Todos os veículos estão normais e os dispositivos a comunicar.</p></div>
          )}
          {insights && insights.attention.length > 0 && (
            <ol className="adm-feed-list">
              {insights.attention.map((a) => (
                <li key={a.id} className={`adm-feed-${a.tone}`}>
                  <span className={`adm-badge-icon adm-tone-${a.tone}`} aria-hidden="true"><Icon name={ATTENTION_ICON[a.kind] ?? "info"} size={15} /></span>
                  <div>
                    {a.link ? (
                      <button type="button" className="adm-linkish adm-feed-title" onClick={() => openLink(a)}>{a.title}</button>
                    ) : <strong>{a.title}</strong>}
                    <span className="adm-sub">{a.detail}</span>
                    {a.at && <time className="adm-sub" dateTime={a.at} title={formatDate(a.at)}>{timeAgo(a.at)}</time>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </aside>
      </section>

      <section className="adm-duo adm-duo-single">
        <div className="adm-panel adm-feed adm-activity" aria-label="Atividade da plataforma">
          <header className="adm-feed-head"><span className="adm-kicker">Atividade da plataforma</span></header>
          {!insights && <div className="adm-feed-pad"><Skeleton count={3} /></div>}
          {activity && activity.length === 0 && <p className="adm-muted adm-feed-pad">{view === "alerts" ? "Sem alertas recentes na atividade." : "Ainda sem atividade."}</p>}
          {activity && activity.length > 0 && (
            <ol className="adm-feed-list">
              {activity.map((a) => (
                <li key={a.id}>
                  <span className={`adm-badge-icon adm-tone-${a.tone}`} aria-hidden="true"><Icon name={ACTIVITY_ICON[a.kind] ?? (a.tone === "alert" ? "alert" : "info")} size={15} /></span>
                  <div>
                    <strong>{a.title}</strong>
                    <span className="adm-sub">{a.subject}</span>
                    <time className="adm-sub" dateTime={a.at} title={formatDate(a.at)}>{timeAgo(a.at)}</time>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>

      </section>

      {atRisk.length > 0 && (
        <section className="adm-panel adm-risk" aria-label="Veículos fora do estado normal">
          <span className="adm-kicker">Fora do estado normal</span>
          <ul className="adm-risk-list">
            {atRisk.map((v) => (
              <li key={v.id}>
                <span className={`adm-chip adm-trust-${v.trustState.toLowerCase()}`}>{TRUST_LABEL[v.trustState]}</span>
                <span className="adm-serial">{v.plate}</span>
                <span className="adm-sub-inline">{v.brand} {v.model} · {v.owner.name}</span>
                <span className="adm-sub-inline">
                  {POSITION_LABEL[v.positionState]}
                  {v.location ? ` · ${timeAgo(v.location.measuredAt)}` : ""}
                </span>
                {v.device && <button type="button" className="adm-action" onClick={() => navigate(`/admin/dispositivos/${v.device!.id}`)}>Detalhe</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 className="adm-subhead">Plataforma</h2>
      <section className="adm-cards">
        <button type="button" className="adm-card" onClick={() => onGoto("devices")}>
          <header><span className="adm-kicker">Dispositivos</span><span className="adm-link">Gerir →</span></header>
          <div className="adm-card-stats">
            <Stat label="Ligados agora" value={data.devices.online} hint={`últimos ${data.devices.onlineWindowMinutes} min`} tone={data.devices.online > 0 ? "ok" : undefined} />
            <Stat label="Total" value={data.devices.total} />
            <Stat label="Em stock" value={data.devices.inStock ?? 0} />
            <Stat label="Enviados" value={data.devices.shipped ?? 0} hint="à espera do dono" />
            <Stat label="Nunca contactaram" value={data.devices.neverSeen} tone={data.devices.neverSeen > 0 ? "warn" : undefined} />
          </div>
        </button>

        <button type="button" className="adm-card" onClick={() => onGoto("users")}>
          <header><span className="adm-kicker">Utilizadores</span><span className="adm-link">Gerir →</span></header>
          <div className="adm-card-stats">
            <Stat label="Contas" value={data.users.total} hint={`+${data.users.new24h} nas últimas 24 h`} />
            <Stat label="Email verificado" value={data.users.verified} />
            <Stat label="Suspensas" value={data.users.suspended} tone={data.users.suspended > 0 ? "warn" : undefined} />
            <Stat label="Administradores" value={data.users.admins} />
            <Stat label="Instaladores" value={data.users.installers ?? 0} />
          </div>
        </button>

        <div className="adm-card">
          <header><span className="adm-kicker">Veículos</span></header>
          <div className="adm-card-stats">
            <Stat label="Registados" value={data.vehicles.total} />
            <Stat label="Verificados" value={data.vehicles.verified} />
          </div>
          <ul className="adm-chips">
            {Object.entries(data.vehicles.byTrust).map(([k, n]) => (
              <li key={k} className={`adm-chip adm-trust-${k.toLowerCase()}`}>{TRUST_LABEL[k] ?? k}: {n}</li>
            ))}
          </ul>
        </div>

        <button type="button" className="adm-card" onClick={() => onGoto("audit")}>
          <header><span className="adm-kicker">Atividade · 24 h</span><span className="adm-link">Auditoria →</span></header>
          <div className="adm-card-stats">
            <Stat label="Alertas" value={data.activity.alerts24h} tone={data.activity.alerts24h > 0 ? "warn" : undefined} />
            <Stat label="Eventos dos veículos" value={data.activity.events24h} />
          </div>
        </button>

        <div className="adm-card">
          <header><span className="adm-kicker">Emails</span></header>
          <div className="adm-card-stats">
            <Stat label="Em fila" value={queued} tone={queued > 0 ? "warn" : undefined} />
            <Stat label="Com falha" value={failedEmails} tone={failedEmails > 0 ? "alert" : "ok"} />
          </div>
          {emailRows.length > 0 ? (
            <ul className="adm-chips">
              {emailRows.map(([k, n]) => (
                <li key={k} className={`adm-chip${EMAIL_BAD.has(k) ? " adm-chip-bad" : ""}`}>{EMAIL_LABEL[k] ?? k}: {n}</li>
              ))}
            </ul>
          ) : <p className="adm-muted">Ainda não foram enviados emails.</p>}
        </div>

        <div className="adm-card">
          <header><span className="adm-kicker">Servidor</span></header>
          <ul className="adm-health">
            <li><span className={`adm-dot ${data.system.database ? "adm-dot-ok" : "adm-dot-alert"}`} />Base de dados {data.system.database ? "a responder" : "sem resposta"}</li>
            <li><span className={`adm-dot ${data.system.redis ? "adm-dot-ok" : "adm-dot-alert"}`} />Redis {data.system.redis ? "a responder" : "sem resposta"}</li>
            <li><span className="adm-dot adm-dot-ok" />API ligada há {uptime(data.system.uptimeSeconds)} · Node {data.system.node}</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
