import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  HOUR, bookingSlots, cancelBooking, createBooking, describeSlot, listBookings, removeBooking, technicianPhotoUrl,
  euros, uploadPaymentProof, type BookingPrices,
  type Booking, type BookingDay, type NewBooking,
} from "../../services/bookings";
import Icon from "../common/Icon";
import "../control-center/control-center.css";
import PaymentProof from "./PaymentProof";
import BookingCalendar from "./BookingCalendar";
import InstallXray from "./InstallXray";
import DrawnCheck from "../common/DrawnCheck";
import SwipeRow from "../common/SwipeRow";
import type { XrayVehicle } from "../common/XrayCar";
import "./booking.css";
import Skeleton from "../common/Skeleton";
import { toast } from "../../lib/toast";

// F7 — o cliente marca a instalação sem sair de casa: escolhe o dia e a hora, indica o carro e a morada, e paga
// ao técnico no dia. A SentriX confirma a marcação e o técnico (com foto); tudo fica aqui e por email.

function statusOf(b: Booking): { label: string; tone: "info" | "ok" | "warn" | "idle" } {
  if (b.status === "REQUESTED") return { label: "À espera de confirmação", tone: "info" };
  if (b.status === "DECLINED") return { label: "Não foi possível marcar", tone: "warn" };
  if (b.status === "CANCELLED") return { label: "Cancelado", tone: "idle" };
  switch (b.installation?.status) {
    case "IN_PROGRESS": return { label: "Instalação em curso", tone: "info" };
    case "COMPLETED": return { label: "Instalado", tone: "ok" };
    case "CANCELLED": return { label: "Instalação cancelada", tone: "warn" };
    default: return { label: "Marcada", tone: "ok" };
  }
}

function TechnicianPhoto({ booking }: { booking: Booking }) {
  const [url, setUrl] = useState<string | null>(null);
  const has = booking.status === "CONFIRMED" && Boolean(booking.installation?.technicianHasPhoto);
  useEffect(() => {
    let alive = true;
    if (!has) return;
    void technicianPhotoUrl(booking.id).then((u) => {
      if (!alive) { if (u) URL.revokeObjectURL(u); return; }
      setUrl(u);
    });
    return () => { alive = false; setUrl((old) => { if (old) URL.revokeObjectURL(old); return null; }); };
  }, [booking.id, has]);
  if (url) return <img className="bk-tech-photo" src={url} alt={`Fotografia de ${booking.installation?.technicianFirstName ?? "técnico"}`} />;
  return <span className="bk-tech-photo bk-tech-initial" aria-hidden="true"><Icon name="wrench" size={18} /></span>;
}

function BookingCard({ booking, onChanged }: { booking: Booking; onChanged: () => void }) {
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const st = statusOf(booking);
  const inst = booking.installation;
  const when = describeSlot(inst?.scheduledStart ?? booking.slotStart, inst?.scheduledStart ? inst.scheduledEnd : booking.slotEnd);

  async function cancel() {
    setBusy(true);
    setError("");
    try {
      await cancelBooking(booking.id);
      toast.success(`Pedido ${booking.number} cancelado.`);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível cancelar.");
      setBusy(false);
    }
  }

  async function remove(): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      await removeBooking(booking.id);
      toast.success(`Pedido ${booking.number} eliminado da lista.`);
      onChanged();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível eliminar.");
      setBusy(false);
      return false;
    }
  }

  const card = (
    <div className={`bk-card bk-tone-${st.tone}`}>
      <div className="bk-card-head">
        <strong className="bk-when">{when}</strong>
        <span className={`bk-status bk-status-${st.tone}`}>{st.label}</span>
      </div>
      <p className="bk-line">{booking.plate} · {booking.brand} {booking.model}</p>
      <p className="bk-line bk-faint">{booking.address}, {booking.postalCode} {booking.locality}</p>

      {booking.status === "CONFIRMED" && inst?.technicianFirstName && inst.status !== "CANCELLED" && (
        <div className="bk-tech">
          <TechnicianPhoto booking={booking} />
          <p><span className="bk-faint">Técnico</span><strong>{inst.technicianFirstName}</strong></p>
        </div>
      )}
      {booking.status === "REQUESTED" && (
        <p className="bk-line bk-faint">A equipa SentriX vai confirmar a marcação e o técnico. Recebe um email quando estiver confirmada.</p>
      )}
      {booking.status === "DECLINED" && booking.declineReason && <p className="bk-line"><span className="bk-faint">Motivo:</span> {booking.declineReason}</p>}
      {inst?.status === "CANCELLED" && <p className="bk-line bk-faint">A instalação foi cancelada. Para remarcar, faça um novo pedido ou contacte a SentriX.</p>}
      {(booking.status === "REQUESTED" || (booking.status === "CONFIRMED" && inst?.status !== "COMPLETED" && inst?.status !== "CANCELLED")) && (
        <p className="bk-line bk-faint">
          {booking.status === "REQUESTED" && booking.quotedCents ? `${euros(booking.quotedCents)}, IVA incluído. ` : ""}{booking.quotedAnnualCents ? `1.º ano incluído, depois ${euros(booking.quotedAnnualCents)} por ano. ` : ""}Pagamento no dia da instalação, por MB WAY, Multibanco ou transferência bancária.
        </p>
      )}
      <PaymentProof order={booking.order} upload={(file, method) => uploadPaymentProof(booking.id, file, method)} onChanged={onChanged} />
      <p className="bk-ref">{booking.number}{inst ? ` · ${inst.number}` : ""}</p>

      {booking.status === "REQUESTED" && !confirmCancel && (
        <button type="button" className="cc-button bk-cancel" onClick={() => setConfirmCancel(true)}>Cancelar pedido</button>
      )}
      {confirmCancel && (
        <div className="bk-confirm" role="group" aria-label="Confirmar cancelamento">
          <p>Cancelar o pedido {booking.number}?</p>
          <div className="bk-actions">
            <button type="button" className="cc-button" onClick={() => setConfirmCancel(false)} disabled={busy}>Não</button>
            <button type="button" className="cc-primary-button bk-danger" onClick={() => void cancel()} disabled={busy}>{busy ? "A cancelar..." : "Sim, cancelar"}</button>
          </div>
        </div>
      )}
      {booking.canRemove && !confirmRemove && (
        <button type="button" className="cc-button bk-cancel" onClick={() => setConfirmRemove(true)}>Eliminar</button>
      )}
      {confirmRemove && (
        <div className="bk-confirm" role="group" aria-label="Confirmar eliminação">
          <p>Eliminar o pedido {booking.number} da sua lista?</p>
          <div className="bk-actions">
            <button type="button" className="cc-button" onClick={() => setConfirmRemove(false)} disabled={busy}>Não</button>
            <button type="button" className="cc-primary-button bk-danger" onClick={() => void remove()} disabled={busy}>{busy ? "A eliminar..." : "Sim, eliminar"}</button>
          </div>
        </div>
      )}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
    </div>
  );
  // Só os pedidos terminados se podem eliminar da lista: esses arrastam-se para o lado.
  return (
    <li>
      {booking.canRemove
        ? <SwipeRow action={{ label: "Eliminar", doneLabel: "Pedido eliminado", icon: "trash", tone: "danger", run: remove }} disabled={busy || confirmRemove}>{card}</SwipeRow>
        : card}
    </li>
  );
}

