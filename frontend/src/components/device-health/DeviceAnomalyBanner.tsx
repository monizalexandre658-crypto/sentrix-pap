import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useVisiblePolling } from "../../hooks/useVisiblePolling";
import {
  cancelTechnicianVisit, deviceHealthStatus, requestTechnicianVisit, visitOptions,
  type DeviceHealthStatus, type NewVisit, type VisitOptions,
} from "../../services/deviceHealth";
import { DAY_LABEL, HOUR, describeSlot } from "../../services/bookings";
import { toast } from "../../lib/toast";
import Dialog from "../common/Dialog";
import Icon from "../common/Icon";
import Skeleton from "../common/Skeleton";
import "../booking/booking.css";

// Fase B: anomalia física no dispositivo que o SentriX não resolve sozinho. Aparece no espaço dos avisos (um de cada
// vez) com o botão para marcar a visita do técnico (dia e hora, como na instalação). Com uma visita em curso, o aviso
// mostra o estado dela: por confirmar (pode cancelar) ou confirmada (com o técnico).
const POLL_MS = 60_000;

interface Props {
  vehicleId: number;
  /** Diz ao pai se este aviso está à vista (os avisos aparecem um de cada vez). */
  onVisibleChange?: (visible: boolean) => void;
}

export default function DeviceAnomalyBanner({ vehicleId, onVisibleChange }: Props) {
  const [status, setStatus] = useState<DeviceHealthStatus | null>(null);
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // O cliente fechou o aviso da visita (volta se o estado mudar).
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await deviceHealthStatus(vehicleId));
    } catch {
      // Sem resposta: não se mostra nada (o aviso volta na próxima consulta).
    }
  }, [vehicleId]);
  useEffect(() => { setStatus(null); void load(); }, [load]);
  useVisiblePolling(load, POLL_MS);

  const anomalies = status?.anomalies ?? [];
  const visit = status?.visit ?? null;
  const first = anomalies[0] ?? null;
  const signature = visit ? `${visit.id}:${visit.status}` : anomalies.map((a) => `${a.code}@${a.openedAt}`).join("|");
  const visible = (first !== null || visit !== null) && hiddenFor !== signature;
  useEffect(() => { onVisibleChange?.(visible); }, [visible, onVisibleChange]);
  useEffect(() => () => onVisibleChange?.(false), [onVisibleChange]);

  async function cancel() {
    if (!visit) return;
    setCancelling(true);
    try {
      await cancelTechnicianVisit(visit.id);
      toast.success("Pedido de visita cancelado.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível cancelar.");
    } finally {
      setCancelling(false);
    }
  }

  if (!visible) return null;

  if (visit) {
    const when = describeSlot(visit.slotStart, visit.slotEnd);
    return (
      <div className="dc-banner dc-banner-anomaly dc-banner-sub" role="status">
        <Icon name="wrench" size={18} />
        {visit.status === "CONFIRMED" ? (
          <p>
            <strong>Visita do técnico confirmada:</strong> {when}
            {visit.technicianFirstName ? `, com o técnico ${visit.technicianFirstName}` : ""}. Morada: {visit.address}, {visit.locality}.
          </p>
        ) : (
          <p>
            <strong>Visita do técnico pedida para {when}.</strong> A aguardar a confirmação da SentriX ({visit.number}).
          </p>
        )}
        {visit.status === "REQUESTED" && (
          <button type="button" className="cc-button" onClick={() => void cancel()} disabled={cancelling}>
            {cancelling ? "A cancelar..." : "Cancelar pedido"}
          </button>
        )}
        <button type="button" className="dc-banner-dismiss" onClick={() => setHiddenFor(signature)} aria-label="Fechar o aviso">
          <Icon name="close" size={14} />
        </button>
      </div>
    );
  }

  if (!first) return null;
  const others = anomalies.length - 1;
  return (
    <>
      <div className="dc-banner dc-banner-anomaly" role="alert">
        <Icon name="alert" size={18} />
        <p>
          <strong>{first.title}.</strong> {first.text}
          {others > 0 && <> (+{others} {others === 1 ? "outra" : "outras"})</>}
        </p>
        <button type="button" className="cc-primary-button" onClick={() => setAsking(true)}>Marcar visita do técnico</button>
      </div>
      {asking && (
        <VisitDialog
          vehicleId={vehicleId}
          problems={anomalies.map((a) => a.title)}
          onClose={() => setAsking(false)}
          onDone={() => { setAsking(false); void load(); }}
        />
      )}
    </>
  );
}

