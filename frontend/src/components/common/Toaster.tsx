import { useEffect, useState } from "react";
import { dismissToast, subscribeToasts, type ToastItem } from "../../lib/toast";
import DrawnCheck from "./DrawnCheck";
import Icon from "./Icon";
import "./feedback.css";

const ICON = { error: "alert", info: "info" } as const;

/** Mostra os toasts. Montado uma vez na App, fora da área que fica inerte com o ecrã de PIN. */
export default function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => subscribeToasts(setItems), []);
  return (
    // Duas regiões: os erros são anunciados de imediato (alert); o resto quando o leitor de ecrã estiver livre.
    <div className="sx-toaster">
      {(["error", "other"] as const).map((group) => (
        <div key={group} className="sx-toast-region" role={group === "error" ? "alert" : "status"} aria-live={group === "error" ? "assertive" : "polite"}>
          {items.filter((t) => (group === "error") === (t.kind === "error")).map((t) => (
            <div key={t.id} className={`sx-toast sx-toast-${t.kind}`}>
              {t.kind === "success" ? <DrawnCheck size={22} /> : <Icon name={ICON[t.kind]} size={18} />}
              <p>{t.message}</p>
              <button type="button" className="sx-toast-close" onClick={() => dismissToast(t.id)} aria-label="Fechar aviso">
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
