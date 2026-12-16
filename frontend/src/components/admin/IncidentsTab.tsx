import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  adminApi, formatDate, timeAgo,
  type IncidentDetail, type IncidentListItem, type IncidentSeverity, type IncidentStatus, type Page,
} from "../../services/admin";
import { ApiError } from "../../services/api";
import { getEventLabel } from "../../lib/eventLabels";
import { navigate } from "../../lib/navigation";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import Icon, { type IconName } from "../common/Icon";
import { PinDialog } from "./AdminDialogs";
import { TRUST_LABEL } from "./fleetLabels";
import Pager from "./Pager";
import Skeleton from "../common/Skeleton";

// Ocorrências: abrem-se sozinhas quando um veículo sai do estado normal e fecham-se pela equipa, com conclusão.
// Cores: vermelho = roubo / crítico, amarelo = suspeito; estado: aberta, em curso, resolvida.

const SEVERITY: Record<IncidentSeverity, { label: string; tone: "alert" | "warn" }> = {
  THEFT: { label: "Roubo provável", tone: "alert" },
  CRITICAL: { label: "Crítico", tone: "alert" },
  WARNING: { label: "Suspeito", tone: "warn" },
};
const STATUS: Record<IncidentStatus, { label: string; cls: string }> = {
  OPEN: { label: "Aberta", cls: "adm-pill-alert" },
  IN_PROGRESS: { label: "Em curso", cls: "adm-pill-warn" },
  RESOLVED: { label: "Resolvida", cls: "adm-pill-ok" },
};
const FILTERS: { id: string; label: string; count?: (c: Partial<Record<IncidentStatus, number>>) => number }[] = [
  { id: "active", label: "Ativas", count: (c) => (c.OPEN ?? 0) + (c.IN_PROGRESS ?? 0) },
  { id: "open", label: "Abertas", count: (c) => c.OPEN ?? 0 },
  { id: "in_progress", label: "Em curso", count: (c) => c.IN_PROGRESS ?? 0 },
  { id: "resolved", label: "Resolvidas", count: (c) => c.RESOLVED ?? 0 },
  { id: "all", label: "Todas" },
];

export default function IncidentsTab({ detailId = null }: { detailId?: number | null }) {
  if (detailId) return <IncidentView id={detailId} />;
  return <IncidentList />;
}

function IncidentList() {
  const [status, setStatus] = useState("active");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<(Page<IncidentListItem> & { counts: Partial<Record<IncidentStatus, number>> }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminApi.incidents({ status, q, page }));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar as ocorrências.");
    }
  }, [status, q, page]);

  useEffect(() => {
    const t = window.setTimeout(load, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [load, q]);
  useVisiblePolling(load, 30_000);

  return (
    <div className="adm-tab adm-incidents">
      <div className="adm-toolbar">
        <div className="adm-chipbar" role="tablist" aria-label="Estado das ocorrências">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" role="tab" aria-selected={status === f.id} className={`adm-chipbtn${status === f.id ? " adm-chipbtn-active" : ""}`}
              onClick={() => { setStatus(f.id); setPage(1); }}>
              {f.label}{f.count && data ? <strong>{f.count(data.counts)}</strong> : null}
            </button>
          ))}
        </div>
        <input className="adm-search" type="search" placeholder="Procurar por matrícula ou dono" value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Procurar ocorrências" />
      </div>

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {data && data.items.length === 0 && (
        <div className="adm-allclear adm-panel"><Icon name="check" size={28} /><p>{status === "active" ? "Sem ocorrências ativas: todos os veículos estão normais." : "Nenhuma ocorrência neste filtro."}</p></div>
      )}

      {data && data.items.length > 0 && (
        <ol className="adm-inc-list">
          {data.items.map((i) => {
            const sev = SEVERITY[i.severity];
            return (
              <li key={i.id}>
                <a href={`/admin/ocorrencias/${i.id}`} className={`adm-inc-card adm-inc-${sev.tone}${i.status === "RESOLVED" ? " adm-inc-done" : ""}${i.severity === "THEFT" && i.status !== "RESOLVED" ? " adm-inc-theft" : ""}`}
                  onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(`/admin/ocorrencias/${i.id}`); }}>
                  <span className={`adm-badge-icon adm-tone-${i.status === "RESOLVED" ? "ok" : sev.tone}`} aria-hidden="true">
                    <Icon name={i.status === "RESOLVED" ? "check" : "alert"} size={18} />
                  </span>
                  <span className="adm-inc-main">
                    <strong><span className="adm-serial">{i.vehicle.plate}</span> · {sev.label}</strong>
                    <span className="adm-sub">{i.vehicle.brand} {i.vehicle.model} · {i.vehicle.owner}</span>
                  </span>
                  <span className="adm-inc-meta">
                    <span className={`adm-pill ${STATUS[i.status].cls}`}><span className="adm-dot" />{STATUS[i.status].label}</span>
                    {i.backToNormal && <span className="adm-pill adm-pill-ok">Veículo já normal</span>}
                  </span>
                  <span className="adm-inc-meta adm-inc-side">
                    <span>{i.assignee ? i.assignee.name : <em className="adm-muted">Sem responsável</em>}</span>
                    <span className="adm-sub">#{i.id} · aberta {timeAgo(i.openedAt)} · {i.notes} {i.notes === 1 ? "nota" : "notas"}</span>
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      )}
      {data && data.total > 0 && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} noun="ocorrências" />}
    </div>
  );
}

