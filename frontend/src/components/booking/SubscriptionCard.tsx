import { useCallback, useEffect, useState } from "react";
import { euros, uploadSubscriptionProof, vehicleSubscription, type VehicleSubscription } from "../../services/bookings";
import Icon from "../common/Icon";
import PaymentProof from "./PaymentProof";

const DATE = new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeZone: "Europe/Lisbon" });

function useSubscription(vehicleId: number) {
  const [sub, setSub] = useState<VehicleSubscription | null>(null);
  const load = useCallback(async () => {
    try { setSub(await vehicleSubscription(vehicleId)); } catch { setSub(null); }
  }, [vehicleId]);
  useEffect(() => {
    let alive = true;
    vehicleSubscription(vehicleId).then((s) => { if (alive) setSub(s); }).catch(() => { if (alive) setSub(null); });
    return () => { alive = false; };
  }, [vehicleId]);
  return { sub, load };
}

function describe(sub: VehicleSubscription): string {
  const end = DATE.format(new Date(sub.paidUntil));
  if (sub.state === "LIMITED") return `Terminou em ${end}. O histórico e os relatórios novos estão limitados. A localização atual, o alerta de roubo e o SOS continuam ativos.`;
  if (sub.state === "GRACE") return `Terminou em ${end}. Renove até ${DATE.format(new Date(sub.limitedFrom))} para não perder o histórico e os relatórios.`;
  if (sub.state === "RENEWING") return `Paga até ${end}. Já pode renovar por mais um ano.`;
  return `Paga até ${end}. Depois, ${euros(sub.annualCents)} por ano, sem débito automático.`;
}

/** Anuidade do veículo, em Documentos. Sem subscrição não mostra nada. */
export default function SubscriptionCard({ vehicleId }: { vehicleId: number }) {
  const { sub, load } = useSubscription(vehicleId);
  if (!sub) return null;
  const tone = sub.state === "ACTIVE" ? "ok" : sub.state === "RENEWING" ? "info" : "warn";
  return (
    <section className={`bk-card bk-tone-${tone} bk-sub`} aria-label="Anuidade">
      <strong className="bk-when">Anuidade SentriX</strong>
      <p className="bk-line bk-faint">{describe(sub)}</p>
      {sub.cancelled && <p className="bk-line bk-faint">A renovação foi cancelada. Para voltar a renovar, contacte a SentriX.</p>}
      <PaymentProof order={sub.order} upload={(file, method) => uploadSubscriptionProof(vehicleId, file, method)} onChanged={() => void load()} />
    </section>
  );
}

/** Aviso no mapa só quando há uma renovação à espera do cliente. */
export function SubscriptionBanner({ vehicleId, onOpen }: { vehicleId: number; onOpen: () => void }) {
  const { sub } = useSubscription(vehicleId);
  const [hidden, setHidden] = useState(false);
  if (!sub?.order || sub.order.proofUploadedAt || sub.state === "ACTIVE" || hidden) return null;
  return (
    <div className="dc-banner dc-banner-sub" role="status">
      <Icon name="info" size={20} />
      <p><strong>Anuidade SentriX.</strong> {sub.state === "RENEWING" ? `Termina em ${DATE.format(new Date(sub.paidUntil))}.` : `Terminou em ${DATE.format(new Date(sub.paidUntil))}.`}</p>
      <button type="button" className="cc-primary-button" onClick={() => { setHidden(true); onOpen(); }}>Renovar</button>
      <button type="button" className="dc-banner-dismiss" onClick={() => setHidden(true)} aria-label="Fechar o aviso (lembrar mais tarde)">
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
