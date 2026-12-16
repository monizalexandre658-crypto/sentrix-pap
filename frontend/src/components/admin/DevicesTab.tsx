import { useCallback, useEffect, useState } from "react";
import { adminApi, formatDate, timeAgo, type AdminDevice, type IssuedCode, type Page } from "../../services/admin";
import { ApiError } from "../../services/api";
import { IssuedCodeDialog, PinDialog } from "./AdminDialogs";
import Pager from "./Pager";
import DeviceDetail from "./DeviceDetail";
import { navigate } from "../../lib/navigation";

const CLAIM_LABEL: Record<AdminDevice["claim"]["state"], string> = {
  NONE: "Sem código", ACTIVE: "Código ativo", EXPIRED: "Código expirado", USED: "Associado",
};

const STAGE_LABEL: Record<AdminDevice["stage"], string> = { STOCK: "Em stock", SHIPPED: "Enviado", ASSOCIATED: "Associado" };

type Action =
  | { kind: "create" }
  | { kind: "ship"; device: AdminDevice }
  | { kind: "restock"; device: AdminDevice }
  | { kind: "delete"; device: AdminDevice }
  | { kind: "issue"; device: AdminDevice }
  | { kind: "revoke"; device: AdminDevice };

type SortKey = "createdAt" | "serial" | "plate" | "lastContactAt";

function SortHeader({ label, k, sort, dir, onSort }: { label: string; k: SortKey; sort: SortKey; dir: "asc" | "desc"; onSort: (k: SortKey) => void }) {
  const active = sort === k;
  return (
    <th aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className={`adm-sort${active ? " adm-sort-active" : ""}`} onClick={() => onSort(k)}>
        {label}<span aria-hidden="true">{active ? (dir === "asc" ? " ▲" : " ▼") : " ↕"}</span>
      </button>
    </th>
  );
}

// Lista de dispositivos; com detailId (/admin/dispositivos/<id>) mostra o detalhe desse dispositivo.
export default function DevicesTab({ detailId = null }: { detailId?: number | null }) {
  if (detailId) return <DeviceDetail id={detailId} onBack={() => navigate("/admin/dispositivos")} />;
  return <DeviceList />;
}

