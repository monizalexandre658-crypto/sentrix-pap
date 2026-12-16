import { Fragment, useCallback, useEffect, useState } from "react";
import { adminApi, formatDate, type AuditEntry, type Page } from "../../services/admin";
import { ApiError } from "../../services/api";
import Pager from "./Pager";
import { auditFields, auditSummary } from "./auditDetails";

// Nomes legíveis das ações mais comuns; as restantes aparecem com o código.
const ACTION_LABEL: Record<string, string> = {
  DEVICE_CLAIM: "Associação de dispositivo",
  DEVICE_CLAIM_VALIDATE: "Validação de associação",
  THEFT_DECLARED: "Roubo declarado",
  THEFT_CLEARED: "Roubo terminado",
  PIN_CHECK: "Verificação de PIN",
  PIN_CHANGED: "PIN alterado",
  VEHICLE_DELETED: "Veículo eliminado",
  VEHICLE_DOCUMENT_COMPARED: "Documento comparado",
  EMERGENCY_REPORT: "Relatório de emergência",
  THEFT_REPORT_SHARED: "Relatório de roubo partilhado",
  PASSWORD_RESET_REQUESTED: "Recuperação de palavra-passe pedida",
  PASSWORD_RESET: "Palavra-passe redefinida",
  DEVICE_SILENCE_ALERT: "Alerta: dispositivo em silêncio",
  DEVICE_JAMMING_ALERT: "Alerta: interferência GNSS",
  VEHICLE_MODE_CHANGED: "Modo alterado",
  VEHICLE_MODE_ALERT: "Alerta do modo",
  DEVICE_SENSOR_ALERT: "Alerta de sensor",
  PHONE_KEY_REGISTERED: "Chave do telemóvel registada",
  PHONE_KEY_REVOKED: "Chave do telemóvel revogada",
  GUARDIAN_ADDED: "Contacto de confiança adicionado",
  GUARDIAN_REMOVED: "Contacto de confiança removido",
  DURESS_PIN_SET: "PIN de coação definido",
  DURESS_TRIGGERED: "PIN de coação usado",
  DURESS_CLEARED: "Coação terminada",
  ALERT_ACKNOWLEDGED: "Alerta confirmado",
  ALERT_ESCALATED: "Alerta escalado",
  ADMIN_ACCESS_DENIED: "Admin: acesso recusado",
  ADMIN_DEVICE_CREATED: "Admin: dispositivo criado",
  ADMIN_CLAIM_CODE_ISSUED: "Admin: código gerado",
  ADMIN_CLAIM_CODE_REVOKED: "Admin: código revogado",
  ADMIN_USER_SUSPENDED: "Admin: conta suspensa",
  ADMIN_USER_REACTIVATED: "Admin: conta reativada",
  ADMIN_USER_EMAIL_VERIFIED: "Admin: email verificado",
  ADMIN_USER_ROLE_CHANGED: "Admin: perfil alterado",
  ADMIN_FLEET_VIEWED: "Admin: frota consultada",
  ADMIN_DEVICE_VIEWED: "Admin: dispositivo consultado",
  ADMIN_VEHICLE_VIEWED: "Admin: veículo consultado",
  ADMIN_DEVICE_DELETED: "Admin: dispositivo eliminado",
  ADMIN_DEVICE_LOOKUP: "Consulta de dispositivo",
  ADMIN_DEVICE_SHIPPED: "Admin: dispositivo enviado",
  ADMIN_INCIDENT_ASSIGNED: "Ocorrência atribuída",
  ADMIN_INCIDENT_NOTE: "Nota na ocorrência",
  ADMIN_INCIDENT_RESOLVED: "Ocorrência fechada",
  ADMIN_INSTALLER_CREATED: "Admin: instalador criado",
  ADMIN_INSTALLER_CREDENTIALS_RESET: "Admin: credenciais do instalador repostas",
  ADMIN_LOGIN: "Entrada da equipa",
  ADMIN_SESSION_OPENED: "Administração aberta",
  BOOKING_REQUESTED: "Marcação pedida",
  BOOKING_CONFIRMED: "Marcação confirmada",
  DEVICE_ANOMALY_OPENED: "Problema no dispositivo",
  DEVICE_SECURITY: "Segurança do dispositivo",
  DEVICE_VISIT_REQUESTED: "Visita do técnico pedida",
  DOCUMENT_DOWNLOADED: "Documento descarregado",
  IMMOBILIZER_LOCK_REQUESTED: "Bloqueio do arranque pedido",
  IMMOBILIZER_UNLOCK_REQUESTED: "Desbloqueio do arranque pedido",
  INCIDENT_OPENED: "Ocorrência aberta",
  INCIDENT_ESCALATED: "Ocorrência agravada",
  INSTALLATION_ACCEPTED_BY_CUSTOMER: "Instalação aceite pelo cliente",
  INSTALLATION_ASSIGNED: "Instalação atribuída",
  INSTALLATION_CANCELLED: "Instalação cancelada",
  INSTALLATION_CERTIFICATE: "Certificado de instalação",
  INSTALLATION_COMPLETED: "Instalação concluída",
  INSTALLATION_REACTIVATED: "Instalação reativada",
  INSTALLATION_STARTED: "Instalação iniciada",
  INSTALLATION_TASK_ACCEPTED: "Tarefa de instalação aceite",
  INSTALLATION_TESTED: "Instalação testada",
  INSTALLER_ACCOUNT_SETUP: "Conta do instalador configurada",
  INSTALLER_PHOTO_UPDATED: "Foto do instalador alterada",
  OCCUPANT_ALERT_OPENED: "Ocupante: alerta aberto",
  OCCUPANT_ALERT_RESOLVED: "Ocupante: alerta resolvido",
  OCCUPANT_ALERT_STEP: "Ocupante: aviso enviado",
  ORDER_CREATED: "Encomenda criada",
  ORDER_PAID: "Encomenda paga",
  ORDER_CANCELLED: "Encomenda cancelada",
  ORDER_DELETED: "Encomenda eliminada",
  PAYMENT_DETAILS_UPDATED: "Dados de pagamento alterados",
  PAYMENT_PROOF_UPLOADED: "Comprovativo enviado",
  PRICES_UPDATED: "Preços alterados",
  PUSH_TOKEN_REGISTERED: "Notificações ativadas",
  STAFF_ACCOUNT_CREATED: "Conta da equipa criada",
  STAFF_ACCOUNT_RESET: "Conta da equipa reposta",
  SUBSCRIPTION_STARTED: "Anuidade iniciada",
  SUBSCRIPTION_RENEWED: "Anuidade renovada",
};

