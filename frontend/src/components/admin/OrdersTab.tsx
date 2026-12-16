import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { adminApi, formatDate, orderProofUrl, type NewOrder, type Order, type OrderItem, type Page, type AdminSubscription, type PaymentDetails, type PriceTable } from "../../services/admin";
import { ApiError } from "../../services/api";
import { navigate } from "../../lib/navigation";
import Icon from "../common/Icon";
import { ConfirmDialog, PinDialog, saveBase64Pdf } from "./AdminDialogs";
import Pager from "./Pager";
import { parseEuros } from "../../lib/money";
import Skeleton from "../common/Skeleton";
import { toast } from "../../lib/toast";

// Encomendas (Fase C do circuito sem papel). O SentriX não é um programa de faturação certificado pela AT:
// emite um comprovativo assinado "não serve de fatura" e guarda a referência da fatura emitida fora.

const EUR = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" });
const euros = (cents: number) => EUR.format(cents / 100);


// Estado do pagamento: paga só depois de a administração confirmar o dinheiro.
function payState(o: Order): { label: string; tone: "ok" | "warn" | "idle" } {
  if (o.paidAt) return { label: "Paga", tone: "ok" };
  if (o.cancelledAt) return { label: "Cancelada", tone: "idle" };
  return { label: o.paymentMethod ? "A confirmar" : "Por pagar", tone: "warn" };
}

// Preços usados nas marcações online. Mudar aqui não muda os pedidos já feitos.
function PricesPanel() {
  const ids = { device: useId(), installation: useId(), annual: useId() };
  const [table, setTable] = useState<PriceTable | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ device: "", installation: "", annual: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    adminApi.prices().then((t) => { if (alive) setTable(t); })
      .catch((err) => { if (alive) setError(err instanceof ApiError ? err.message : "Não foi possível carregar os preços."); });
    return () => { alive = false; };
  }, []);

  function edit() {
    const plain = (cents?: number | null) => (cents ? (cents / 100).toFixed(2).replace(".", ",") : "");
    setForm({ device: plain(table?.deviceCents), installation: plain(table?.installationCents), annual: plain(table?.annualCents) });
    setError(null);
    setOpen(true);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const deviceCents = parseEuros(form.device);
    const installationCents = parseEuros(form.installation);
    const annualCents = form.annual.trim() ? parseEuros(form.annual) : null;
    if (!deviceCents || !installationCents || (form.annual.trim() && !annualCents)) { setError("Confira os preços, por exemplo 149,90."); return; }
    setBusy(true);
    setError(null);
    try {
      setTable(await adminApi.setPrices({ deviceCents, installationCents, annualCents }));
      toast.success("Preços guardados.");
      setOpen(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível guardar os preços.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="adm-panel adm-task" aria-label="Preços das marcações">
      <span className="adm-kicker">Preços das marcações (IVA incluído)</span>
      {table === null && <p className="adm-sub">Sem preços definidos. Enquanto não os definir, não é possível confirmar marcações.</p>}
      {table && (
        <p className="adm-sub">Dispositivo <strong>{euros(table.deviceCents)}</strong> · Instalação <strong>{euros(table.installationCents)}</strong> · Anuidade <strong>{table.annualCents ? euros(table.annualCents) : "sem anuidade"}</strong> · alterados por {table.updatedByName} em {formatDate(table.updatedAt)}</p>
      )}
      {open ? (
        <form className="adm-inst-form" onSubmit={save}>
          <div className="adm-inst-grid">
            <label className="cc-field" htmlFor={ids.device}><span>Dispositivo</span>
              <input id={ids.device} value={form.device} onChange={(e) => setForm({ ...form, device: e.target.value })} inputMode="decimal" placeholder="0,00 €" required /></label>
            <label className="cc-field" htmlFor={ids.installation}><span>Instalação</span>
              <input id={ids.installation} value={form.installation} onChange={(e) => setForm({ ...form, installation: e.target.value })} inputMode="decimal" placeholder="0,00 €" required /></label>
            <label className="cc-field" htmlFor={ids.annual}><span>Anuidade <em>(a partir do 2.º ano; vazio = sem anuidade)</em></span>
              <input id={ids.annual} value={form.annual} onChange={(e) => setForm({ ...form, annual: e.target.value })} inputMode="decimal" placeholder="0,00 €" /></label>
          </div>
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => setOpen(false)} disabled={busy}>Voltar</button>
            <button type="submit" className="cc-primary-button" disabled={busy}>{busy ? "A guardar..." : "Guardar preços"}</button>
          </div>
        </form>
      ) : table !== undefined && (
        <div className="adm-task-actions"><button type="button" className="cc-button" onClick={edit}>{table ? "Alterar preços" : "Definir preços"}</button></div>
      )}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
    </section>
  );
}

