import { useCallback, useEffect, useState } from "react";
import { adminApi, type VisitRequestItem } from "../../services/admin";
import { ApiError } from "../../services/api";
import { describeSlot } from "../../services/bookings";
import { navigate } from "../../lib/navigation";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import { PinDialog } from "./AdminDialogs";

// Fase B: visitas de assistência (anomalia física no dispositivo). Por confirmar: escolher um técnico livre ou recusar.
// Confirmadas: dar como feita. Todas as ações pedem o PIN e ficam na auditoria.
type Action = { kind: "confirm" | "decline" | "complete"; visit: VisitRequestItem };

export default function VisitRequests() {
  const [items, setItems] = useState<VisitRequestItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [installerId, setInstallerId] = useState(0);
  const [textValue, setTextValue] = useState("");

  const load = useCallback(async () => {
    try {
      const [req, conf] = await Promise.all([adminApi.visits("REQUESTED"), adminApi.visits("CONFIRMED")]);
      setItems([...req, ...conf]);
      setError(null);
    } catch (err) {
      // 404: o servidor ainda não tem as visitas de assistência; a secção fica escondida.
      if (err instanceof ApiError && err.status === 404) { setItems([]); setError(null); return; }
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar as visitas.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useVisiblePolling(load, 60_000);

  if (!error && (!items || items.length === 0)) return null;
  const open = (kind: Action["kind"], visit: VisitRequestItem) => {
    setTextValue("");
    setInstallerId(visit.installers?.find((t) => t.free)?.id ?? 0);
    setAction({ kind, visit });
  };

  return (
    <section className="adm-visits" aria-label="Visitas de assistência">
      <h3>Visitas de assistência {items && <strong>{items.length}</strong>}</h3>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      <ol className="adm-visit-list">
        {(items ?? []).map((r) => (
          <li key={r.id} className="adm-visit">
            <div className="adm-visit-main">
              <strong>{r.number} · {r.status === "REQUESTED" ? "por confirmar" : `confirmada${r.installer ? ` · ${r.installer.name}` : ""}`}</strong>
              <span>{describeSlot(r.slotStart, r.slotEnd)}</span>
              <span className="adm-sub">
                {r.vehicle.plate} · {r.vehicle.brand} {r.vehicle.model}
                {r.device && (<>{" · "}<a href={`/admin/dispositivos/${r.device.id}?tab=diagnostico`} className="adm-serial"
                  onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(`/admin/dispositivos/${r.device!.id}?tab=diagnostico`); }}>{r.device.serial}</a></>)}
              </span>
              <span className="adm-sub">{r.customerName} · {r.phone} · {r.address}, {r.postalCode} {r.locality}</span>
              <span className="adm-sub">Problema: {r.problems.join("; ") || "—"}</span>
              {r.notes && <span className="adm-sub">Notas: {r.notes}</span>}
            </div>
            <span className="adm-visit-actions">
              {r.status === "REQUESTED" ? (
                <>
                  <button type="button" className="cc-primary-button" onClick={() => open("confirm", r)}>Confirmar</button>
                  <button type="button" className="cc-button" onClick={() => open("decline", r)}>Recusar</button>
                </>
              ) : (
                <button type="button" className="cc-button" onClick={() => open("complete", r)}>Dar como feita</button>
              )}
            </span>
          </li>
        ))}
      </ol>

      {action && (
        <PinDialog
          title={action.kind === "confirm" ? "Confirmar a visita" : action.kind === "decline" ? "Recusar o pedido" : "Visita feita"}
          lead={<p><strong>{action.visit.number}</strong> · {action.visit.vehicle.plate} · {describeSlot(action.visit.slotStart, action.visit.slotEnd)}</p>}
          confirmLabel={action.kind === "confirm" ? "Confirmar" : action.kind === "decline" ? "Recusar" : "Dar como feita"}
          danger={action.kind === "decline"}
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            if (action.kind === "confirm") await adminApi.confirmVisit(action.visit.id, pin, installerId);
            else if (action.kind === "decline") await adminApi.declineVisit(action.visit.id, pin, textValue);
            else await adminApi.completeVisit(action.visit.id, pin, textValue);
            setAction(null);
            await load();
          }}
        >
          {action.kind === "confirm" ? (
            <label className="cc-field">
              <span>Técnico</span>
              <select value={installerId} onChange={(e) => setInstallerId(Number(e.target.value))}>
                <option value={0}>Escolha…</option>
                {(action.visit.installers ?? []).map((t) => (
                  <option key={t.id} value={t.id} disabled={!t.free}>{t.name}{t.free ? "" : " (ocupado)"}</option>
                ))}
              </select>
            </label>
          ) : (
            <label className="cc-field">
              <span>{action.kind === "decline" ? "Motivo (vai para o cliente)" : "O que foi feito"}</span>
              <textarea className="adm-textarea" rows={3} maxLength={action.kind === "decline" ? 300 : 1000} value={textValue} onChange={(e) => setTextValue(e.target.value)} />
            </label>
          )}
        </PinDialog>
      )}
    </section>
  );
}
