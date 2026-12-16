import type { CheckGroup, CheckStatus, DiagnosticCheck } from "../../services/admin";
import Icon, { type IconName } from "../common/Icon";

// Verificações do diagnóstico, agrupadas e com uma cor por estado:
// verde = Normal, amarelo = Atenção, vermelho = Falha, cinzento = Sem dados.
export const STATUS_LABEL: Record<CheckStatus, string> = { OK: "Normal", WARN: "Atenção", FAIL: "Falha", NODATA: "Sem dados" };
export const STATUS_CLASS: Record<CheckStatus, string> = { OK: "ok", WARN: "warn", FAIL: "alert", NODATA: "idle" };

const GROUP: Record<CheckGroup, { label: string; icon: IconName }> = {
  COMMS: { label: "Comunicação", icon: "pulse" },
  POWER: { label: "Alimentação", icon: "bell" },
  NETWORK: { label: "Rede móvel", icon: "route" },
  GNSS: { label: "GNSS", icon: "locate" },
  STORAGE: { label: "Armazenamento", icon: "cube" },
  SENSORS: { label: "Sensores", icon: "chip" },
  SYSTEM: { label: "Sistema", icon: "refresh" },
  SECURITY: { label: "Segurança", icon: "key" },
};
const ORDER: CheckGroup[] = ["COMMS", "POWER", "NETWORK", "GNSS", "STORAGE", "SENSORS", "SYSTEM", "SECURITY"];

export function StatusPill({ status }: { status: CheckStatus }) {
  return <span className={`adm-diag-pill adm-diag-${STATUS_CLASS[status]}`}><span className="adm-dot" />{STATUS_LABEL[status]}</span>;
}

export default function DiagnosticChecks({ checks }: { checks: DiagnosticCheck[] }) {
  return (
    <div className="adm-diag-groups">
      {ORDER.map((g) => {
        const items = checks.filter((c) => c.group === g);
        if (items.length === 0) return null;
        return (
          <section key={g} className="adm-diag-group" aria-label={GROUP[g].label}>
            <header><Icon name={GROUP[g].icon} size={15} /><span className="adm-kicker">{GROUP[g].label}</span></header>
            <ul>
              {items.map((c) => (
                <li key={c.id} className={`adm-diag-row adm-diag-row-${STATUS_CLASS[c.status]}`}>
                  <span className="adm-diag-name">{c.label}</span>
                  <span className="adm-diag-value">{c.value ?? "—"}</span>
                  <StatusPill status={c.status} />
                  <span className="adm-diag-detail">{c.detail}</span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