// Para onde o cliente paga (IBAN e MB WAY). Mudar pede o PIN e fica na auditoria.
function PaymentDetailsPanel() {
  const ids = { iban: useId(), holder: useId(), mbway: useId() };
  const [details, setDetails] = useState<PaymentDetails | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ iban: "", ibanHolder: "", mbwayPhone: "" });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    adminApi.paymentDetails().then((d) => { if (alive) setDetails(d); })
      .catch((err) => { if (alive) setError(err instanceof ApiError ? err.message : "Não foi possível carregar os dados de pagamento."); });
    return () => { alive = false; };
  }, []);

  return (
    <section className="adm-panel adm-task" aria-label="Dados de pagamento">
      <span className="adm-kicker">Para onde o cliente paga</span>
      {details === null && <p className="adm-sub">Sem IBAN nem MB WAY. O cliente não vê para onde pagar.</p>}
      {details?.iban && <p className="adm-sub">IBAN <span className="adm-serial">{details.iban.replace(/(.{4})(?=.)/g, "$1 ")}</span> · {details.ibanHolder}</p>}
      {details?.mbwayPhone && <p className="adm-sub">MB WAY <span className="adm-serial">{details.mbwayPhone}</span></p>}
      {details !== undefined && (
        <div className="adm-task-actions"><button type="button" className="cc-button" onClick={() => {
          setForm({ iban: details?.iban ?? "", ibanHolder: details?.ibanHolder ?? "", mbwayPhone: details?.mbwayPhone ?? "" });
          setOpen(true);
        }}>{details ? "Alterar" : "Definir"}</button></div>
      )}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {open && (
        <PinDialog title="Dados de pagamento" confirmLabel="Guardar" onClose={() => setOpen(false)}
          lead={<p>Os clientes passam a pagar para aqui. Confira cada dígito. Deixe vazio o que não usar.</p>}
          onConfirm={async (pin) => { setDetails(await adminApi.setPaymentDetails({ ...form, pin })); setOpen(false); toast.success("Dados de pagamento guardados."); }}>
          <label className="cc-field" htmlFor={ids.iban}><span>IBAN</span>
            <input id={ids.iban} className="adm-mono-input" value={form.iban} onChange={(e) => setForm({ ...form, iban: e.target.value })} maxLength={42} autoComplete="off" spellCheck={false} /></label>
          <label className="cc-field" htmlFor={ids.holder}><span>Titular da conta</span>
            <input id={ids.holder} value={form.ibanHolder} onChange={(e) => setForm({ ...form, ibanHolder: e.target.value })} maxLength={80} autoComplete="off" /></label>
          <label className="cc-field" htmlFor={ids.mbway}><span>Número MB WAY <em>(opcional)</em></span>
            <input id={ids.mbway} value={form.mbwayPhone} onChange={(e) => setForm({ ...form, mbwayPhone: e.target.value })} inputMode="tel" maxLength={16} autoComplete="off" /></label>
        </PinDialog>
      )}
    </section>
  );
}

const SUB_STATE: Record<AdminSubscription["state"], { label: string; tone: "ok" | "info" | "warn" | "alert" }> = {
  ACTIVE: { label: "Em dia", tone: "ok" },
  RENEWING: { label: "A renovar", tone: "info" },
  GRACE: { label: "Em atraso", tone: "warn" },
  LIMITED: { label: "Limitada", tone: "alert" },
};

