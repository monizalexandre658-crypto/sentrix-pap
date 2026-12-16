import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  formatDate, timeAgo,
  type ChecklistKey, type DeviceLookup, type Installation, type InstallationsApi, type InstallationStatus, type Page,
} from "../../services/admin";
import { ApiError } from "../../services/api";
import { parseClaimPayload } from "../../lib/claimPayload";
import { navigate } from "../../lib/navigation";
import Icon from "../common/Icon";
import { ConfirmDialog, saveBase64Pdf } from "./AdminDialogs";
import CustomerSignatureDialog from "./CustomerSignatureDialog";
import DiagnosticChecks, { StatusPill } from "./DiagnosticChecks";
import Pager from "./Pager";
import InstallationTaskForm from "./InstallationTaskForm";
import InstallationTaskPanel from "./InstallationTaskPanel";
import BookingRequests from "./BookingRequests";
import Skeleton from "../common/Skeleton";
import { toast } from "../../lib/toast";

// Instalações (F6): lista, nova instalação (verificar o dispositivo + dados do carro) e o assistente
// (montagem → teste final → concluir → certificado). O instalador só vê as suas.

// Aceita a série escrita à mão ou o conteúdo do QR da caixa (ver lib/claimPayload).
// Do QR só se aproveita a série: o código de associação é descartado e nunca é enviado.
export function serialFromInput(raw: string): string {
  const text = raw.trim();
  if (/^sentrix:/i.test(text)) return parseClaimPayload(text)?.serial ?? "";
  return text.toUpperCase();
}

const STATUS: Record<InstallationStatus, { label: string; cls: string }> = {
  ASSIGNED: { label: "Atribuída", cls: "adm-pill-info" },
  ACCEPTED: { label: "Aceite", cls: "adm-pill-info" },
  IN_PROGRESS: { label: "Em curso", cls: "adm-pill-warn" },
  COMPLETED: { label: "Concluída", cls: "adm-pill-ok" },
  CANCELLED: { label: "Cancelada", cls: "adm-pill-idle" },
};

const CHECKLIST: Array<{ key: ChecklistKey; label: string; hint: string }> = [
  { key: "power", label: "Alimentação ligada", hint: "12/24 V permanente e massa ao chassis, com fusível." },
  { key: "gnssAntenna", label: "Antena GNSS", hint: "Com vista para o céu (por baixo do tablier ou do vidro)." },
  { key: "lteAntenna", label: "Antena LTE", hint: "Ligada e afastada de metal." },
  { key: "tamper", label: "Interruptor de abertura da caixa", hint: "Montado e a fechar com a tampa." },
  { key: "fixing", label: "Fixação", hint: "Dispositivo fixo e escondido, sem cabos soltos." },
];

// - Área do instalador (/instalador): faz as instalações, só vê as suas.
// - Administração (/admin/instalacoes, readOnly): acompanha todas — ver, cancelar e certificado.
interface Ctx { api: InstallationsApi; base: string; readOnly: boolean }

export default function InstallationsTab({ detailId = null, isNew = false, isNewTask = false, api, base, readOnly = false }: {
  detailId?: number | null; isNew?: boolean; isNewTask?: boolean; api: InstallationsApi; base: string; readOnly?: boolean;
}) {
  const ctx: Ctx = { api, base, readOnly };
  if (isNew && !readOnly) return <NewInstallation ctx={ctx} />;
  // Só a administração cria tarefas (o instalador recebe-as).
  if (isNewTask && readOnly && api.assignInstallation) return <InstallationTaskForm base={base} />;
  if (detailId) return <InstallationWizard id={detailId} ctx={ctx} />;
  return <InstallationList ctx={ctx} />;
}

