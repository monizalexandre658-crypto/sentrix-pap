import { useCallback, useEffect, useState, type FormEvent } from "react";
import Dialog from "../common/Dialog";
import { installerApi, type InstallerVisit } from "../../services/admin";
import { ApiError } from "../../services/api";
import { describeSlot } from "../../services/bookings";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";

// Fase B: visitas de assistência atribuídas a este técnico pela administração.
// Confirmadas: morada, contacto e problema detetado; no fim, "Dar como feita" com o que foi feito.
// As feitas ficam abaixo, só para consulta. Sem visitas, a secção não aparece.
export default function InstallerVisits() {
  const [items, setItems] = useState<InstallerVisit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState<InstallerVisit | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await installerApi.serviceVisits());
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
  // Por fazer primeiro, da mais próxima para a mais distante; as feitas (mais recentes primeiro) a seguir.
  const pending = (items ?? []).filter((v) => v.status === "CONFIRMED").sort((a, b) => a.slotStart.localeCompare(b.slotStart));
  const done = (items ?? []).filter((v) => v.status === "DONE").slice(0, 5);

  return (
    <section className="adm-visits" aria-label="Visitas de assistência">
      <h3>Visitas de assistência {pending.length > 0 && <strong>{pending.length}</strong>}</h3>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {pending.length === 0 && items && <p className="adm-sub">Sem visitas por fazer.</p>}
      <ol className="adm-visit-list">
        {pending.map((v) => (
          <li key={v.id} className="adm-visit">
            <div className="adm-visit-main">
              <strong>{v.number} · {describeSlot(v.slotStart, v.slotEnd)}</strong>
              <span className="adm-sub">{v.vehicle.plate} · {v.vehicle.brand} {v.vehicle.model}{v.device ? ` · ${v.device.serial}` : ""}</span>
              <span className="adm-sub">{v.customerName} · <a href={`tel:${v.phone.replace(/\s/g, "")}`}>{v.phone}</a></span>
              <span className="adm-sub">{v.address}, {v.postalCode} {v.locality}</span>
              <span className="adm-sub">Problema: {v.problems.join("; ") || "—"}</span>
              {v.notes && <span className="adm-sub">Notas do cliente: {v.notes}</span>}
            </div>
            <span className="adm-visit-actions">
              <button type="button" className="cc-primary-button" onClick={() => setClosing(v)}>Dar como feita</button>
            </span>
          </li>
        ))}
        {done.map((v) => (
          <li key={v.id} className="adm-visit adm-visit-done">
            <div className="adm-visit-main">
              <strong>{v.number} · feita</strong>
              <span className="adm-sub">{v.vehicle.plate} · {v.locality} · {describeSlot(v.slotStart, v.slotEnd)}</span>
              {v.resultNotes && <span className="adm-sub">{v.resultNotes}</span>}
            </div>
          </li>
        ))}
      </ol>

      {closing && (
        <CompleteVisitDialog
          visit={closing}
          onClose={() => setClosing(null)}
          onDone={async () => { setClosing(null); await load(); }}
        />
      )}
    </section>
  );
}

function CompleteVisitDialog({ visit, onClose, onDone }: { visit: InstallerVisit; onClose: () => void; onDone: () => Promise<void> }) {
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await installerApi.completeServiceVisit(visit.id, notes.trim());
      await onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível concluir a ação. Tente novamente.");
      setBusy(false);
    }
  }

  return (
    <Dialog title="Visita feita" onClose={onClose} busy={busy}>
      <form className="cc-dialog-body" onSubmit={submit}>
        <div className="cc-dialog-lead"><p><strong>{visit.number}</strong> · {visit.vehicle.plate} · {describeSlot(visit.slotStart, visit.slotEnd)}</p></div>
        <label className="cc-field">
          <span>O que foi feito</span>
          <textarea className="adm-textarea" rows={3} minLength={3} maxLength={1000} required autoFocus
            value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy} />
        </label>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={busy}>Voltar</button>
          <button type="submit" className="cc-primary-button" disabled={busy || notes.trim().length < 3}>
            {busy ? "A guardar..." : "Dar como feita"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
