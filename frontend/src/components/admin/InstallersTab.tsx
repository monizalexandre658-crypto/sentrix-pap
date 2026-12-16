import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import {
  adminApi, formatDate, timeAgo,
  type InstallerAccount, type InstallerDetail, type InstallerFields, type Page,
  installerPhotoApi,
} from "../../services/admin";
import { ApiError } from "../../services/api";
import { navigate } from "../../lib/navigation";
import Dialog from "../common/Dialog";
import Icon from "../common/Icon";
import { PinDialog } from "./AdminDialogs";
import Pager from "./Pager";
import Skeleton from "../common/Skeleton";

// Instaladores (F6.1): só a administração os cria. O sistema sugere o email (domínio dos instaladores, só para
// entrar em /instalador) e gera a palavra-passe, mostrada uma única vez. Na primeira entrada o instalador troca-a
// por uma sua. Aqui fica a ficha: dados, quem o registou, instalações feitas e última entrada.
const BASE = "/admin/instaladores";
const DOMAIN = "inst.sentrixguard.pt";
const EMPTY: InstallerFields = { firstName: "", lastName: "", phone: "", address: "", postalCode: "", locality: "" };

const errorText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);

// Iniciais para o avatar; instaladores antigos só têm o nome completo.
function initials(i: InstallerAccount): string {
  const parts = i.firstName && i.lastName ? [i.firstName, i.lastName] : i.name.trim().split(/\s+/);
  return ((parts[0]?.charAt(0) ?? "") + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : "")).toUpperCase() || "?";
}
const dash = (v: string | null) => v || "—";

function statusOf(i: InstallerAccount): { label: string; cls: string; tone: string } {
  if (i.suspendedAt) return { label: "Suspenso", cls: "adm-pill-alert", tone: "alert" };
  if (i.setupPending) return { label: "Primeira entrada pendente", cls: "adm-pill-warn", tone: "warn" };
  return { label: "Ativo", cls: "adm-pill-ok", tone: "ok" };
}

export default function InstallersTab({ detailId = null, isNew = false }: { detailId?: number | null; isNew?: boolean }) {
  if (isNew) return <NewInstaller />;
  if (detailId) return <InstallerSheet id={detailId} />;
  return <InstallerList />;
}