type TimelineItem =
  | { at: string; kind: "event"; id: number; title: string; detail: string; tone: "alert" | "warn" | "info" }
  | { at: string; kind: "note"; id: number; title: string; detail: string; tone: "ok" | "info" | "warn"; icon: IconName };

function IncidentView({ id }: { id: number }) {
  const [data, setData] = useState<IncidentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noteKind, setNoteKind] = useState<"NOTE" | "INTERVENTION">("NOTE");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"resolve" | "reopen" | null>(null);
  const [resolution, setResolution] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await adminApi.incident(id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar a ocorrência.");
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useVisiblePolling(load, 20_000);

  // Linha temporal única: eventos do veículo e notas da equipa, por ordem de tempo.
  const timeline = useMemo<TimelineItem[]>(() => {
    if (!data) return [];
    const items: TimelineItem[] = [];
    for (const e of data.events) {
      const trust = e.newTrustState ? `${e.previousTrustState ? `${TRUST_LABEL[e.previousTrustState]} → ` : ""}${TRUST_LABEL[e.newTrustState]}` : "";
      items.push({
        at: e.occurredAt, kind: "event", id: e.id, title: getEventLabel(e.type),
        detail: [trust, typeof e.speed === "number" ? `${Math.round(e.speed)} km/h` : ""].filter(Boolean).join(" · "),
        tone: e.newTrustState === "CRITICO" || e.newTrustState === "ROUBO_PROVAVEL" ? "alert" : e.newTrustState === "SUSPEITO" ? "warn" : "info",
      });
    }
    for (const n of data.incident.notes) {
      items.push({
        at: n.createdAt, kind: "note", id: n.id,
        title: n.kind === "INTERVENTION" ? "Intervenção" : n.kind === "NOTE" ? "Observação" : "Registo",
        detail: `${n.text}${n.author ? ` — ${n.author.name}` : ""}`,
        tone: n.kind === "INTERVENTION" ? "ok" : n.kind === "SYSTEM" ? "warn" : "info",
        icon: n.kind === "INTERVENTION" ? "wrench" : n.kind === "SYSTEM" ? "info" : "edit",
      });
    }
    return items.sort((a, b) => a.at.localeCompare(b.at));
  }, [data]);

  async function submitNote(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      await adminApi.addIncidentNote(id, noteKind, text);
      setText("");
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Não foi possível guardar.");
    } finally {
      setBusy(false);
    }
  }

  async function assign(value: string) {
    setFormError(null);
    try {
      await adminApi.assignIncident(id, value ? Number(value) : null);
      await load();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Não foi possível atribuir.");
    }
  }

  const back = <button type="button" className="adm-linkish adm-back" onClick={() => navigate("/admin/ocorrencias")}>← Ocorrências</button>;
  if (!data) return <div className="adm-tab">{back}{error ? <div className="adm-empty">{error}</div> : <Skeleton variant="block" label="A carregar…" />}</div>;

  const { incident: inc, vehicle: v } = data;
  const sev = SEVERITY[inc.severity];
  const done = inc.status === "RESOLVED";

  return (
    <div className="adm-tab adm-device">
      {back}
      <header className={`adm-panel adm-device-head adm-inc-head adm-inc-${sev.tone}${done ? " adm-inc-done" : ""}`}>
        <div>
          <span className="adm-kicker">Ocorrência #{inc.id} · aberta {timeAgo(inc.openedAt)} ({formatDate(inc.openedAt)})</span>
          <h2 className="adm-inc-title"><span className="adm-serial">{v.plate}</span> · {sev.label}</h2>
          <span className="adm-sub">{v.brand} {v.model}{v.color ? ` · ${v.color}` : ""} · {v.owner.name} ({v.owner.email})</span>
          <span className="adm-sub">Estado atual do veículo: <strong>{TRUST_LABEL[v.trustState]}</strong>{v.device ? ` · dispositivo ${v.device.serial}, último contacto ${timeAgo(v.device.lastContactAt)}` : ""}</span>
        </div>
        <div className="adm-result-actions">
          <span className={`adm-pill ${STATUS[inc.status].cls}`}><span className="adm-dot" />{STATUS[inc.status].label}</span>
          <button type="button" className="adm-action adm-action-map" onClick={() => navigate(`/admin/visao-geral?veiculo=${v.id}`)}>
            <Icon name="locate" size={14} /> Ver no mapa
          </button>
          {v.device && <button type="button" className="adm-action" onClick={() => navigate(`/admin/dispositivos/${v.device!.id}`)}>Dispositivo</button>}
          {done
            ? <button type="button" className="adm-action" onClick={() => setDialog("reopen")}>Reabrir</button>
            : <button type="button" className="adm-action adm-action-resolve" onClick={() => { setResolution(""); setDialog("resolve"); }}>Resolver</button>}
        </div>
      </header>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      <div className="adm-inc-grid">
        <section className="adm-panel adm-feed" aria-label="Linha temporal">
          <header className="adm-feed-head"><span className="adm-kicker">Linha temporal</span><span className="adm-sub">eventos do veículo e notas da equipa</span></header>
          <ol className="adm-feed-list adm-inc-timeline">
            {timeline.map((t) => (
              <li key={`${t.kind}-${t.id}`} className={t.kind === "event" && t.tone !== "info" ? `adm-feed-${t.tone}` : undefined}>
                <span className={`adm-badge-icon adm-tone-${t.tone}`} aria-hidden="true">
                  <Icon name={t.kind === "event" ? (t.tone === "info" ? "pulse" : "alert") : t.icon} size={15} />
                </span>
                <div>
                  <strong>{t.title}</strong>
                  {t.detail && <span className="adm-sub adm-inc-text">{t.detail}</span>}
                  <time className="adm-sub" dateTime={t.at}>{formatDate(t.at)}</time>
                </div>
              </li>
            ))}
            {done && inc.resolution && (
              <li className="adm-inc-resolution">
                <span className="adm-badge-icon adm-tone-ok" aria-hidden="true"><Icon name="check" size={15} /></span>
                <div>
                  <strong>Conclusão</strong>
                  <span className="adm-sub adm-inc-text">{inc.resolution}{inc.resolvedBy ? ` — ${inc.resolvedBy.name}` : ""}</span>
                  {inc.resolvedAt && <time className="adm-sub">{formatDate(inc.resolvedAt)}</time>}
                </div>
              </li>
            )}
          </ol>
        </section>

        <aside className="adm-inc-side-col">
          <section className="adm-panel adm-inc-box">
            <span className="adm-kicker">Responsável</span>
            <select className="adm-select" value={inc.assignee?.id ?? ""} onChange={(e) => void assign(e.target.value)} disabled={done} aria-label="Responsável">
              <option value="">Sem responsável</option>
              {data.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </section>

          {!done && (
            <form className="adm-panel adm-inc-box" onSubmit={submitNote}>
              <div className="cc-segmented adm-inc-kind" role="group" aria-label="Tipo de nota">
                <button type="button" aria-pressed={noteKind === "NOTE"} onClick={() => setNoteKind("NOTE")}>Observação</button>
                <button type="button" aria-pressed={noteKind === "INTERVENTION"} onClick={() => setNoteKind("INTERVENTION")}>Intervenção</button>
              </div>
              <textarea className="adm-search adm-textarea" rows={4} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)}
                placeholder={noteKind === "INTERVENTION" ? "Ex.: dono contactado, deslocação ao local, pedido à PSP…" : "O que foi observado ou decidido"} />
              {formError && <div className="cc-dialog-error" role="alert"><p>{formError}</p></div>}
              <button type="submit" className="cc-primary-button" disabled={busy || text.trim().length < 3}>
                {busy ? "A guardar..." : noteKind === "INTERVENTION" ? "Registar intervenção" : "Guardar observação"}
              </button>
            </form>
          )}

          <section className="adm-panel adm-inc-box">
            <span className="adm-kicker">Evidências</span>
            {data.reports.length === 0
              ? <p className="adm-muted">Sem relatórios assinados neste período. Os eventos ficam selados em cadeia e podem ser exportados pelo dono.</p>
              : (
                <ul className="adm-inc-reports">
                  {data.reports.map((r) => (
                    <li key={r.id}>
                      <strong>Relatório assinado</strong>
                      <span className="adm-sub">{formatDate(r.periodStart)} → {formatDate(r.periodEnd)} · eventos {r.fromSeq}–{r.toSeq}</span>
                      {r.revokedAt
                        ? <span className="adm-sub adm-text-alert">Revogado em {formatDate(r.revokedAt)}</span>
                        : <a href={r.verifyPath} target="_blank" rel="noreferrer">Verificar autenticidade</a>}
                    </li>
                  ))}
                </ul>
              )}
          </section>
        </aside>
      </div>

      {dialog === "resolve" && (
        <PinDialog
          title="Resolver ocorrência"
          lead={<p>Fecha a ocorrência de <strong>{v.plate}</strong>. O estado do veículo não muda: se continuar fora do normal, abre-se uma nova ocorrência.</p>}
          confirmLabel="Resolver"
          onClose={() => setDialog(null)}
          onConfirm={async (pin) => {
            await adminApi.resolveIncident(id, pin, resolution);
            setDialog(null);
            await load();
          }}
        >
          <label className="cc-field">
            <span>Conclusão <em>(obrigatória, fica no registo)</em></span>
            <textarea className="adm-textarea" rows={3} maxLength={2000} value={resolution} onChange={(e) => setResolution(e.target.value)}
              placeholder="Ex.: falso alarme — veículo em oficina; veículo recuperado pela PSP" />
          </label>
        </PinDialog>
      )}
      {dialog === "reopen" && (
        <PinDialog
          title="Reabrir ocorrência"
          lead={<p>Volta a pôr a ocorrência de <strong>{v.plate}</strong> em curso.</p>}
          confirmLabel="Reabrir"
          onClose={() => setDialog(null)}
          onConfirm={async (pin) => {
            await adminApi.reopenIncident(id, pin);
            setDialog(null);
            await load();
          }}
        />
      )}
    </div>
  );
}