// Anuidades por fim de período: quem está em dia, a renovar ou em atraso. Sem nenhuma, não ocupa espaço.
function SubscriptionsPanel() {
  const [items, setItems] = useState<AdminSubscription[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    adminApi.subscriptions().then((list) => { if (alive) setItems(list); })
      .catch((err) => { if (alive) setError(err instanceof ApiError ? err.message : "Não foi possível carregar as anuidades."); });
    return () => { alive = false; };
  }, []);

  async function renew(id: number) {
    setBusy(id);
    try {
      const r = await adminApi.renewSubscription(id);
      toast.success(`Renovação ${r.orderNumber} aberta.`);
      navigate(`${BASE}/${r.orderId}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível abrir a renovação.");
      setBusy(null);
    }
  }

  if (!items.length && !error) return null;
  return (
    <section className="adm-panel adm-task" aria-label="Anuidades">
      <span className="adm-kicker">Anuidades · {items.length}</span>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      <ul className="adm-order-lines">
        {items.map((s) => (
          <li key={s.id} className="adm-sub-row">
            <span><strong>{s.plate}</strong> · {s.customerName}<br />
              <span className="adm-sub">paga até {formatDate(s.paidUntil)} · {euros(s.annualCents)}/ano{s.cancelled ? " · renovação cancelada" : ""}{s.order?.hasProof ? " · comprovativo enviado" : ""}</span></span>
            <span className="adm-task-actions">
              <span className={`adm-pill adm-pill-${SUB_STATE[s.state].tone}`}><span className="adm-dot" />{SUB_STATE[s.state].label}</span>
              {s.order
                ? <button type="button" className="cc-button" onClick={() => navigate(`${BASE}/${s.order!.id}`)}>Ver renovação</button>
                : s.state !== "ACTIVE" && <button type="button" className="cc-button" disabled={busy === s.id} onClick={() => void renew(s.id)}>Abrir renovação</button>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Pagamento de uma encomenda: comprovativo do cliente e confirmação da administração.
function PaymentPanel({ order, onChanged }: { order: Order; onChanged: () => Promise<void> }) {
  const [methods, setMethods] = useState<string[]>([]);
  const [method, setMethod] = useState(order.paymentMethod ?? "");
  const [confirming, setConfirming] = useState(false);
  const [proof, setProof] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = !order.paidAt && !order.cancelledAt;

  useEffect(() => { if (open) void adminApi.orders({ page: 1 }).then((r) => setMethods(r.paymentMethods)).catch(() => undefined); }, [open]);
  useEffect(() => () => { if (proof) URL.revokeObjectURL(proof); }, [proof]);

  async function showProof() {
    setError(null);
    const url = await orderProofUrl(order.id).catch(() => null);
    if (url) setProof(url); else setError("Não foi possível abrir o comprovativo.");
  }

  return (
    <section className="adm-panel adm-task">
      <span className="adm-kicker">Pagamento</span>
      {order.paidAt && <p>Pagamento confirmado em {formatDate(order.paidAt)}{order.paymentMethod ? `, por ${order.paymentMethod}` : ""}.</p>}
      {order.cancelledAt && !order.paidAt && <p className="adm-sub">Cancelada antes do pagamento.</p>}
      {order.paymentRecordedByName && <p className="adm-sub">{order.paymentRecordedByName} registou {order.paymentMethod} em {formatDate(order.paymentRecordedAt)}.</p>}
      {order.proof ? (
        <div className="adm-task-actions">
          <span className="adm-sub">Comprovativo do cliente, enviado em {formatDate(order.proof.uploadedAt)}</span>
          {!proof && <button type="button" className="cc-button" onClick={() => void showProof()}>Ver comprovativo</button>}
          {proof && order.proof.mime === "application/pdf" && <a className="cc-button" href={proof} download={`comprovativo-${order.number}.pdf`}>Guardar PDF</a>}
        </div>
      ) : open && <p className="adm-sub">O cliente ainda não enviou o comprovativo.</p>}
      {proof && order.proof && order.proof.mime !== "application/pdf" && <img className="adm-proof" src={proof} alt="Comprovativo de pagamento enviado pelo cliente" />}
      {open && (
        <div className="adm-lookup-row">
          <select className="adm-search" value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Meio de pagamento">
            <option value="">Meio de pagamento</option>
            {methods.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <button type="button" className="cc-primary-button" disabled={!method} onClick={() => setConfirming(true)}>Confirmar pagamento</button>
        </div>
      )}
      {confirming && (
        <ConfirmDialog title="Confirmar pagamento" confirmLabel="Sim, recebemos"
          lead={<><p>Confirma que <strong>{euros(order.totalCents)}</strong> de {order.customerName} já chegaram à conta ({method})?</p>
            {!order.proof && <p>O cliente ainda não enviou o comprovativo.</p>}
            <p>O cliente recebe o comprovativo da SentriX. Não se desfaz.</p></>}
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            const r = await adminApi.confirmOrderPayment(order.id, method);
            setConfirming(false);
            toast.success(r.email === "QUEUED" ? "Pagamento confirmado. O comprovativo segue por email." : r.email === "FAILED" ? "Pagamento confirmado, mas o email falhou. O comprovativo está em baixo." : "Pagamento confirmado.");
            await onChanged();
          }} />
      )}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
    </section>
  );
}

export default function OrdersTab({ detailId = null, isNew = false }: { detailId?: number | null; isNew?: boolean }) {
  if (isNew) return <NewOrderForm />;
  if (detailId) return <OrderDetail id={detailId} />;
  return <OrderList />;
}

const BASE = "/admin/encomendas";

function OrderList() {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<Order> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminApi.orders({ q, page }));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar as encomendas.");
    }
  }, [q, page]);
  useEffect(() => {
    const t = window.setTimeout(load, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [load, q]);

  return (
    <div className="adm-tab adm-incidents">
      <div className="adm-toolbar">
        <input className="adm-search" type="search" placeholder="Procurar por número, cliente ou fatura" value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Procurar encomendas" />
        <button type="button" className="cc-primary-button adm-toolbar-primary" onClick={() => navigate(`${BASE}/nova`)}>+ Nova encomenda</button>
      </div>
      <PricesPanel />
      <PaymentDetailsPanel />
      <SubscriptionsPanel />
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {data && data.items.length === 0 && (
        <div className="adm-allclear adm-panel"><Icon name="list" size={28} /><p>Ainda não há encomendas{q ? " com esta pesquisa" : ""}.</p></div>
      )}
      {data && data.items.length > 0 && (
        <ol className="adm-inc-list">
          {data.items.map((o) => (
            <li key={o.id}>
              <a href={`${BASE}/${o.id}`} className="adm-inc-card"
                onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(`${BASE}/${o.id}`); }}>
                <span className={`adm-badge-icon adm-tone-${payState(o).tone}`} aria-hidden="true"><Icon name="list" size={18} /></span>
                <span className="adm-inc-main">
                  <strong><span className="adm-serial">{o.number}</span> · {o.customerName}</strong>
                  <span className="adm-sub">{o.items.map((i) => `${i.quantity}× ${i.description}`).join(", ")}</span>
                </span>
                <span className="adm-inc-meta">
                  <span className={`adm-pill adm-pill-${payState(o).tone}`}><span className="adm-dot" />{payState(o).label}</span>
                </span>
                <span className="adm-inc-meta adm-inc-side">
                  <span>{euros(o.totalCents)}</span>
                  <span className="adm-sub">{o.invoiceReference ? `fatura ${o.invoiceReference}` : "fatura por registar"} · {formatDate(o.createdAt)}</span>
                </span>
              </a>
            </li>
          ))}
        </ol>
      )}
      {data && data.total > 0 && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} noun="encomendas" />}
    </div>
  );
}

interface ItemRow { description: string; quantity: string; price: string }

function NewOrderForm() {
  const ids = { email: useId(), name: useId(), phone: useId(), serials: useId(), method: useId(), notes: useId() };
  const [customer, setCustomer] = useState({ email: "", name: "", phone: "" });
  const [rows, setRows] = useState<ItemRow[]>([
    { description: "Dispositivo SentriX", quantity: "1", price: "" },
    { description: "Instalação", quantity: "1", price: "" },
  ]);
  const [serials, setSerials] = useState("");
  const [methods, setMethods] = useState<string[]>([]);
  const [method, setMethod] = useState("");
  const [paid, setPaid] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { void adminApi.orders({ page: 1 }).then((r) => setMethods(r.paymentMethods)).catch(() => undefined); }, []);

  const items: Array<OrderItem | null> = rows.map((r) => {
    const unitCents = parseEuros(r.price);
    const quantity = Number(r.quantity);
    return r.description.trim() && unitCents !== null && Number.isInteger(quantity) && quantity > 0
      ? { description: r.description.trim(), quantity, unitCents } : null;
  });
  const valid = items.every(Boolean) && items.length > 0;
  const total = valid ? (items as OrderItem[]).reduce((sum, i) => sum + i.quantity * i.unitCents, 0) : null;

  const setRow = (index: number, key: keyof ItemRow, value: string) =>
    setRows((list) => list.map((row, i) => (i === index ? { ...row, [key]: value } : row)));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) { setError("Confira os artigos: descrição, quantidade e preço."); return; }
    const body: NewOrder = {
      customerEmail: customer.email.trim() || undefined, customerName: customer.name.trim() || undefined, customerPhone: customer.phone.trim() || undefined,
      items: items as OrderItem[],
      deviceSerials: serials.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean),
      paymentMethod: method || undefined, paid, notes: notes.trim() || undefined,
    };
    setBusy(true);
    setError(null);
    try {
      const created = await adminApi.createOrder(body);
      navigate(`${BASE}/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível registar a encomenda.");
      setBusy(false);
    }
  }

  return (
    <div className="adm-tab adm-install">
      <button type="button" className="adm-linkish adm-back" onClick={() => navigate(BASE)}>← Encomendas</button>
      <h2 className="adm-task-title">Nova encomenda</h2>
      <p className="adm-sub">O cliente recebe um comprovativo assinado, que <strong>não serve de fatura</strong>. A fatura é emitida no programa de faturação certificado e a referência regista-se depois.</p>
      <form className="adm-panel adm-inst-form" onSubmit={submit}>
        <span className="adm-kicker">Cliente</span>
        <div className="adm-inst-grid">
          <label className="cc-field adm-inst-wide" htmlFor={ids.email}><span>Email da conta <em>(se tiver conta, recebe o comprovativo e fica em Documentos)</em></span>
            <input id={ids.email} type="email" value={customer.email} onChange={(e) => setCustomer({ ...customer, email: e.target.value })} maxLength={120} /></label>
          <label className="cc-field" htmlFor={ids.name}><span>Nome <em>(sem conta)</em></span>
            <input id={ids.name} value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} maxLength={80} /></label>
          <label className="cc-field" htmlFor={ids.phone}><span>Telefone</span>
            <input id={ids.phone} type="tel" value={customer.phone} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} maxLength={20} /></label>
        </div>

        <span className="adm-kicker">Artigos</span>
        <div className="adm-order-items">
          {rows.map((row, index) => (
            <div key={index} className="adm-order-row">
              <input aria-label={`Descrição do artigo ${index + 1}`} value={row.description} onChange={(e) => setRow(index, "description", e.target.value)} maxLength={120} placeholder="Descrição" />
              <input aria-label={`Quantidade do artigo ${index + 1}`} value={row.quantity} onChange={(e) => setRow(index, "quantity", e.target.value.replace(/\D/g, ""))} inputMode="numeric" maxLength={2} />
              <input aria-label={`Preço unitário do artigo ${index + 1} em euros`} value={row.price} onChange={(e) => setRow(index, "price", e.target.value)} inputMode="decimal" placeholder="0,00 €" />
              <button type="button" className="adm-action" onClick={() => setRows((list) => list.filter((_, i) => i !== index))} disabled={rows.length === 1} aria-label={`Tirar o artigo ${index + 1}`}>×</button>
            </div>
          ))}
          <div className="adm-order-foot">
            <button type="button" className="adm-linkish" onClick={() => setRows((list) => [...list, { description: "", quantity: "1", price: "" }])} disabled={rows.length >= 10}>+ Artigo</button>
            <strong>Total: {total !== null ? euros(total) : "—"}</strong>
          </div>
        </div>

        <span className="adm-kicker">Dispositivos e pagamento</span>
        <div className="adm-inst-grid">
          <label className="cc-field adm-inst-wide" htmlFor={ids.serials}><span>Séries dos dispositivos <em>(separadas por vírgula; opcional)</em></span>
            <input id={ids.serials} className="adm-mono-input" value={serials} onChange={(e) => setSerials(e.target.value)} placeholder="SX-…" /></label>
          <label className="cc-field" htmlFor={ids.method}><span>Meio de pagamento</span>
            <select id={ids.method} value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="">—</option>
              {methods.map((m) => <option key={m} value={m}>{m}</option>)}
            </select></label>
          <label className="adm-order-paid"><input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} /> Já está paga</label>
          <label className="cc-field adm-inst-wide" htmlFor={ids.notes}><span>Notas <em>(opcional)</em></span>
            <textarea id={ids.notes} className="adm-textarea" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></label>
        </div>

        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <button type="submit" className="cc-primary-button" disabled={busy}>{busy ? "A registar..." : "Registar e enviar comprovativo"}</button>
      </form>
    </div>
  );
}

