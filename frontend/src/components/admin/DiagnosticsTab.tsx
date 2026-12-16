import { useCallback, useEffect, useState } from "react";
import { adminApi, timeAgo, type CheckStatus, type DiagnosticsListItem, type Page } from "../../services/admin";
import { ApiError } from "../../services/api";
import { navigate } from "../../lib/navigation";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import Icon from "../common/Icon";
import { StatusPill, STATUS_CLASS, STATUS_LABEL } from "./DiagnosticChecks";
import Pager from "./Pager";
import VisitRequests from "./VisitRequests";

// Secção Diagnóstico: todos os dispositivos com o estado técnico, os que têm falhas primeiro.
const FILTERS: Array<{ id: "" | CheckStatus; label: string }> = [
  { id: "", label: "Todos" },
  { id: "FAIL", label: STATUS_LABEL.FAIL },
  { id: "WARN", label: STATUS_LABEL.WARN },
  { id: "NODATA", label: STATUS_LABEL.NODATA },
  { id: "OK", label: STATUS_LABEL.OK },
];

export default function DiagnosticsTab() {
  const [status, setStatus] = useState<"" | CheckStatus>("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<(Page<DiagnosticsListItem> & { counts: Record<CheckStatus, number> }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminApi.diagnostics({ status: status || undefined, q, page }));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar o diagnóstico.");
    }
  }, [status, q, page]);
  useEffect(() => {
    const t = window.setTimeout(load, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [load, q]);
  useVisiblePolling(load, 30_000);

  const total = data ? data.counts.OK + data.counts.WARN + data.counts.FAIL + data.counts.NODATA : 0;

  return (
    <div className="adm-tab adm-incidents">
      <VisitRequests />
      <div className="adm-toolbar">
        <div className="adm-chipbar" role="tablist" aria-label="Estado técnico">
          {FILTERS.map((f) => (
            <button key={f.id || "all"} type="button" role="tab" aria-selected={status === f.id}
              className={`adm-chipbtn${status === f.id ? " adm-chipbtn-active" : ""}${f.id ? ` adm-chip-${STATUS_CLASS[f.id]}` : ""}`}
              onClick={() => { setStatus(f.id); setPage(1); }}>
              {f.id && <span className={`adm-dot adm-diag-dot-${STATUS_CLASS[f.id]}`} aria-hidden="true" />}
              {f.label}{data && <strong>{f.id ? data.counts[f.id] : total}</strong>}
            </button>
          ))}
        </div>
        <input className="adm-search" type="search" placeholder="Procurar por série ou matrícula" value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Procurar dispositivos" />
      </div>
      <p className="adm-note">
        Calculado a partir do último relatório de saúde de cada dispositivo e das datas de contacto. Os sensores (acelerómetro,
        abertura da caixa, CAN) só aparecem no diagnóstico de cada dispositivo.
      </p>

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {data && data.items.length === 0 && <div className="adm-empty">Nenhum dispositivo neste filtro.</div>}

      {data && data.items.length > 0 && (
        <ol className="adm-inc-list">
          {data.items.map((d) => (
            <li key={d.id}>
              <a href={`/admin/dispositivos/${d.id}?tab=diagnostico`} className={`adm-inc-card adm-diag-card adm-diag-card-${STATUS_CLASS[d.overall]}`}
                onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(`/admin/dispositivos/${d.id}?tab=diagnostico`); }}>
                <span className={`adm-badge-icon adm-tone-${d.overall === "FAIL" ? "alert" : d.overall === "WARN" ? "warn" : d.overall === "OK" ? "ok" : "info"}`} aria-hidden="true">
                  <Icon name={d.overall === "OK" ? "check" : d.overall === "NODATA" ? "info" : "alert"} size={18} />
                </span>
                <span className="adm-inc-main">
                  <strong><span className="adm-serial">{d.serial}</span>{d.vehicle ? ` · ${d.vehicle.plate}` : ""}</strong>
                  <span className="adm-sub">{d.vehicle ? `${d.vehicle.brand} ${d.vehicle.model}` : "Sem veículo"}{d.firmware ? ` · firmware ${d.firmware}` : ""}</span>
                </span>
                <span className="adm-inc-meta adm-diag-problems">
                  {d.problems.length === 0
                    ? <span className="adm-sub">{d.overall === "NODATA" ? "Ainda sem medições" : "Sem problemas"}</span>
                    : d.problems.slice(0, 4).map((p) => (
                      <span key={p.id} className={`adm-diag-chip adm-diag-${STATUS_CLASS[p.status]}`} title={p.value ?? undefined}>{p.label}</span>
                    ))}
                  {d.problems.length > 4 && <span className="adm-sub">+{d.problems.length - 4}</span>}
                </span>
                <span className="adm-inc-meta adm-inc-side">
                  <StatusPill status={d.overall} />
                  <span className="adm-sub">{d.healthReceivedAt ? `relatório ${timeAgo(d.healthReceivedAt)}` : d.lastContactAt ? `contacto ${timeAgo(d.lastContactAt)}` : "nunca comunicou"}</span>
                </span>
              </a>
            </li>
          ))}
        </ol>
      )}
      {data && data.total > 0 && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} noun="dispositivos" />}
    </div>
  );
}