const EMPTY: Omit<NewBooking, "slotStart"> = { plate: "", brand: "", model: "", address: "", postalCode: "", locality: "", phone: "", notes: "" };

function BookingForm({ onDone, onCancel, onCar }: { onDone: (number: string) => void; onCancel: () => void; onCar: (car: XrayVehicle) => void }) {
  const [days, setDays] = useState<BookingDay[] | null>(null);
  // Falhar a carregar não é o mesmo que não haver vagas.
  const [loadFailed, setLoadFailed] = useState(false);
  const [prices, setPrices] = useState<BookingPrices | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadSlots = useCallback(async () => {
    setLoadFailed(false);
    try {
      const { days: list, prices: table } = await bookingSlots();
      setDays(list);
      setPrices(table);
      setDay((d) => (d && list.some((x) => x.date === d) ? d : list[0]?.date ?? null));
    } catch {
      setDays(null);
      setLoadFailed(true);
    }
  }, []);
  useEffect(() => { void loadSlots(); }, [loadSlots]);

  // O carro desenhado em cima acompanha a marca e o modelo escritos.
  useEffect(() => { onCar({ brand: form.brand.trim(), model: form.model.trim() }); }, [form.brand, form.model, onCar]);

  const set = (key: keyof typeof EMPTY) => (event: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: event.target.value }));
  const current = days?.find((d) => d.date === day) ?? null;
  const total = prices ? prices.deviceCents + prices.installationCents : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!slot) { setError("Escolha o dia e a hora."); return; }
    setBusy(true);
    setError("");
    try {
      const r = await createBooking({ ...form, notes: form.notes?.trim() || undefined, slotStart: slot, totalCents: total ?? undefined, annualCents: prices?.annualCents ?? undefined });
      onDone(r.number);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível fazer o pedido.");
      setBusy(false);
      // A vaga pode ter acabado entretanto: volta a carregar.
      void loadSlots();
      setSlot(null);
    }
  }

  return (
    <form className="bk-form" onSubmit={submit}>
      <fieldset className="bk-step">
        <legend>1 · Dia e hora</legend>
        {days === null && !loadFailed && <Skeleton count={2} label="A procurar vagas…" />}
        {loadFailed && (
          <div className="cc-dialog-error bk-load-error" role="alert">
            <p>Não foi possível carregar as vagas.</p>
            <button type="button" className="cc-button" onClick={() => void loadSlots()}>Tentar de novo</button>
          </div>
        )}
        {days && days.length === 0 && (
          <p className="cc-muted">De momento não há vagas nas próximas 3 semanas. Tente mais tarde ou contacte a SentriX.</p>
        )}
        {days && days.length > 0 && (
          <>
            <BookingCalendar days={days} selected={day} onSelect={(date) => { setDay(date); setSlot(null); }} />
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
            <p className="cc-field-help">O técnico chega dentro do intervalo escolhido. A instalação demora cerca de 1 hora.</p>
          </>
        )}
      </fieldset>

      <fieldset className="bk-step">
        <legend>2 · O carro</legend>
        <div className="cc-field-grid">
          <label className="cc-field"><span>Matrícula</span><input value={form.plate} onChange={set("plate")} required maxLength={16} placeholder="AA-00-AA" autoCapitalize="characters" /></label>
          <label className="cc-field"><span>Marca</span><input value={form.brand} onChange={set("brand")} required maxLength={40} placeholder="Ex.: Seat" /></label>
          <label className="cc-field"><span>Modelo</span><input value={form.model} onChange={set("model")} required maxLength={60} placeholder="Ex.: Ibiza" /></label>
        </div>
      </fieldset>

      <fieldset className="bk-step">
        <legend>3 · Onde</legend>
        <div className="cc-field-grid">
          <label className="cc-field bk-wide"><span>Morada</span><input value={form.address} onChange={set("address")} required minLength={5} maxLength={160} autoComplete="street-address" placeholder="Rua e número" /></label>
          <label className="cc-field"><span>Código postal</span><input value={form.postalCode} onChange={set("postalCode")} required pattern="\d{4}-\d{3}" maxLength={8} inputMode="numeric" autoComplete="postal-code" placeholder="0000-000" /></label>
          <label className="cc-field"><span>Localidade</span><input value={form.locality} onChange={set("locality")} required maxLength={60} autoComplete="address-level2" /></label>
          <label className="cc-field"><span>Telefone</span><input value={form.phone} onChange={set("phone")} required type="tel" maxLength={20} autoComplete="tel" placeholder="912 345 678" /></label>
          <label className="cc-field bk-wide"><span>Notas para o técnico <em>(opcional)</em></span><input value={form.notes} onChange={set("notes")} maxLength={500} placeholder="Ex.: garagem no -1, tocar no 2.º esquerdo" /></label>
        </div>
      </fieldset>

      <div className="bk-pay">
        <Icon name="info" size={18} />
        <p>
          {prices && total !== null && <><strong>Total: {euros(total)}</strong>, IVA incluído (dispositivo {euros(prices.deviceCents)} + instalação {euros(prices.installationCents)}).<br /></>}
          {prices?.annualCents && <><strong>1.º ano de serviço incluído.</strong> Depois, {euros(prices.annualCents)} por ano, sem débito automático: renova só se quiser. Sem renovar, perde o histórico e os relatórios novos; a localização atual, o alerta de roubo e o SOS continuam.<br /></>}
          <strong>Pagamento no dia da instalação</strong>, depois de o dispositivo ficar a funcionar, por MB WAY, Multibanco ou transferência bancária. Envia o comprovativo aqui e a SentriX confirma o pagamento.
        </p>
      </div>

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      <div className="bk-actions">
        <button type="button" className="cc-button" onClick={onCancel} disabled={busy}>Voltar</button>
        <button type="submit" className="cc-primary-button" disabled={busy || !slot}>{busy ? "A enviar..." : "Pedir marcação"}</button>
      </div>
    </form>
  );
}