function DeviceList() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<SortKey>("createdAt");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [data, setData] = useState<Page<AdminDevice> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [serial, setSerial] = useState("");
  const [days, setDays] = useState(30);
  const [reference, setReference] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await adminApi.devices({ q, status, page, sort, dir }));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar os dispositivos.");
    }
  }, [q, status, page, sort, dir]);

  useEffect(() => {
    const timer = window.setTimeout(load, q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [load, q]);

  function onSort(k: SortKey) {
    if (k === sort) setDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSort(k); setDir(k === "serial" || k === "plate" ? "asc" : "desc"); }
    setPage(1);
  }

  function openCreate() {
    setSerial("");
    setDays(30);
    setAction({ kind: "create" });
  }

  return (
    <div className="adm-tab">
      <div className="adm-toolbar">
        <input
          className="adm-search"
          type="search"
          placeholder="Procurar por série, matrícula ou email do dono"
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
          aria-label="Procurar dispositivos"
        />
        <select className="adm-select" value={`${sort}:${dir}`} onChange={(e) => { const [k, d2] = e.target.value.split(":"); setSort(k as SortKey); setDir(d2 as "asc" | "desc"); setPage(1); }} aria-label="Ordenar">
          <option value="createdAt:desc">Mais recentes</option>
          <option value="createdAt:asc">Mais antigos</option>
          <option value="lastContactAt:desc">Último contacto</option>
          <option value="serial:asc">Série (A–Z)</option>
          <option value="plate:asc">Matrícula (A–Z)</option>
        </select>
        <select className="adm-select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filtrar por estado">
          <option value="">Todos</option>
          <option value="online">Ligados</option>
          <option value="offline">Sem contacto recente</option>
          <option value="stock">Em stock</option>
          <option value="shipped">Enviados (por associar)</option>
          <option value="unclaimed">Por associar</option>
          <option value="claimed">Associados</option>
        </select>
        <button type="button" className="cc-primary-button adm-toolbar-primary" onClick={openCreate}>+ Novo dispositivo</button>
      </div>

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

      {data && data.items.length === 0 && <div className="adm-empty">Nenhum dispositivo encontrado.</div>}

      {data && data.items.length > 0 && (
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <SortHeader label="Dispositivo" k="serial" sort={sort} dir={dir} onSort={onSort} />
                <th>Estado</th>
                <SortHeader label="Veículo e dono" k="plate" sort={sort} dir={dir} onSort={onSort} />
                <SortHeader label="Último contacto" k="lastContactAt" sort={sort} dir={dir} onSort={onSort} />
                <th>Associação</th>
                <th aria-label="Ações" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((d) => (
                <tr key={d.id}>
                  <td data-label="Dispositivo">
                    <a href={`/admin/dispositivos/${d.id}`} className="adm-serial adm-serial-link" onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      navigate(`/admin/dispositivos/${d.id}`);
                    }}>{d.serial}</a>
                    <span className="adm-sub">criado {formatDate(d.createdAt)}{d.provisioned ? " · token emitido" : ""}</span>
                    <span className={`adm-stage adm-stage-${d.stage.toLowerCase()}`}>{STAGE_LABEL[d.stage]}</span>
                    {d.stage === "SHIPPED" && d.shipping.shippedAt && (
                      <span className="adm-sub">em {formatDate(d.shipping.shippedAt)}{d.shipping.reference ? ` · ${d.shipping.reference}` : ""}</span>
                    )}
                  </td>
                  <td data-label="Estado">
                    <span className={`adm-pill ${d.online ? "adm-pill-ok" : d.lastContactAt ? "adm-pill-warn" : "adm-pill-idle"}`}>
                      <span className="adm-dot" />{d.online ? "Ligado" : d.lastContactAt ? "Sem contacto" : "Nunca ligou"}
                    </span>
                  </td>
                  <td data-label="Veículo e dono">
                    {d.vehicle ? (
                      <>
                        <strong>{d.vehicle.plate}</strong> <span className="adm-sub-inline">{d.vehicle.brand} {d.vehicle.model}</span>
                        <span className="adm-sub">{d.vehicle.owner.email}</span>
                      </>
                    ) : <span className="adm-muted">—</span>}
                  </td>
                  <td data-label="Último contacto">
                    {timeAgo(d.lastContactAt)}
                    {d.lastGnssAt && <span className="adm-sub">GPS {timeAgo(d.lastGnssAt)}</span>}
                  </td>
                  <td data-label="Associação">
                    <span className={`adm-claim adm-claim-${d.claim.state.toLowerCase()}`}>{CLAIM_LABEL[d.claim.state]}</span>
                    {d.claim.state === "ACTIVE" && d.claim.expiresAt && <span className="adm-sub">até {formatDate(d.claim.expiresAt)}</span>}
                    {d.claim.state === "USED" && d.claim.usedAt && <span className="adm-sub">em {formatDate(d.claim.usedAt)}</span>}
                  </td>
                  <td className="adm-actions">
                    <button type="button" className="adm-action" onClick={() => navigate(`/admin/dispositivos/${d.id}`)}>Detalhe</button>
                    {!d.vehicle && (
                      <>
                        <button type="button" className="adm-action" onClick={() => { setDays(30); setAction({ kind: "issue", device: d }); }}>
                          {d.claim.state === "ACTIVE" ? "Novo código" : "Gerar código"}
                        </button>
                        {d.stage === "STOCK" ? (
                          <button type="button" className="adm-action" onClick={() => { setReference(""); setAction({ kind: "ship", device: d }); }}>Marcar enviado</button>
                        ) : (
                          <button type="button" className="adm-action" onClick={() => setAction({ kind: "restock", device: d })}>Voltar a stock</button>
                        )}
                        <button type="button" className="adm-action adm-action-danger" onClick={() => setAction({ kind: "delete", device: d })}>Eliminar</button>
                        {d.claim.state !== "NONE" && (
                          <button type="button" className="adm-action adm-action-danger" onClick={() => setAction({ kind: "revoke", device: d })}>Revogar</button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} noun="dispositivos" />}

      {action?.kind === "create" && (
        <PinDialog
          title="Novo dispositivo"
          lead={<p>Cria um dispositivo e o primeiro código de associação. O dono usa a série e o código ao registar o veículo na app.</p>}
          confirmLabel="Criar dispositivo"
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            const result = await adminApi.createDevice({ pin, serial: serial.trim() || undefined, expiresDays: days });
            setAction(null);
            setIssued(result);
            void load();
          }}
        >
          <div className="cc-field-grid">
            <label className="cc-field">
              <span>Número de série <em>(vazio = automático)</em></span>
              <input className="cc-mono" value={serial} onChange={(e) => setSerial(e.target.value.toUpperCase())} placeholder="SX-XXXXXXXXXX" maxLength={32} />
            </label>
            <DaysField days={days} onDays={setDays} />
          </div>
        </PinDialog>
      )}

      {action?.kind === "issue" && (
        <PinDialog
          title="Gerar código de associação"
          lead={<p>Gera um código novo para <code>{action.device.serial}</code>.{action.device.claim.state === "ACTIVE" && " O código atual deixa de funcionar."}</p>}
          confirmLabel="Gerar código"
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            const result = await adminApi.issueCode(action.device.id, { pin, expiresDays: days });
            setAction(null);
            setIssued(result);
            void load();
          }}
        >
          <DaysField days={days} onDays={setDays} />
        </PinDialog>
      )}

      {action?.kind === "ship" && (
        <PinDialog
          title="Marcar como enviado"
          lead={<p><code>{action.device.serial}</code> sai do stock. Confirme que a etiqueta com o código vai dentro da caixa{action.device.claim.state !== "ACTIVE" ? " (este dispositivo ainda não tem um código ativo: gere um antes de enviar)" : ""}.</p>}
          confirmLabel="Marcar enviado"
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            await adminApi.ship(action.device.id, pin, reference.trim() || undefined);
            setAction(null);
            void load();
          }}
        >
          <label className="cc-field">
            <span>Referência da encomenda <em>(opcional, sem dados pessoais)</em></span>
            <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} placeholder="Ex.: ENC-2026/001" />
          </label>
        </PinDialog>
      )}

      {action?.kind === "restock" && (
        <PinDialog
          title="Voltar a stock"
          lead={<p><code>{action.device.serial}</code> volta a ficar em stock (por exemplo, uma devolução). O código de associação não muda; revogue-o se a caixa foi aberta.</p>}
          confirmLabel="Voltar a stock"
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            await adminApi.restock(action.device.id, pin);
            setAction(null);
            void load();
          }}
        />
      )}

      {action?.kind === "delete" && (
        <PinDialog
          title="Eliminar dispositivo"
          lead={<p><code>{action.device.serial}</code> é apagado da plataforma. Só é possível se não estiver associado e nunca tiver comunicado de forma cifrada (esse histórico é prova e fica guardado). Fica registado na auditoria.</p>}
          confirmLabel="Eliminar"
          danger
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            await adminApi.deleteDevice(action.device.id, pin);
            setAction(null);
            void load();
          }}
        />
      )}

      {action?.kind === "revoke" && (
        <PinDialog
          title="Revogar código"
          lead={<p>O código de <code>{action.device.serial}</code> deixa de funcionar. Pode gerar outro depois.</p>}
          confirmLabel="Revogar"
          danger
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            await adminApi.revokeCode(action.device.id, pin);
            setAction(null);
            void load();
          }}
        />
      )}

      {issued && <IssuedCodeDialog issued={issued} onClose={() => setIssued(null)} />}
    </div>
  );
}

function DaysField({ days, onDays }: { days: number; onDays: (n: number) => void }) {
  return (
    <label className="cc-field">
      <span>Validade do código</span>
      <select value={days} onChange={(e) => onDays(Number(e.target.value))}>
        <option value={7}>7 dias</option>
        <option value={30}>30 dias</option>
        <option value={90}>90 dias</option>
        <option value={365}>1 ano</option>
      </select>
    </label>
  );
}
