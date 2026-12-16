import { useEffect, useId, useState, type FormEvent } from "react";
import { formatDate, type Installation, type InstallationsApi, type InstallerSuggestion } from "../../services/admin";
import { ApiError } from "../../services/api";
import Icon from "../common/Icon";
import { serialFromInput } from "./InstallationsTab";

// Tarefa atribuída pela administração: quando, onde, cliente e notas; e as ações de cada lado.
// - Instalador: aceitar ou recusar (com motivo) e, no local, começar lendo o QR da caixa.
// - Administração: reatribuir (os instaladores mais perto primeiro).

const TIME = new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("pt-PT", { weekday: "long", day: "numeric", month: "long" });

export function describeSchedule(start: string | null, end: string | null): string {
  if (!start) return "Sem data marcada";
  const s = new Date(start);
  const day = DAY.format(s);
  const text = end ? `${day}, ${TIME.format(s)}–${TIME.format(new Date(end))}` : `${day}, ${TIME.format(s)}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export default function InstallationTaskPanel({ inst, api, readOnly, onChanged }: {
  inst: Installation; api: InstallationsApi; readOnly: boolean; onChanged: () => Promise<void>;
}) {
  const task = inst.task!;
  const ids = { serial: useId(), mount: useId(), reason: useId(), installer: useId() };
  const [mode, setMode] = useState<"idle" | "decline" | "begin" | "reassign">("idle");
  const [reason, setReason] = useState("");
  const [serial, setSerial] = useState("");
  const [mountLocation, setMountLocation] = useState("");
  const [suggestions, setSuggestions] = useState<InstallerSuggestion[]>([]);
  const [installerId, setInstallerId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notStarted = inst.status === "ASSIGNED" || inst.status === "ACCEPTED";

  useEffect(() => {
    if (mode !== "reassign" || !api.installerSuggestions) return;
    void api.installerSuggestions({
      locality: task.locality ?? undefined, postalCode: task.postalCode ?? undefined, date: task.scheduledStart ?? undefined,
    }).then((list) => {
      const others = list.filter((i) => i.id !== inst.installerId);
      setSuggestions(others);
      setInstallerId(others[0]?.id ?? null);
    }).catch(() => setSuggestions([]));
  }, [mode, api, task.locality, task.postalCode, task.scheduledStart, inst.installerId]);

  async function run(action: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setMode("idle");
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function begin(event: FormEvent) {
    event.preventDefault();
    const s = serialFromInput(serial);
    if (!s) { setError("Leia o QR da caixa ou escreva a série."); return; }
    void run(() => api.beginTask!(inst.id, s, mountLocation), "Não foi possível começar a instalação.");
  }

  const mapsAddress = [task.address, task.postalCode, task.locality].filter(Boolean).join(", ");

  return (
    <section className="adm-panel adm-task" aria-label="Tarefa atribuída">
      <span className="adm-kicker">Tarefa</span>
      <dl className="adm-task-facts">
        <div><dt>Quando</dt><dd><strong>{describeSchedule(task.scheduledStart, task.scheduledEnd)}</strong></dd></div>
        <div>
          <dt>Onde</dt>
          <dd>
            {task.contactsHidden
              ? <>{task.locality} <span className="adm-sub">(a morada deixa de aparecer depois de a tarefa fechar)</span></>
              : <>{mapsAddress || task.locality}</>}
          </dd>
        </div>
        <div>
          <dt>Cliente</dt>
          <dd>
            {task.customerName ?? "—"}{task.hasAccount && <span className="adm-sub"> · tem conta SentriX</span>}
            {task.customerPhone && <> · <a className="adm-task-link" href={`tel:${task.customerPhone.replace(/\s+/g, "")}`}>{task.customerPhone}</a></>}
            {task.customerEmail && <span className="adm-sub"> · {task.customerEmail}</span>}
          </dd>
        </div>
        {task.taskNotes && <div><dt>Notas</dt><dd>{task.taskNotes}</dd></div>}
        <div>
          <dt>Atribuída</dt>
          <dd className="adm-sub">
            por {task.assignedByName ?? "administração"} em {formatDate(task.assignedAt)}
            {task.installerNotifiedAt ? " · email enviado ao instalador" : ""}
            {task.respondedAt && !task.declined ? ` · aceite em ${formatDate(task.respondedAt)}` : ""}
          </dd>
        </div>
      </dl>

      {task.declined && (
        <div className="adm-inst-warning" role="note">
          <Icon name="alert" size={18} />
          <p><strong>Recusada pelo instalador.</strong> Motivo: {task.declineReason}. Atribua-a a outro instalador.</p>
        </div>
      )}

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      {/* Instalador */}
      {!readOnly && notStarted && mode === "idle" && (
        <div className="adm-task-actions">
          {inst.status === "ASSIGNED" && (
            <button type="button" className="cc-primary-button" disabled={busy}
              onClick={() => void run(() => api.respondTask!(inst.id, true), "Não foi possível aceitar.")}>Aceitar tarefa</button>
          )}
          <button type="button" className={inst.status === "ASSIGNED" ? "cc-button" : "cc-primary-button"} disabled={busy} onClick={() => setMode("begin")}>
            Começar instalação
          </button>
          {inst.status === "ASSIGNED" && <button type="button" className="cc-button" disabled={busy} onClick={() => setMode("decline")}>Não posso</button>}
        </div>
      )}
      {!readOnly && mode === "decline" && (
        <div className="adm-task-form">
          <label className="cc-field" htmlFor={ids.reason}><span>Porque não pode? <em>(a administração vê o motivo)</em></span></label>
          <input id={ids.reason} className="adm-search" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Ex.: estou de férias nesse dia" autoFocus />
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => setMode("idle")}>Voltar</button>
            <button type="button" className="cc-primary-button adm-danger-button" disabled={busy || reason.trim().length < 3}
              onClick={() => void run(() => api.respondTask!(inst.id, false, reason.trim()), "Não foi possível recusar.")}>Recusar tarefa</button>
          </div>
        </div>
      )}
      {!readOnly && mode === "begin" && (
        <form className="adm-task-form" onSubmit={begin}>
          <p className="adm-sub">No local: leia o QR da caixa (ou escreva a série) para confirmar que é o dispositivo <strong className="adm-serial">{inst.device.serial}</strong>.</p>
          <label className="cc-field" htmlFor={ids.serial}><span>Série ou QR da caixa</span></label>
          <input id={ids.serial} className="adm-search adm-mono-input" value={serial} onChange={(e) => setSerial(e.target.value)} placeholder="SX-…" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={300} autoFocus />
          <label className="cc-field" htmlFor={ids.mount}><span>Local de montagem</span></label>
          <input id={ids.mount} className="adm-search" value={mountLocation} onChange={(e) => setMountLocation(e.target.value)} maxLength={120} placeholder="Ex.: por baixo do tablier, lado do condutor" required />
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => setMode("idle")}>Voltar</button>
            <button type="submit" className="cc-primary-button" disabled={busy || mountLocation.trim().length < 3}>{busy ? "A começar..." : "Começar"}</button>
          </div>
        </form>
      )}

      {/* Administração */}
      {readOnly && notStarted && api.reassignInstallation && mode === "idle" && (
        <div className="adm-task-actions">
          <button type="button" className={task.declined ? "cc-primary-button" : "cc-button"} onClick={() => setMode("reassign")}>
            {task.declined ? "Atribuir a outro instalador" : "Reatribuir"}
          </button>
        </div>
      )}
      {readOnly && mode === "reassign" && (
        <div className="adm-task-form">
          <label className="cc-field" htmlFor={ids.installer}><span>Novo instalador <em>(os mais perto primeiro)</em></span></label>
          <select id={ids.installer} className="adm-search" value={installerId ?? ""} onChange={(e) => setInstallerId(Number(e.target.value) || null)}>
            {suggestions.length === 0 && <option value="">Sem outros instaladores ativos</option>}
            {suggestions.map((i) => (
              <option key={i.id} value={i.id}>{i.name}{i.locality ? ` — ${i.locality}` : ""} · {i.tasksThatDay} {i.tasksThatDay === 1 ? "tarefa" : "tarefas"} nesse dia</option>
            ))}
          </select>
          <div className="cc-dialog-actions">
            <button type="button" className="cc-button" onClick={() => setMode("idle")}>Voltar</button>
            <button type="button" className="cc-primary-button" disabled={busy || !installerId}
              onClick={() => void run(() => api.reassignInstallation!(inst.id, installerId!), "Não foi possível reatribuir.")}>Atribuir e avisar</button>
          </div>
        </div>
      )}
    </section>
  );
}