export default function BookingPanel({ vehicle }: { vehicle?: XrayVehicle }) {
  const [car, setCar] = useState<XrayVehicle>({});
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [mode, setMode] = useState<"list" | "new">("list");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const list = await listBookings();
      setBookings(list);
      setError("");
      return list;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível carregar as marcações.");
      return null;
    }
  }, []);
  useEffect(() => {
    void load().then((list) => { if (list && list.length === 0) setMode("new"); });
  }, [load]);

  if (mode === "new") {
    return (
      <div className="bk-panel">
        <p className="bk-intro">Um técnico vai ter consigo à hora marcada.</p>
        <InstallXray vehicle={car.brand && car.model ? car : vehicle} />
        <BookingForm
          onCar={setCar}
          onCancel={() => setMode("list")}
          onDone={(number) => { toast.success(`Pedido ${number} enviado. Enviámos-lhe um email com os detalhes.`); setMode("list"); void load(); }}
        />
      </div>
    );
  }

  return (
    <div className="bk-panel">
      {notice && <div className="bk-notice" role="status"><DrawnCheck size={22} /><p>{notice}</p></div>}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {!bookings && !error && <Skeleton variant="card" count={2} label="A carregar as marcações…" />}
      {bookings && bookings.length === 0 && <p className="cc-muted">Ainda não tem marcações.</p>}
      {bookings && bookings.length > 0 && (
        <ul className="bk-list">
          {bookings.map((b) => <BookingCard key={b.id} booking={b} onChanged={() => { setNotice(""); void load(); }} />)}
        </ul>
      )}
      <button type="button" className="cc-primary-button bk-new" onClick={() => { setNotice(""); setMode("new"); }}>Marcar instalação</button>
    </div>
  );
}