// Cancelar (por pagar) e eliminar da lista (canceladas, sem fatura).
function OrderActions({ order, onChanged }: { order: Order; onChanged: () => Promise<void> }) {
  const reasonId = useId();
  const [open, setOpen] = useState<"cancel" | "delete" | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (order.paidAt) return null;

  async function cancel(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminApi.cancelOrder(order.id, reason.trim());
      toast.success(`Encomenda ${order.number} cancelada.`);
      setOpen(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível cancelar a encomenda.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="adm-panel adm-task">
      <span className="adm-kicker">{order.cancelledAt ? "Encomenda cancelada" : "Cancelar encomenda"}</span>
      {order.cancelledAt ? (
        <>
          <p className="adm-sub">{order.cancelReason ? `${order.cancelReason} · ${order.cancelledByName}, ${formatDate(order.cancelledAt)}` : `Cancelada com a instalação em ${formatDate(order.cancelledAt)}.`}</p>
          {order.invoiceReference
            ? <p className="adm-sub">Tem fatura, por isso fica no histórico. Emita a nota de crédito no programa de faturação.</p>
            : <div className="adm-task-actions"><button type="button" className="cc-button" onClick={() => setOpen("delete")}>Eliminar encomenda</button></div>}
        </>
      ) : open === "cancel" ? (
        <form className="adm-inst-form" onSubmit={cancel}>
          <label className="cc-field" htmlFor={reasonId}><span>Motivo</span>
            <input id={reasonId} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} required autoFocus placeholder="Ex.: o cliente desistiu" /></label>
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => setOpen(null)} disabled={busy}>Voltar</button>
            <button type="submit" className="cc-primary-button adm-danger-button" disabled={busy || reason.trim().length < 3}>{busy ? "A cancelar..." : "Cancelar encomenda"}</button>
          </div>
        </form>
      ) : (
        <>
          <p className="adm-sub">O comprovativo já emitido deixa de ser válido.</p>
          <div className="adm-task-actions"><button type="button" className="cc-button" onClick={() => setOpen("cancel")}>Cancelar encomenda</button></div>
        </>
      )}
      {open === "delete" && (
        <ConfirmDialog title="Eliminar encomenda" confirmLabel="Eliminar"
          lead={<p><strong>{order.number}</strong> sai da lista. O registo continua guardado e a ação fica na auditoria.</p>}
          onClose={() => setOpen(null)} onConfirm={async () => { await adminApi.deleteOrder(order.id); toast.success(`Encomenda ${order.number} eliminada.`); navigate(BASE); }} />
      )}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
    </section>
  );
}