function VisitDialog({ vehicleId, problems, onClose, onDone }: { vehicleId: number; problems: string[]; onClose: () => void; onDone: () => void }) {
  const [options, setOptions] = useState<VisitOptions | null>(null);
  const [loadError, setLoadError] = useState("");
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [form, setForm] = useState<Omit<NewVisit, "slotStart">>({ address: "", postalCode: "", locality: "", phone: "", notes: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    visitOptions(vehicleId)
      .then((o) => {
        if (!alive) return;
        setOptions(o);
        setDay(o.days[0]?.date ?? null);
        // Morada da instalação e telefone já conhecidos: o cliente só confirma ou corrige.
        setForm((f) => ({ ...f, ...o.defaults }));
      })
      .catch((err) => { if (alive) setLoadError(err instanceof Error ? err.message : "Não foi possível carregar as vagas."); });
    return () => { alive = false; };
  }, [vehicleId]);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const current = options?.days.find((d) => d.date === day) ?? null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!slot) { setError("Escolha o dia e a hora."); return; }
    setBusy(true);
    setError("");
    try {
      const r = await requestTechnicianVisit(vehicleId, { ...form, notes: form.notes?.trim() || undefined, slotStart: slot });
      toast.success(`Pedido ${r.number} enviado. A SentriX vai confirmar a visita.`);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível enviar o pedido.");
      setBusy(false);
    }
  }

  return (
    <Dialog title="Marcar visita do técnico" onClose={onClose} busy={busy}>
      <form className="cc-dialog-body" onSubmit={submit}>
        <p className="cc-dialog-lead">
          Um técnico da SentriX verifica o dispositivo no local. Problema: <strong>{problems.join("; ")}</strong>.
        </p>

        <fieldset className="bk-step">
          <legend>Dia e hora</legend>
          {!options && !loadError && <Skeleton count={2} label="A procurar vagas…" />}
          {loadError && <div className="cc-dialog-error" role="alert"><p>{loadError}</p></div>}
          {options && options.days.length === 0 && <p className="cc-muted">De momento não há vagas nas próximas 3 semanas. Tente mais tarde ou contacte a SentriX.</p>}
          {options && options.days.length > 0 && (
            <>
              <div className="bk-days" role="radiogroup" aria-label="Dia">
                {options.days.map((d) => (
                  <button key={d.date} type="button" role="radio" aria-checked={day === d.date}
                    className={`bk-chip${day === d.date ? " bk-chip-on" : ""}`} onClick={() => { setDay(d.date); setSlot(null); }}>
                    {DAY_LABEL.format(new Date(d.slots[0].start))}
                  </button>
                ))}
              </div>
              {current && (
                <div className="bk-slots" role="radiogroup" aria-label="Hora">
                  {current.slots.map((s) => (
                    <button key={s.start} type="button" role="radio" aria-checked={slot === s.start}
                      className={`bk-chip bk-slot${slot === s.start ? " bk-chip-on" : ""}`} onClick={() => setSlot(s.start)}>
                      {HOUR.format(new Date(s.start))}–{HOUR.format(new Date(s.end))}
                    </button>
                  ))}
                </div>
              )}
              <p className="cc-field-help">O técnico chega dentro do intervalo escolhido.</p>
            </>
          )}
        </fieldset>

        <fieldset className="bk-step">
          <legend>Onde está o carro</legend>
          <label className="cc-field"><span>Morada</span><input value={form.address} onChange={set("address")} required maxLength={160} autoComplete="street-address" /></label>
          <div className="cc-field-grid">
            <label className="cc-field"><span>Código postal</span><input value={form.postalCode} onChange={set("postalCode")} required maxLength={8} placeholder="0000-000" inputMode="numeric" autoComplete="postal-code" /></label>
            <label className="cc-field"><span>Localidade</span><input value={form.locality} onChange={set("locality")} required maxLength={60} autoComplete="address-level2" /></label>
          </div>
          <label className="cc-field"><span>Telefone para o técnico ligar</span><input type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set("phone")} required maxLength={20} placeholder="+351 912 345 678" /></label>
          <label className="cc-field">
            <span>Notas <em>(opcional)</em></span>
            <textarea className="dc-visit-notes" rows={2} maxLength={500} value={form.notes ?? ""} onChange={set("notes")} placeholder="Ex.: o carro fica na garagem do prédio, piso -1." />
          </label>
        </fieldset>

        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className="cc-primary-button" disabled={busy || !slot}>{busy ? "A enviar..." : "Pedir visita"}</button>
        </div>
      </form>
    </Dialog>
  );
}
