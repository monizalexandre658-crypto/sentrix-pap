import { useEffect, useRef, useState } from "react";

// Números que contam até ao valor (como nos painéis modernos): só na primeira vez e quando o valor muda.
// Aceita texto com números ("0/236"): cada número conta, o resto fica igual. Com "reduzir movimento", mostra logo o valor.
const DURATION = 900;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

function reduced() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export default function CountUp({ value }: { value: number | string }) {
  const text = String(value);
  const targets = (text.match(/\d+/g) ?? []).map(Number);
  const key = targets.join(",");
  const from = useRef<number[]>(targets.map(() => 0));
  const [shown, setShown] = useState<number[]>(() => (reduced() ? targets : targets.map(() => 0)));

  useEffect(() => {
    if (reduced() || targets.length === 0) { setShown(targets); from.current = targets; return; }
    const start = performance.now();
    const base = targets.map((_, i) => from.current[i] ?? 0);
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / DURATION);
      const k = easeOut(t);
      setShown(targets.map((v, i) => Math.round(base[i] + (v - base[i]) * k)));
      if (t < 1) raf = requestAnimationFrame(step);
      else from.current = targets;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  let i = 0;
  const out = text.replace(/\d+/g, () => String(shown[i++] ?? 0));
  // O leitor de ecrã lê o valor final, não a contagem.
  return <><span aria-hidden="true">{out}</span><span className="sx-sr-only">{text}</span></>;
}