const label = (action: string) => ACTION_LABEL[action] ?? action;
const isAlert = (a: string) => a.endsWith("_ALERT") || a === "DURESS_TRIGGERED" || a === "THEFT_DECLARED" || a === "ADMIN_ACCESS_DENIED";
const isBad = (o: string) => o !== "OK" && o !== "SUCCESS" && o !== "SENT";

export default function AuditTab() {
  const [action, setAction] = useState("");
  const [userId, setUserId] = useState("");
  const [from, setFrom] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<(Page<AuditEntry> & { actions: string[] }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminApi.audit({
        action: action || undefined,
        userId: userId || undefined,
        from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
        page,
      }));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível carregar a auditoria.");
    }
  }, [action, userId, from, page]);

  useEffect(() => {
    const timer = window.setTimeout(load, userId ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [load, userId]);

  return (
    <div className="adm-tab">
      <div className="adm-toolbar">
        <select className="adm-select adm-select-wide" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} aria-label="Filtrar por ação">
          <option value="">Todas as ações</option>
          {(data?.actions ?? []).map((a) => <option key={a} value={a}>{label(a)}</option>)}
        </select>
        <input
          className="adm-search adm-search-narrow"
          inputMode="numeric"
          placeholder="ID do utilizador"
          value={userId}
          onChange={(e) => { setUserId(e.target.value.replace(/\D/g, "")); setPage(1); }}
          aria-label="Filtrar por ID do utilizador"
        />
        <label className="adm-date">
          <span>Desde</span>
          <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        </label>
        {(action || userId || from) && (
          <button type="button" className="cc-button" onClick={() => { setAction(""); setUserId(""); setFrom(""); setPage(1); }}>Limpar</button>
        )}
      </div>

      {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
      {data && data.items.length === 0 && <div className="adm-empty">Sem registos para estes filtros.</div>}

      {data && data.items.length > 0 && (
        <div className="adm-table-wrap">
          <table className="adm-table adm-audit">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Ação</th>
                <th>Resultado</th>
                <th>Quem</th>
                <th>Alvo</th>
                <th aria-label="Detalhes" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((e) => (
                <Fragment key={e.id}>
                  <tr className={isAlert(e.action) ? "adm-row-alert" : undefined}>
                    <td data-label="Quando"><span className="adm-mono">{formatDate(e.createdAt)}</span></td>
                    <td data-label="Ação">
                      {label(e.action)}
                      {ACTION_LABEL[e.action] && <span className="adm-sub adm-mono">{e.action}</span>}
                    </td>
                    <td data-label="Resultado"><span className={`adm-outcome${isBad(e.outcome) ? " adm-outcome-bad" : ""}`}>{e.outcome}</span></td>
                    <td data-label="Quem">
                      {e.userId ? (
                        <button type="button" className="adm-linkish" onClick={() => { setUserId(String(e.userId)); setPage(1); }} title="Filtrar por este utilizador">
                          {e.userEmail ?? `#${e.userId}`}
                        </button>
                      ) : <span className="adm-muted">sistema</span>}
                    </td>
                    <td data-label="Alvo" className="adm-mono">
                      {[e.vehicleId && `veículo #${e.vehicleId}`, e.deviceId && `dispositivo #${e.deviceId}`].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className="adm-actions">
                      {e.metadata != null && (
                        <button type="button" className="adm-action" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>
                          {open === e.id ? "Fechar" : "Detalhes"}
                        </button>
                      )}
                    </td>
                  </tr>
                  {open === e.id && (
                    <tr className="adm-detail-row">
                      <td colSpan={6}>
                        {(() => {
                          const m = (e.metadata && typeof e.metadata === "object" && !Array.isArray(e.metadata)) ? e.metadata as Record<string, unknown> : null;
                          if (!m) return <pre className="adm-json">{JSON.stringify(e.metadata, null, 2)}</pre>;
                          const summary = auditSummary(e.action, m);
                          return (
                            <div className="adm-audit-detail">
                              {summary && <p className="adm-audit-summary">{summary}</p>}
                              <dl className="adm-audit-fields">
                                {auditFields(m).map((f) => (
                                  <div key={f.key}><dt>{f.label}</dt><dd>{f.value}</dd></div>
                                ))}
                              </dl>
                              <details className="adm-audit-raw">
                                <summary>Dados técnicos</summary>
                                <pre className="adm-json">{JSON.stringify(e.metadata, null, 2)}</pre>
                              </details>
                            </div>
                          );
                        })()}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} noun="registos" />}
    </div>
  );
}