function InstallationList({ ctx }: { ctx: Ctx }) {
  const { api, base, readOnly } = ctx;
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<Installation> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.installations({ status: status || undefined, q, page }));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar as instalações.");
    }
  }, [api, status, q, page]);
  useEffect(() => {
    const t = window.setTimeout(load, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [load, q]);

  return (
    <div className="adm-tab adm-incidents">
      <div className="adm-toolbar">
        <div className="adm-chipbar" role="tablist" aria-label="Estado">
          {(readOnly
            ? [["", "Todas"], ["TASKS", "Por começar"], ["DECLINED", "Recusadas"], ["IN_PROGRESS", "Em curso"], ["COMPLETED", "Concluídas"], ["CANCELLED", "Canceladas"]]
            : [["", "Todas"], ["TASKS", "Atribuídas"], ["IN_PROGRESS", "Em curso"], ["COMPLETED", "Concluídas"], ["CANCELLED", "Canceladas"]]
          ).map(([id, label]) => (
            <button key={id || "all"} type="button" role="tab" aria-selected={status === id} className={`adm-chipbtn${status === id ? " adm-chipbtn-active" : ""}`}
              onClick={() => { setStatus(id); setPage(1); }}>{label}</button>
          ))}
        </div>
        <input className="adm-search" type="search" placeholder="Procurar por número, matrícula ou série" value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Procurar instalações" />
        {!readOnly && <button type="button" className="cc-primary-button adm-toolbar-primary" onClick={() => navigate(`${base}/nova`)}>+ Nova instalação</button>}
        {readOnly && api.assignInstallation && <button type="button" className="cc-primary-button adm-toolbar-primary" onClick={() => navigate(`${base}/nova-tarefa`)}>+ Nova tarefa</button>}
      </div>

      {/* F7: pedidos de marcação dos clientes, por confirmar (só na administração). */}
      {readOnly && api.assignInstallation && <BookingRequests />}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {data && data.items.length === 0 && (
        <div className="adm-allclear adm-panel"><Icon name="wrench" size={28} /><p>Ainda não há instalações{status ? " neste filtro" : ""}.{readOnly ? "" : ' Comece por "Nova instalação".'}</p></div>
      )}
      {data && data.items.length > 0 && (
        <ol className="adm-inc-list">
          {data.items.map((i) => (
            <li key={i.id}>
              <a href={`${base}/${i.id}`} className={`adm-inc-card adm-inst-card adm-inst-${i.status.toLowerCase()}`}
                onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(`${base}/${i.id}`); }}>
                <span className={`adm-badge-icon adm-tone-${i.status === "COMPLETED" ? "ok" : i.status === "IN_PROGRESS" ? "warn" : "info"}`} aria-hidden="true">
                  <Icon name={i.status === "COMPLETED" ? "check" : "wrench"} size={18} />
                </span>
                <span className="adm-inc-main">
                  <strong><span className="adm-serial">{i.number}</span> · {i.plate}</strong>
                  <span className="adm-sub">{i.brand} {i.model} · dispositivo {i.device.serial}</span>
                </span>
                <span className="adm-inc-meta">
                  {i.task?.declined
                    ? <span className="adm-pill adm-pill-warn"><span className="adm-dot" />Recusada</span>
                    : <span className={`adm-pill ${STATUS[i.status].cls}`}><span className="adm-dot" />{STATUS[i.status].label}</span>}
                </span>
                <span className="adm-inc-meta adm-inc-side">
                  <span>{i.task?.declined ? "Sem instalador" : i.installerName}</span>
                  <span className="adm-sub">
                    {i.status === "ASSIGNED" || i.status === "ACCEPTED"
                      ? `${i.task?.scheduledStart ? formatDate(i.task.scheduledStart) : "sem data"}${i.task?.locality ? ` · ${i.task.locality}` : ""}`
                      : i.completedAt ? `concluída ${timeAgo(i.completedAt)}` : `aberta ${timeAgo(i.startedAt)}`}
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ol>
      )}
      {data && data.total > 0 && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} noun="instalações" />}
    </div>
  );
}

function NewInstallation({ ctx }: { ctx: Ctx }) {
  const { api, base } = ctx;
  const [input, setInput] = useState("");
  const [device, setDevice] = useState<DeviceLookup | null>(null);
  const [form, setForm] = useState({ plate: "", brand: "", model: "", mountLocation: "", notes: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function lookup(e: FormEvent) {
    e.preventDefault();
    const serial = serialFromInput(input);
    if (!serial) { setError("Escreva o número de série ou cole o conteúdo do QR da caixa."); return; }
    setBusy(true);
    setError(null);
    try {
      setDevice(await api.lookupDevice!(serial));
    } catch (err) {
      setDevice(null);
      setError(err instanceof ApiError ? err.message : "Não foi possível verificar o dispositivo.");
    } finally {
      setBusy(false);
    }
  }

  async function start(e: FormEvent) {
    e.preventDefault();
    if (!device) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.startInstallation!({ serial: device.serial, ...form, notes: form.notes || undefined });
      navigate(`${base}/${r.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível abrir a instalação.");
      setBusy(false);
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="adm-tab adm-install">
      <button type="button" className="adm-linkish adm-back" onClick={() => navigate(base)}>← Instalações</button>
      <Stepper step={1} />
      <form className="adm-panel adm-lookup" onSubmit={lookup}>
        <label className="adm-field">
          <span className="adm-kicker">1 · Dispositivo</span>
          <span className="adm-sub">Número de série (ex.: SX-04064056A6) ou o conteúdo do QR da caixa.</span>
          <div className="adm-lookup-row">
            <input className="adm-search adm-mono-input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="SX-…"
              autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={300} />
            <button type="submit" className="cc-primary-button" disabled={busy}>{busy && !device ? "A verificar..." : "Verificar"}</button>
          </div>
        </label>
        <p className="adm-note">Só aparece o estado técnico; os dados do dono não são mostrados.</p>
      </form>
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      {device && (
        <>
          <article className="adm-panel">
            <div className="adm-result-head">
              <div>
                <span className="adm-kicker">Dispositivo encontrado</span>
                <h2 className="adm-serial adm-serial-lg">{device.serial}</h2>
                <span className="adm-sub">{device.lastContactAt ? `Último contacto ${timeAgo(device.lastContactAt)}` : "Ainda não comunicou com o servidor"}</span>
              </div>
              {device.diagnostics && <StatusPill status={device.diagnostics.overall} />}
            </div>
            {!device.associated && <NotAssociatedNote />}
          </article>

          <form className="adm-panel adm-inst-form" onSubmit={start}>
            <span className="adm-kicker">Carro e local de montagem</span>
            <div className="adm-inst-grid">
              <label className="cc-field"><span>Matrícula</span><input value={form.plate} onChange={set("plate")} required maxLength={16} placeholder="AA-00-AA" /></label>
              <label className="cc-field"><span>Marca</span><input value={form.brand} onChange={set("brand")} required maxLength={40} placeholder="Ex.: Mercedes-Benz" /></label>
              <label className="cc-field"><span>Modelo</span><input value={form.model} onChange={set("model")} required maxLength={60} placeholder="Ex.: G 63 AMG" /></label>
              <label className="cc-field adm-inst-wide"><span>Local de montagem</span><input value={form.mountLocation} onChange={set("mountLocation")} required maxLength={120} placeholder="Ex.: por baixo do tablier, lado do condutor" /></label>
              <label className="cc-field adm-inst-wide"><span>Notas <em>(opcional)</em></span><textarea className="adm-textarea" rows={2} value={form.notes} onChange={set("notes")} maxLength={1000} /></label>
            </div>
            <button type="submit" className="cc-primary-button" disabled={busy}>{busy ? "A abrir..." : "Abrir instalação"}</button>
          </form>
        </>
      )}
    </div>
  );
}

// O servidor só aceita a comunicação de um dispositivo já associado a um veículo (o cliente lê o QR do cartão
// na app). Sem isso o teste final nunca passa: avisa-se logo, em vez de o instalador descobrir no fim.
function NotAssociatedNote() {
  return (
    <div className="adm-inst-warning" role="note">
      <Icon name="alert" size={18} />
      <p>
        <strong>Ainda não está associado a nenhum veículo.</strong> Antes do teste final, o cliente tem de ler o QR do
        cartão da caixa na app SentriX. Pode abrir a instalação e montar o dispositivo entretanto.
      </p>
    </div>
  );
}

function Stepper({ step }: { step: number }) {
  const steps = ["Dispositivo", "Montagem", "Teste final", "Concluir", "Certificado"];
  return (
    <ol className="adm-stepper" aria-label="Passos da instalação">
      {steps.map((s, i) => (
        <li key={s} className={i + 1 < step ? "adm-step-done" : i + 1 === step ? "adm-step-now" : undefined} aria-current={i + 1 === step ? "step" : undefined}>
          <span className="adm-step-n">{i + 1 < step ? "✓" : i + 1}</span>{s}
        </li>
      ))}
    </ol>
  );
}

function InstallationWizard({ id, ctx }: { id: number; ctx: Ctx }) {
  const { api, base, readOnly } = ctx;
  const [inst, setInst] = useState<Installation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"complete" | "cancel" | "reactivate" | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    try {
      setInst(await api.installation(id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar a instalação.");
    }
  }, [api, id]);
  useEffect(() => { void load(); }, [load]);

  async function toggle(key: ChecklistKey, value: boolean) {
    if (!inst) return;
    const checklist = { ...inst.checklist, [key]: value };
    setInst({ ...inst, checklist });
    try {
      await api.saveChecklist!(id, checklist);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível guardar.");
      void load();
    }
  }

  async function runTest() {
    setBusy("test");
    setError(null);
    try {
      await api.testInstallation!(id);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível fazer o teste.");
    } finally {
      setBusy(null);
    }
  }

  async function certificate() {
    setBusy("cert");
    try {
      const { filename, pdf } = await api.installationCertificate(id);
      saveBase64Pdf(pdf, filename);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível gerar o certificado.");
    } finally {
      setBusy(null);
    }
  }

  const back = <button type="button" className="adm-linkish adm-back" onClick={() => navigate(base)}>← Instalações</button>;
  if (!inst) return <div className="adm-tab">{back}{error ? <div className="adm-empty">{error}</div> : <Skeleton variant="block" label="A carregar…" />}</div>;

  const open = inst.status === "IN_PROGRESS";
  // Tarefa atribuída ainda por começar: só o painel da tarefa (a montagem começa no local, com o QR da caixa).
  const notStarted = inst.status === "ASSIGNED" || inst.status === "ACCEPTED";
  const canWork = open && !readOnly;
  // A administração cancela também tarefas por começar; o instalador só cancela a instalação em curso.
  const canCancel = readOnly ? open || notStarted : open;
  const checklistDone = CHECKLIST.every((c) => inst.checklist[c.key] === true);
  const tested = inst.testPassed === true;
  const step = notStarted ? 1 : inst.status === "COMPLETED" ? 5 : tested ? 4 : checklistDone ? 3 : 2;
  const result = inst.testResult;

  return (
    <div className="adm-tab adm-install">
      {back}
      <header className={`adm-panel adm-device-head adm-inst-head adm-inst-${inst.status.toLowerCase()}`}>
        <div>
          <span className="adm-kicker">Instalação</span>
          <h2 className="adm-inc-title"><span className="adm-serial">{inst.number}</span></h2>
          <span className="adm-sub">{inst.plate} · {inst.brand} {inst.model} · dispositivo {inst.device.serial}</span>
          <span className="adm-sub">
            {notStarted
              ? `${inst.task?.declined ? "sem instalador" : inst.installerName} · tarefa criada ${formatDate(inst.task?.assignedAt ?? inst.startedAt)}`
              : `${inst.mountLocation} · ${inst.installerName} · aberta ${formatDate(inst.startedAt)}`}
          </span>
        </div>
        <div className="adm-result-actions">
          <span className={`adm-pill ${STATUS[inst.status].cls}`}><span className="adm-dot" />{STATUS[inst.status].label}</span>
          {canCancel && <button type="button" className="adm-action adm-action-danger" onClick={() => { setReason(""); setDialog("cancel"); }}>Cancelar</button>}
        </div>
      </header>
      {inst.status !== "CANCELLED" && <Stepper step={step} />}
      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {inst.status === "CANCELLED" && (
        <section className="adm-panel adm-inst-cancelled-info" aria-label="Cancelamento">
          <span className="adm-kicker">Motivo do cancelamento</span>
          <p className="adm-inst-cancel-reason">{inst.cancellation?.reason ?? "Sem motivo registado."}</p>
          <p className="adm-sub">
            {[
              inst.cancellation?.byName
                ? `Cancelada por ${inst.cancellation.byName}${inst.cancellation.byRole === "ADMIN" ? " (administração)" : inst.cancellation.byRole === "INSTALLER" ? " (instalador)" : ""}`
                : "Cancelada",
              inst.cancelledAt ? formatDate(inst.cancelledAt) : null,
            ].filter(Boolean).join(" · ")}
          </p>
          {!readOnly && api.reactivateInstallation && inst.cancellation?.canReactivate && (
            <div className="adm-inst-done">
              <p className="adm-sub">Cancelou por engano? Pode reativá-la até 7 dias depois; o teste final terá de ser repetido.</p>
              <button type="button" className="cc-button" onClick={() => setDialog("reactivate")}>Reativar instalação</button>
            </div>
          )}
        </section>
      )}
      {inst.task && <InstallationTaskPanel inst={inst} api={api} readOnly={readOnly} onChanged={load} />}
      {(open || notStarted) && !inst.device.associated && <NotAssociatedNote />}

      {!notStarted && (<>
      <section className="adm-panel adm-inst-step">
        <span className="adm-kicker">2 · Montagem</span>
        <ul className="adm-inst-checklist">
          {CHECKLIST.map((c) => (
            <li key={c.key}>
              <label>
                <input
                  type="checkbox"
                  checked={inst.checklist[c.key] === true}
                  disabled={!canWork}
                  onChange={(e) => void toggle(c.key, e.target.checked)}
                  aria-labelledby={`inst-check-${c.key}`}
                  aria-describedby={`inst-hint-${c.key}`}
                />
                <span><strong id={`inst-check-${c.key}`}>{c.label}</strong><span id={`inst-hint-${c.key}`} className="adm-sub">{c.hint}</span></span>
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section className="adm-panel adm-inst-step">
        <div className="adm-result-head">
          <div>
            <span className="adm-kicker">3 · Teste final</span>
            <p className="adm-sub">O dispositivo tem de ter comunicado com o servidor nos últimos 10 minutos, sem falhas de alimentação, rede ou sinal.</p>
          </div>
          {canWork && (
            <button type="button" className="cc-primary-button" onClick={runTest} disabled={busy === "test" || !checklistDone}
              title={checklistDone ? undefined : "Confirme primeiro a montagem"}>
              {busy === "test" ? "A testar..." : inst.testAt ? "Repetir teste" : "Fazer teste final"}
            </button>
          )}
        </div>
        {!checklistDone && canWork && <p className="adm-note">Confirme todos os pontos da montagem para poder testar.</p>}
        {result && (
          <>
            <div className={`adm-inst-verdict adm-inst-verdict-${result.passed ? "ok" : "fail"}`}>
              <Icon name={result.passed ? "check" : "alert"} size={20} />
              <strong>{result.passed ? "Teste aprovado" : "Teste reprovado"}</strong>
              {inst.testAt && <span className="adm-sub">{formatDate(inst.testAt)}</span>}
            </div>
            {result.reasons.length > 0 && <ul className="adm-inst-reasons">{result.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
            <DiagnosticChecks checks={result.checks} />
          </>
        )}
      </section>

      <section className="adm-panel adm-inst-step">
        <span className="adm-kicker">4 · Concluir e certificado</span>
        {inst.status === "COMPLETED" ? (
          <div className="adm-inst-done">
            <p>Concluída em <strong>{inst.completedAt ? formatDate(inst.completedAt) : "—"}</strong>.</p>
            {inst.payment && (
              <p className="adm-sub">Encomenda <span className="adm-serial">{inst.payment.number}</span>: {inst.payment.paidAt ? "paga" : inst.payment.paymentMethod ? `${inst.payment.paymentMethod}, à espera de confirmação da administração` : "por pagar"}.</p>
            )}
            {inst.customerSignature && (
              <p className="adm-sub">Assinada pelo cliente <strong>{inst.customerSignature.signerName}</strong> em {formatDate(inst.customerSignature.signedAt)}.</p>
            )}
            <button type="button" className="cc-primary-button" onClick={certificate} disabled={busy === "cert"}>
              {busy === "cert" ? "A gerar..." : "Certificado de instalação (PDF)"}
            </button>
          </div>
        ) : inst.status === "CANCELLED" ? (
          <p className="adm-muted">Instalação cancelada{inst.cancelledAt ? ` em ${formatDate(inst.cancelledAt)}` : ""}.</p>
        ) : readOnly ? (
          <p className="adm-muted">Em curso — quem conclui é o instalador{inst.testAt ? ` (último teste ${inst.testPassed ? "aprovado" : "reprovado"} ${timeAgo(inst.testAt)})` : ""}.</p>
        ) : (
          <div className="adm-inst-done">
            <p className="adm-sub">Concluir fecha o registo. Só é possível com o teste final aprovado há menos de 30 minutos e com a assinatura do cliente.</p>
            <button type="button" className="cc-primary-button" disabled={!tested} onClick={() => setDialog("complete")}>Concluir instalação</button>
          </div>
        )}
      </section>
      </>)}

      {dialog === "complete" && (
        <CustomerSignatureDialog number={inst.number} plate={inst.plate} defaultName={inst.task?.customerName ?? ""}
          dueCents={inst.payment && !inst.payment.paidAt && !inst.payment.cancelledAt ? inst.payment.totalCents : null}
          onClose={() => setDialog(null)}
          onConfirm={async (input) => { await api.completeInstallation!(id, input); setDialog(null); toast.success(`Instalação ${inst.number} concluída.`); await load(); }} />
      )}
      {dialog === "reactivate" && (
        <ConfirmDialog title="Reativar instalação" lead={<p><strong>{inst.number}</strong> ({inst.plate}) volta a ficar em curso. A lista de verificação mantém-se; o teste final tem de ser repetido.</p>}
          confirmLabel="Reativar" onClose={() => setDialog(null)}
          onConfirm={async () => { await api.reactivateInstallation!(id); setDialog(null); toast.success(`Instalação ${inst.number} reativada.`); await load(); }} />
      )}
      {dialog === "cancel" && (
        <div className="adm-panel adm-inst-cancel" role="dialog" aria-label="Cancelar instalação">
          <label className="cc-field"><span>Motivo do cancelamento</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Ex.: cliente desistiu, peça em falta" autoFocus />
          </label>
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => setDialog(null)}>Voltar</button>
            <button type="button" className="cc-primary-button adm-danger-button" disabled={reason.trim().length < 3}
              onClick={async () => {
                try { await api.cancelInstallation(id, reason); setDialog(null); toast.success(`Instalação ${inst.number} cancelada.`); await load(); }
                catch (err) { setError(err instanceof ApiError ? err.message : "Não foi possível cancelar."); }
              }}>Cancelar instalação</button>
          </div>
        </div>
      )}
    </div>
  );
}
