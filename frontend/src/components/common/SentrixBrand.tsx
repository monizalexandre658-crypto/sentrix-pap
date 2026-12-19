import { LETTERS, LETTER_X, MARK, MARK_SMALL } from "./sentrix-brand-paths";
import "./sentrix-brand.css";

// Marca da SentriX: um só traço que é S e X dentro de um círculo (raios 12 e 8, espessura 4, folga 2, diagonais a 45°).
// A cor vem do tema (ver sentrix-brand.css).

interface BrandProps {
  className?: string;
  /** Texto para leitores de ecrã; sem ele, a marca é só decoração. */
  label?: string;
}

const a11y = (label?: string) => (label ? { role: "img", "aria-label": label } : { "aria-hidden": true as const });
const cls = (className?: string) => `sx-brand${className ? ` ${className}` : ""}`;

/** Só o símbolo. `size` em píxeis; sem ele, o tamanho vem do CSS. */
export function SentrixMark({ className, label, size }: BrandProps & { size?: number }) {
  return (
    <svg viewBox="-12 -12 24 24" width={size} height={size} className={cls(className)} {...a11y(label)}>
      <path d={size !== undefined && size <= 24 ? MARK_SMALL : MARK} />
    </svg>
  );
}

function Word({ transform }: { transform: string }) {
  return (
    <g transform={transform}>
      <path d={LETTERS} />
      <path d={LETTER_X} className="sx-brand-x" />
    </g>
  );
}

/** Símbolo e nome: por baixo ("vertical") ou ao lado ("horizontal"). */
export function SentrixLogo({ className, label, layout = "vertical" }: BrandProps & { layout?: "vertical" | "horizontal" }) {
  return layout === "vertical" ? (
    <svg viewBox="-21.386 -12 42.772 35.2" className={cls(className)} {...a11y(label)}>
      <path d={MARK} />
      <Word transform="translate(-21.386 17) scale(0.62)" />
    </svg>
  ) : (
    <svg viewBox="-12 -12 114.234 24" className={cls(className)} {...a11y(label)}>
      <path d={MARK} />
      <Word transform="translate(16 -6.25) scale(1.25)" />
    </svg>
  );
}
