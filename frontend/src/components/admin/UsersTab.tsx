import { useCallback, useEffect, useState } from "react";
import { adminApi, formatDate, type AdminUser, type Page } from "../../services/admin";
import { ApiError } from "../../services/api";
import { PinDialog } from "./AdminDialogs";
import Pager from "./Pager";
import { navigate } from "../../lib/navigation";

type Action = { kind: "suspend" | "reactivate" | "verify" | "demote"; user: AdminUser };

// Contas criadas em Instaladores (domínio próprio): geridas na ficha do instalador.
const isInstallerAccount = (u: AdminUser) => u.email.endsWith("@inst.sentrixguard.pt");

export default function UsersTab({ currentUserId }: { currentUserId: number | null }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page<AdminUser> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await adminApi.users({ q, status, page }));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar os utilizadores.");
    }
  }, [q, status, page]);

  useEffect(() => {
    const timer = window.setTimeout(load, q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [load, q]);

  return (
    <div className="adm-tab">
      <div className="adm-toolbar">
        <input
          className="adm-search"
          type="search"
          placeholder="Procurar por nome ou email"
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
          aria-label="Procurar utilizadores"
        />
        <select className="adm-select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filtrar por estado">
          <option value="">Todos</option>
          <option value="suspended">Suspensos</option>
          <option value="unverified">Email por verificar</option>
          <option value="installer">Instaladores</option>
          <option value="admin">Administradores</option>
        </select>
      </div>

      <p className="adm-note">Por privacidade, aqui não aparecem telefones, contactos de emergência, palavras-passe nem PINs. Os instaladores criam-se e gerem-se em <strong>Instaladores</strong>.</p>

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {data && data.items.length === 0 && <div className="adm-empty">Nenhum utilizador encontrado.</div>}

      {data && data.items.length > 0 && (
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th>Utilizador</th>
                <th>Estado</th>
                <th>Conta</th>
                <th>Veículos</th>
                <th>Criada</th>
                <th aria-label="Ações" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((u) => {
                const protectedRow = u.role === "ADMIN" || u.id === currentUserId;
                return (
                  <tr key={u.id} className={u.suspendedAt ? "adm-row-muted" : undefined}>
                    <td data-label="Utilizador">
                      <strong>{u.name}</strong>
                      {u.role === "ADMIN" && <span className="adm-badge">Admin</span>}
                      {u.role === "INSTALLER" && <span className="adm-badge adm-badge-quiet">Instalador</span>}
                      <span className="adm-sub">{u.email}</span>
                    </td>
                    <td data-label="Estado">
                      {u.suspendedAt ? (
                        <span className="adm-pill adm-pill-alert"><span className="adm-dot" />Suspensa</span>
                      ) : u.emailVerified ? (
                        <span className="adm-pill adm-pill-ok"><span className="adm-dot" />Ativa</span>
                      ) : (
                        <span className="adm-pill adm-pill-warn"><span className="adm-dot" />Email por verificar</span>
                      )}
                      {u.suspendedAt && <span className="adm-sub">desde {formatDate(u.suspendedAt)}</span>}
                    </td>
                    <td data-label="Conta">
                      {u.authProvider === "google" ? "Google" : "Email"}
                      <span className="adm-sub">{u.hasPin ? "PIN definido" : "sem PIN"}{u.guardians > 0 ? ` · ${u.guardians} contacto(s) de confiança` : ""}</span>
                    </td>
                    <td data-label="Veículos">{u.vehicles}</td>
                    <td data-label="Criada">{formatDate(u.createdAt)}</td>
                    <td className="adm-actions">
                      {isInstallerAccount(u) ? (
                        <button type="button" className="adm-action" onClick={() => navigate(`/admin/instaladores/${u.id}`)}>Ver ficha</button>
                      ) : protectedRow ? (
                        <span className="adm-muted adm-protected">{u.id === currentUserId ? "A sua conta" : "Protegida"}</span>
                      ) : (
                        <>
                          {!u.emailVerified && !u.suspendedAt && (
                            <button type="button" className="adm-action" onClick={() => setAction({ kind: "verify", user: u })}>Verificar email</button>
                          )}
                          {!u.suspendedAt && u.role === "INSTALLER" && (
                            <button type="button" className="adm-action" onClick={() => setAction({ kind: "demote", user: u })}>Retirar instalador</button>
                          )}
                          {u.suspendedAt ? (
                            <button type="button" className="adm-action" onClick={() => setAction({ kind: "reactivate", user: u })}>Reativar</button>
                          ) : (
                            <button type="button" className="adm-action adm-action-danger" onClick={() => { setReason(""); setAction({ kind: "suspend", user: u }); }}>Suspender</button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} noun="utilizadores" />}

      {action?.kind === "suspend" && (
        <PinDialog
          title="Suspender conta"
          lead={<p><strong>{action.user.email}</strong> perde o acesso imediatamente, incluindo sessões abertas. Os dados e veículos ficam guardados.</p>}
          confirmLabel="Suspender"
          danger
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            await adminApi.suspend(action.user.id, pin, reason.trim() || undefined);
            setAction(null);
            void load();
          }}
        >
          <label className="cc-field">
            <span>Motivo <em>(opcional, fica na auditoria)</em></span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Ex.: pedido do próprio, utilização abusiva" />
          </label>
        </PinDialog>
      )}

      {action?.kind === "reactivate" && (
        <PinDialog
          title="Reativar conta"
          lead={<p><strong>{action.user.email}</strong> volta a poder entrar na SentriX.</p>}
          confirmLabel="Reativar"
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            await adminApi.reactivate(action.user.id, pin);
            setAction(null);
            void load();
          }}
        />
      )}

      {action?.kind === "demote" && (
        <PinDialog
          title="Retirar perfil de instalador"
          lead={<p><strong>{action.user.email}</strong> volta a ser cliente: perde o acesso a /instalador já e volta a poder usar a app.</p>}
          confirmLabel="Retirar"
          danger
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            await adminApi.setRole(action.user.id, pin, "USER");
            setAction(null);
            void load();
          }}
        />
      )}

      {action?.kind === "verify" && (
        <PinDialog
          title="Verificar email manualmente"
          lead={<p>Marca <strong>{action.user.email}</strong> como verificado sem o código enviado por email. Use só se confirmou o endereço por outro meio.</p>}
          confirmLabel="Marcar como verificado"
          onClose={() => setAction(null)}
          onConfirm={async (pin) => {
            await adminApi.verifyEmail(action.user.id, pin);
            setAction(null);
            void load();
          }}
        />
      )}
    </div>
  );
}
