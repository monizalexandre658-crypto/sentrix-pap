import { useCallback, useEffect, useState, type FormEvent } from "react";
import { adminApi, formatDate, type BookingRequest, type InstallerSuggestion } from "../../services/admin";
import { ApiError } from "../../services/api";
import { navigate } from "../../lib/navigation";
import Icon from "../common/Icon";
import { serialFromInput } from "./InstallationsTab";
import StockDevicePicker from "./StockDevicePicker";
import { toast } from "../../lib/toast";

// F7 — pedidos de marcação feitos pelos clientes na app. Confirmar cria a tarefa de instalação com o dispositivo
// (série ou QR da caixa) e o técnico, com os dados do pedido; o técnico e o cliente recebem o email. Recusar pede
// um motivo, que o cliente vê na app e por email.
const TZ = "Europe/Lisbon";
const DAY = new Intl.DateTimeFormat("pt-PT", { weekday: "long", day: "numeric", month: "long", timeZone: TZ });
const HOUR = new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
const MATCH: Record<InstallerSuggestion["match"], string> = { LOCALITY: "mesma localidade", ZONE: "mesma zona postal", OTHER: "outra zona" };

function when(b: BookingRequest) {
  const s = new Date(b.slotStart);
  return `${DAY.format(s)}, ${HOUR.format(s)}–${HOUR.format(new Date(b.slotEnd))}`;
}

function ConfirmForm({ booking, onClose }: { booking: BookingRequest; onClose: () => void }) {
  const [serialInput, setSerialInput] = useState("");
  const [installers, setInstallers] = useState<InstallerSuggestion[] | null>(null);
  const [installerId, setInstallerId] = useState<number | null>(null);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void adminApi.installerSuggestions({ locality: booking.locality, postalCode: booking.postalCode, date: booking.slotStart })
      .then((list) => { if (alive) { setInstallers(list); setInstallerId(list[0]?.id ?? null); } })
      .catch(() => { if (alive) setInstallers([]); });
    return () => { alive = false; };
  }, [booking]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const serial = serialFromInput(serialInput);
    if (!serial) { setError("Escreva a série ou cole o conteúdo do QR da caixa."); return; }
    if (!installerId) { setError("Escolha o técnico."); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await adminApi.confirmBooking(booking.id, { serial, installerId, taskNotes: notes.trim() || undefined });
      toast.success(`Marcação ${booking.number} confirmada: tarefa ${r.installationNumber} criada.`);
      navigate(`/admin/instalacoes/${r.installationId}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível confirmar.");
      setBusy(false);
    }
  }

  return (
    <form className="adm-bk-form" onSubmit={submit}>
      <div className="adm-inst-grid">
        <StockDevicePicker value={serialInput} onPick={setSerialInput} autoPickFirst disabled={busy} />
        <label className="cc-field"><span>Dispositivo <em>(escolhido do stock, ou escreva a série / cole o QR da caixa)</em></span>
          <input value={serialInput} onChange={(e) => setSerialInput(e.target.value)} placeholder="SX-…" required /></label>
        <label className="cc-field"><span>Técnico <em>(os mais perto primeiro)</em></span>
          <select value={installerId ?? ""} onChange={(e) => setInstallerId(Number(e.target.value) || null)} required>
            {installers === null && <option value="">A carregar...</option>}
            {installers?.length === 0 && <option value="">Sem técnicos ativos</option>}
            {installers?.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}{i.locality ? ` — ${i.locality}` : ""} · {MATCH[i.match]} · {i.tasksThatDay} {i.tasksThatDay === 1 ? "tarefa" : "tarefas"} nesse dia
              </option>
            ))}
          </select>
        </label>
        <label className="cc-field adm-inst-wide"><span>Notas para o técnico <em>(opcional; as do cliente já seguem)</em></span>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></label>
      </div>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      <div className="cc-dialog-actions">
        <button type="button" className="cc-button" onClick={onClose} disabled={busy}>Voltar</button>
        <button type="submit" className="cc-primary-button" disabled={busy || !installerId}>{busy ? "A confirmar..." : "Confirmar e criar tarefa"}</button>
      </div>
    </form>
  );
}

function DeclineForm({ booking, onClose, onDone }: { booking: BookingRequest; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminApi.declineBooking(booking.id, reason);
      toast.success(`Pedido ${booking.number} recusado. O cliente foi avisado.`);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível recusar.");
      setBusy(false);
    }
  }

  return (
    <form className="adm-bk-form" onSubmit={submit}>
      <label className="cc-field"><span>Motivo <em>(o cliente vê-o na app e por email)</em></span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} required autoFocus
          placeholder="Ex.: sem técnico nessa zona nesse dia; escolha outro dia" /></label>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      <div className="cc-dialog-actions">
        <button type="button" className="cc-button" onClick={onClose} disabled={busy}>Voltar</button>
        <button type="submit" className="cc-primary-button adm-danger-button" disabled={busy || reason.trim().length < 3}>{busy ? "A recusar..." : "Recusar pedido"}</button>
      </div>
    </form>
  );
}

export default function BookingRequests() {
  const [items, setItems] = useState<BookingRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ id: number; action: "confirm" | "decline" } | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await adminApi.bookings("REQUESTED")).items);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar os pedidos de marcação.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (error) return <div className="cc-dialog-error" role="alert"><p>{error}</p></div>;
  if (!items || items.length === 0) return null;

  return (
    <section className="adm-panel adm-bk" aria-label="Pedidos de marcação">
      <header className="adm-bk-head">
        <span className="adm-kicker">Pedidos de marcação · {items.length}</span>
        <span className="adm-sub">Feitos pelos clientes na app. Pagamento na instalação.</span>
      </header>
      <ol className="adm-bk-list">
        {items.map((b) => (
          <li key={b.id} className="adm-bk-item">
            <div className="adm-bk-main">
              <strong className="adm-bk-when">{when(b)}</strong>
              <span>{b.customerName} · {b.phone} · {b.customerEmail}</span>
              <span>{b.plate} · {b.brand} {b.model}</span>
              <span className="adm-sub">{b.address}, {b.postalCode} {b.locality}</span>
              {b.notes && <span className="adm-sub">Notas: {b.notes}</span>}
              <span className="adm-sub"><span className="adm-serial">{b.number}</span> · pedido {formatDate(b.createdAt)}</span>
            </div>
            {open?.id !== b.id && (
              <div className="adm-bk-actions">
                <button type="button" className="cc-primary-button" onClick={() => setOpen({ id: b.id, action: "confirm" })}>
                  <Icon name="check" size={16} /> Confirmar
                </button>
                <button type="button" className="cc-button" onClick={() => setOpen({ id: b.id, action: "decline" })}>Recusar</button>
              </div>
            )}
            {open?.id === b.id && open.action === "confirm" && <ConfirmForm booking={b} onClose={() => setOpen(null)} />}
            {open?.id === b.id && open.action === "decline" && (
              <DeclineForm booking={b} onClose={() => setOpen(null)} onDone={() => { setOpen(null); void load(); }} />
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