function OrderDetail({ id }: { id: number }) {
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setOrder(await adminApi.order(id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar a encomenda.");
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  async function saveReference(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await adminApi.setInvoiceReference(id, reference.trim());
      toast.success("Referência da fatura guardada.");
      setReference("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível guardar a referência.");
    } finally {
      setBusy(false);
    }
  }

  async function receiptPdf() {
    try {
      const { filename, pdf } = await adminApi.orderReceipt(id);
      saveBase64Pdf(pdf, filename);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível gerar o comprovativo.");
    }
  }

  const back = <button type="button" className="adm-linkish adm-back" onClick={() => navigate(BASE)}>← Encomendas</button>;
  if (!order) return <div className="adm-tab">{back}{error ? <div className="adm-empty">{error}</div> : <Skeleton variant="block" label="A carregar…" />}</div>;

  return (
    <div className="adm-tab adm-install">
      {back}
      <header className="adm-panel adm-device-head">
        <div>
          <span className="adm-kicker">Encomenda</span>
          <h2 className="adm-inc-title"><span className="adm-serial">{order.number}</span></h2>
          <span className="adm-sub">{order.customerName}{order.hasAccount ? " · tem conta SentriX" : ""}{order.customerEmail ? ` · ${order.customerEmail}` : ""}{order.customerPhone ? ` · ${order.customerPhone}` : ""}</span>
          <span className="adm-sub">Registada por {order.createdByName} em {formatDate(order.createdAt)}</span>
        </div>
        <span className={`adm-pill adm-pill-${payState(order).tone}`}><span className="adm-dot" />{payState(order).label}{order.paidAt && order.paymentMethod ? ` (${order.paymentMethod})` : ""}</span>
      </header>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      <section className="adm-panel">
        <span className="adm-kicker">Artigos</span>
        <ul className="adm-order-lines">
          {order.items.map((i, index) => <li key={index}><span>{i.quantity}× {i.description}</span><span>{euros(i.quantity * i.unitCents)}</span></li>)}
          <li className="adm-order-total"><span>Total</span><span>{euros(order.totalCents)}</span></li>
        </ul>
        {order.deviceSerials.length > 0 && <p className="adm-sub">Dispositivos: <span className="adm-serial">{order.deviceSerials.join(", ")}</span></p>}
        {order.notes && <p className="adm-sub">Notas: {order.notes}</p>}
      </section>

      <PaymentPanel order={order} onChanged={load} />

      <section className="adm-panel adm-task">
        <span className="adm-kicker">Comprovativo (não serve de fatura)</span>
        {order.receipt ? (
          <div className="adm-task-actions">
            <span className="adm-serial">{order.receipt.number}</span>
            <button type="button" className="cc-button" onClick={() => void receiptPdf()}>PDF</button>
            <a className="cc-button" href={`/documento/${order.receipt.token}`} target="_blank" rel="noreferrer">Verificar</a>
          </div>
        ) : <p className="adm-muted">Sai quando o pagamento for confirmado.</p>}
      </section>

      <section className="adm-panel adm-task">
        <span className="adm-kicker">Fatura</span>
        {order.invoiceReference ? (
          <p>Fatura <strong>{order.invoiceReference}</strong>, registada em {formatDate(order.invoiceIssuedAt)}.</p>
        ) : (
          <p className="adm-sub">Emita a fatura no programa de faturação certificado (ou no Portal das Finanças) e registe aqui a referência.</p>
        )}
        <form className="adm-lookup-row" onSubmit={saveReference}>
          <input className="adm-search" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60}
            placeholder={order.invoiceReference ? "Corrigir a referência" : "Ex.: FT 2026/123"} aria-label="Referência da fatura" />
          <button type="submit" className="cc-primary-button" disabled={busy || reference.trim().length < 3}>Guardar</button>
        </form>
      </section>

      <OrderActions order={order} onChanged={load} />
    </div>
  );
}