function InstallerList() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<InstallerAccount> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminApi.installers({ q, status: status || undefined, page }));
      setError(null);
    } catch (err) { setError(errorText(err, "Não foi possível carregar os instaladores.")); }
  }, [q, status, page]);
  useEffect(() => {
    const t = window.setTimeout(load, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [load, q]);

  return (
    <div className="adm-tab adm-incidents">
      <div className="adm-toolbar">
        <div className="adm-chipbar" role="tablist" aria-label="Estado">
          {[["", "Todos"], ["active", "Ativos"], ["pending", "Primeira entrada"], ["suspended", "Suspensos"]].map(([id, label]) => (
            <button key={id || "all"} type="button" role="tab" aria-selected={status === id} className={`adm-chipbtn${status === id ? " adm-chipbtn-active" : ""}`}
              onClick={() => { setStatus(id); setPage(1); }}>{label}</button>
          ))}
        </div>
        <input className="adm-search" type="search" placeholder="Procurar por nome, email, telefone ou localidade" value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Procurar instaladores" />
        <button type="button" className="cc-primary-button adm-toolbar-primary" onClick={() => navigate(`${BASE}/novo`)}>+ Novo instalador</button>
      </div>

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {data && data.items.length === 0 && (
        <div className="adm-allclear adm-panel"><Icon name="users" size={28} /><p>{status || q ? "Nenhum instalador neste filtro." : 'Ainda não há instaladores. Comece por "Novo instalador".'}</p></div>
      )}
      {data && data.items.length > 0 && (
        <ol className="adm-inc-list">
          {data.items.map((i) => {
            const st = statusOf(i);
            return (
              <li key={i.id}>
                <a href={`${BASE}/${i.id}`} className={`adm-inc-card adm-instr-card adm-inc-${st.tone === "ok" ? "done adm-instr-ok" : st.tone}`}
                  onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(`${BASE}/${i.id}`); }}>
                  <span className="adm-avatar adm-instr-avatar" aria-hidden="true">{initials(i)}</span>
                  <span className="adm-inc-main">
                    <strong>{i.name}</strong>
                    <span className="adm-sub">{[i.email, i.phone, i.locality].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className="adm-inc-meta"><span className={`adm-pill ${st.cls}`}><span className="adm-dot" />{st.label}</span></span>
                  <span className="adm-inc-meta adm-inc-side">
                    <span><strong>{i.completed}</strong> instalada{i.completed === 1 ? "" : "s"}{i.inProgress ? ` · ${i.inProgress} em curso` : ""}</span>
                    <span className="adm-sub">{i.lastLoginAt ? `entrou ${timeAgo(i.lastLoginAt)}` : "ainda não entrou"}</span>
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      )}
      {data && data.total > 0 && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} noun="instaladores" />}
    </div>
  );
}

function InstallerForm({ value, onChange }: { value: InstallerFields; onChange: (v: InstallerFields) => void }) {
  const set = (k: keyof InstallerFields) => (e: ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="adm-inst-grid">
      <label className="cc-field"><span>Nome</span><input value={value.firstName} onChange={set("firstName")} required minLength={2} maxLength={60} autoComplete="off" placeholder="Ex.: Tiago" /></label>
      <label className="cc-field"><span>Apelido</span><input value={value.lastName} onChange={set("lastName")} required minLength={2} maxLength={60} autoComplete="off" placeholder="Ex.: Silva" /></label>
      <label className="cc-field"><span>Telefone</span><input value={value.phone} onChange={set("phone")} required inputMode="tel" maxLength={20} autoComplete="off" placeholder="912 345 678" /></label>
      <label className="cc-field adm-inst-wide"><span>Morada</span><input value={value.address} onChange={set("address")} required minLength={5} maxLength={200} autoComplete="off" placeholder="Rua, número, andar" /></label>
      <label className="cc-field"><span>Código postal</span><input value={value.postalCode} onChange={set("postalCode")} required pattern="\d{4}-\d{3}" maxLength={8} inputMode="numeric" autoComplete="off" placeholder="1000-001" /></label>
      <label className="cc-field"><span>Localidade</span><input value={value.locality} onChange={set("locality")} required minLength={2} maxLength={80} autoComplete="off" placeholder="Ex.: Lisboa" /></label>
    </div>
  );
}

// Credenciais acabadas de gerar: só existem nesta resposta. O administrador entrega-as ao instalador.
function CredentialsDialog({ title, email, password, onClose }: { title: string; email: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  async function copy(label: string, text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(label); } catch { setCopied(null); }
  }
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="cc-dialog-body">
        <div className="cc-dialog-lead">
          <p>Entregue estes dados ao instalador. <strong>A palavra-passe só aparece agora</strong>: o servidor guarda apenas uma versão cifrada.</p>
          <p>Na primeira entrada em <strong>app.sentrixguard.pt/instalador</strong> ele tem de a trocar por uma sua.</p>
        </div>
        <div className="adm-cred">
          <span className="adm-sub">Email de entrada</span>
          <code className="adm-cred-value">{email}</code>
          <button type="button" className="adm-action" onClick={() => copy("email", email)}>{copied === "email" ? "Copiado" : "Copiar"}</button>
        </div>
        <div className="adm-cred">
          <span className="adm-sub">Palavra-passe temporária</span>
          <code className="adm-cred-value adm-cred-secret">{password}</code>
          <button type="button" className="adm-action" onClick={() => copy("password", password)}>{copied === "password" ? "Copiada" : "Copiar"}</button>
        </div>
        <div className="cc-dialog-actions">
          <button type="button" className="cc-primary-button" onClick={onClose}>Já entreguei</button>
        </div>
      </div>
    </Dialog>
  );
}

function NewInstaller() {
  const [form, setForm] = useState<InstallerFields>(EMPTY);
  const [emailLocal, setEmailLocal] = useState("");
  const [emailTouched, setEmailTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [created, setCreated] = useState<{ id: number; email: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // O email sugerido acompanha o nome e o apelido, até o administrador o mudar à mão.
  useEffect(() => {
    if (emailTouched || form.firstName.trim().length < 2 || form.lastName.trim().length < 2) return;
    let alive = true;
    const t = window.setTimeout(() => {
      adminApi.suggestInstallerEmail(form.firstName, form.lastName)
        .then((email) => { if (alive) setEmailLocal(email.split("@")[0]); })
        .catch(() => { /* fica o que estava */ });
    }, 300);
    return () => { alive = false; window.clearTimeout(t); };
  }, [form.firstName, form.lastName, emailTouched]);

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setConfirming(true);
  }

  const back = <button type="button" className="adm-linkish adm-back" onClick={() => navigate(BASE)}>← Instaladores</button>;

  return (
    <div className="adm-tab adm-install">
      {back}
      <form className="adm-panel adm-inst-form" onSubmit={submit}>
        <span className="adm-kicker">Novo instalador · dados pessoais</span>
        <InstallerForm value={form} onChange={setForm} />
        <span className="adm-kicker">Acesso</span>
        <label className="cc-field">
          <span>Email de entrada <em>(sugerido; só serve para entrar em /instalador)</em></span>
          <span className="adm-email-input">
            <input value={emailLocal} onChange={(e) => { setEmailTouched(true); setEmailLocal(e.target.value.toLowerCase().replace(/[^a-z0-9.-]/g, "")); }}
              required minLength={2} maxLength={52} autoComplete="off" spellCheck={false} aria-describedby="adm-email-domain" />
            <span id="adm-email-domain" className="adm-email-domain">@{DOMAIN}</span>
          </span>
        </label>
        {emailTouched && (
          <button type="button" className="adm-linkish" onClick={() => setEmailTouched(false)}>Voltar a usar o email sugerido</button>
        )}
        <p className="adm-note">A palavra-passe é gerada pelo sistema ao criar e mostrada uma única vez. O instalador troca-a na primeira entrada.</p>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <button type="submit" className="cc-primary-button">Criar instalador e gerar palavra-passe</button>
      </form>

      {confirming && (
        <PinDialog title="Criar instalador" confirmLabel="Criar"
          lead={<p>Cria a conta de <strong>{form.firstName} {form.lastName}</strong> com o email <strong>{emailLocal}@{DOMAIN}</strong> e gera a palavra-passe.</p>}
          onClose={() => setConfirming(false)}
          onConfirm={async (pin) => {
            try {
              const r = await adminApi.createInstaller({ ...form, emailLocal }, pin);
              setConfirming(false);
              setCreated({ id: r.installer.id, email: r.installer.email, password: r.password });
            } catch (err) {
              // Erros dos dados (não do PIN) mostram-se no formulário.
              if (err instanceof ApiError && err.code !== "PIN_REJECTED") { setConfirming(false); setError(err.message); return; }
              throw err;
            }
          }} />
      )}
      {created && (
        <CredentialsDialog title="Instalador criado" email={created.email} password={created.password}
          onClose={() => navigate(`${BASE}/${created.id}`)} />
      )}
    </div>
  );
}

function InstallerSheet({ id }: { id: number }) {
  const [inst, setInst] = useState<InstallerDetail | null>(null);
  // F6.2: fotografia do instalador (lida com o token de administração).
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const instId = inst?.id ?? null;
  const instHasPhoto = Boolean(inst?.hasPhoto);
  useEffect(() => {
    let alive = true;
    if (!instId || !instHasPhoto) { setPhotoUrl(null); return; }
    void installerPhotoApi.adminInstallerPhotoUrl(instId).then((url) => {
      if (!alive) { if (url) URL.revokeObjectURL(url); return; }
      setPhotoUrl((old) => { if (old) URL.revokeObjectURL(old); return url; });
    });
    return () => { alive = false; };
  }, [instId, instHasPhoto]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<InstallerFields | null>(null);
  const [dialog, setDialog] = useState<null | "save" | "reset" | "suspend" | "reactivate">(null);
  const [reason, setReason] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setInst(await adminApi.installer(id)); setError(null); }
    catch (err) { setError(errorText(err, "Não foi possível carregar o instalador.")); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const back = <button type="button" className="adm-linkish adm-back" onClick={() => navigate(BASE)}>← Instaladores</button>;
  if (!inst) return <div className="adm-tab">{back}{error ? <div className="adm-empty">{error}</div> : <Skeleton variant="block" label="A carregar…" />}</div>;

  const st = statusOf(inst);
  const fields: InstallerFields = {
    firstName: inst.firstName ?? inst.name.split(" ")[0] ?? "", lastName: inst.lastName ?? inst.name.split(" ").slice(1).join(" "),
    phone: inst.phone ?? "", address: inst.address ?? "", postalCode: inst.postalCode ?? "", locality: inst.locality ?? "",
  };
  const incomplete = !inst.firstName || !inst.phone || !inst.address;

  return (
    <div className="adm-tab adm-install">
      {back}
      <header className="adm-panel adm-device-head adm-instr-head">
        <span className="adm-avatar adm-instr-avatar adm-instr-avatar-lg" aria-hidden={!photoUrl}>
          {photoUrl ? <img src={photoUrl} alt={`Fotografia de ${inst.name}`} /> : initials(inst)}
        </span>
        <div className="adm-instr-title">
          <span className="adm-kicker">Instalador</span>
          <h2 className="adm-inc-title">{inst.name}</h2>
          <span className="adm-sub">{inst.email}</span>
        </div>
        <div className="adm-result-actions">
          <span className={`adm-pill ${st.cls}`}><span className="adm-dot" />{st.label}</span>
          {!inst.suspendedAt && <button type="button" className="adm-action" onClick={() => setDialog("reset")}>Repor palavra-passe</button>}
          {inst.suspendedAt
            ? <button type="button" className="adm-action" onClick={() => setDialog("reactivate")}>Reativar</button>
            : <button type="button" className="adm-action adm-action-danger" onClick={() => { setReason(""); setDialog("suspend"); }}>Suspender</button>}
        </div>
      </header>

      <div className="adm-cards adm-instr-stats">
        {[["Instalações concluídas", inst.completed, "check"], ["Em curso", inst.inProgress, "wrench"], ["Canceladas", inst.cancelled, "close"]].map(([label, n, icon]) => (
          <div key={label as string} className="adm-panel adm-instr-stat">
            <Icon name={icon as "check"} size={18} />
            <strong>{n as number}</strong>
            <span className="adm-sub">{label as string}</span>
          </div>
        ))}
      </div>

      <section className="adm-panel">
        <div className="adm-result-head">
          <span className="adm-kicker">Dados pessoais</span>
          {!editing && <button type="button" className="adm-action" onClick={() => setEditing(fields)}>{incomplete ? "Completar ficha" : "Editar"}</button>}
        </div>
        {!editing && incomplete && <p className="adm-note">Ficha incompleta (conta criada antes desta secção): complete nome, apelido, telefone e morada.</p>}
        {editing ? (
          <form className="adm-inst-form" onSubmit={(e) => { e.preventDefault(); setDialog("save"); }}>
            <InstallerForm value={editing} onChange={setEditing} />
            <p className="adm-note">O email de entrada não muda.</p>
            <div className="adm-result-actions">
              <button type="button" className="cc-button" onClick={() => setEditing(null)}>Cancelar</button>
              <button type="submit" className="cc-primary-button">Guardar</button>
            </div>
          </form>
        ) : (
          <dl className="adm-dl">
            <div className="adm-dl-row"><dt>Nome</dt><dd>{dash(inst.firstName)}</dd></div>
            <div className="adm-dl-row"><dt>Apelido</dt><dd>{dash(inst.lastName)}</dd></div>
            <div className="adm-dl-row"><dt>Telefone</dt><dd>{dash(inst.phone)}</dd></div>
            <div className="adm-dl-row"><dt>Morada</dt><dd>{inst.address ? `${inst.address}, ${inst.postalCode ?? ""} ${inst.locality ?? ""}` : "—"}</dd></div>
            <div className="adm-dl-row"><dt>Email de entrada</dt><dd className="adm-mono">{inst.email}</dd></div>
          </dl>
        )}
      </section>

      <section className="adm-panel">
        <span className="adm-kicker">Conta</span>
        <dl className="adm-dl">
          <div className="adm-dl-row"><dt>Registado por</dt><dd>{inst.createdBy?.name ?? "—"} · {formatDate(inst.createdAt)}</dd></div>
          <div className="adm-dl-row"><dt>Primeira entrada</dt><dd>{inst.setupPending ? "Ainda não trocou a palavra-passe gerada" : `Feita${inst.passwordChangedAt ? ` · palavra-passe trocada ${formatDate(inst.passwordChangedAt)}` : ""}`}</dd></div>
          <div className="adm-dl-row"><dt>Última entrada</dt><dd>{inst.lastLoginAt ? `${formatDate(inst.lastLoginAt)} (${timeAgo(inst.lastLoginAt)})` : "Nunca entrou"}</dd></div>
          {inst.suspendedAt && <div className="adm-dl-row"><dt>Suspenso</dt><dd>desde {formatDate(inst.suspendedAt)}</dd></div>}
        </dl>
      </section>

      <section className="adm-panel">
        <span className="adm-kicker">Últimas instalações</span>
        {inst.recentInstallations.length === 0 ? <p className="adm-muted">Ainda não fez instalações.</p> : (
          <ol className="adm-inc-list">
            {inst.recentInstallations.map((i) => (
              <li key={i.id}>
                <a href={`/admin/instalacoes/${i.id}`} className="adm-instr-inst"
                  onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(`/admin/instalacoes/${i.id}`); }}>
                  <strong><span className="adm-serial">{i.number}</span> · {i.plate}</strong>
                  <span className="adm-sub">{i.brand} {i.model} · {i.device.serial} · {i.status === "COMPLETED" ? `concluída ${formatDate(i.completedAt!)}` : i.status === "IN_PROGRESS" ? "em curso" : "cancelada"}</span>
                </a>
              </li>
            ))}
          </ol>
        )}
      </section>

      {dialog === "save" && editing && (
        <PinDialog title="Guardar dados do instalador" confirmLabel="Guardar"
          lead={<p>Atualiza a ficha de <strong>{inst.name}</strong>. Fica registado na auditoria (só os campos alterados, sem os valores).</p>}
          onClose={() => setDialog(null)}
          onConfirm={async (pin) => { setInst(await adminApi.updateInstaller(id, editing, pin)); setEditing(null); setDialog(null); }} />
      )}
      {dialog === "reset" && (
        <PinDialog title="Repor palavra-passe" confirmLabel="Gerar nova palavra-passe" danger
          lead={<p>Gera uma palavra-passe nova para <strong>{inst.name}</strong> e fecha as sessões abertas. Na entrada seguinte terá de a trocar.</p>}
          onClose={() => setDialog(null)}
          onConfirm={async (pin) => {
            const r = await adminApi.resetInstallerCredentials(id, pin);
            setDialog(null); setFresh(r.password); await load();
          }} />
      )}
      {dialog === "suspend" && (
        <PinDialog title="Suspender instalador" confirmLabel="Suspender" danger
          lead={<p><strong>{inst.name}</strong> deixa de entrar já, incluindo sessões abertas. As instalações feitas ficam guardadas.</p>}
          onClose={() => setDialog(null)}
          onConfirm={async (pin) => { await adminApi.suspend(id, pin, reason.trim() || undefined); setDialog(null); await load(); }}>
          <label className="cc-field">
            <span>Motivo <em>(opcional, fica na auditoria)</em></span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Ex.: saiu da empresa" />
          </label>
        </PinDialog>
      )}
      {dialog === "reactivate" && (
        <PinDialog title="Reativar instalador" confirmLabel="Reativar"
          lead={<p><strong>{inst.name}</strong> volta a poder entrar em /instalador.</p>}
          onClose={() => setDialog(null)}
          onConfirm={async (pin) => { await adminApi.reactivate(id, pin); setDialog(null); await load(); }} />
      )}
      {fresh && <CredentialsDialog title="Nova palavra-passe" email={inst.email} password={fresh} onClose={() => setFresh(null)} />}
    </div>
  );
}
