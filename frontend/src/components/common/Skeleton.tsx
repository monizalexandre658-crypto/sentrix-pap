import "./feedback.css";

// Esqueleto de carregamento: a forma do que vai aparecer, em vez de "A carregar…". O leitor de ecrã ouve só a
// frase em `label`; as barras são decoração.
interface Props {
  /** Quantas linhas (lista) ou cartões. */
  count?: number;
  /** "list": linhas de lista; "card": cartões com título e duas linhas; "block": um bloco (ficha ou painel). */
  variant?: "list" | "card" | "block";
  label?: string;
  className?: string;
}

export default function Skeleton({ count = 3, variant = "list", label = "A carregar…", className = "" }: Props) {
  return (
    <div className={`sx-skeleton sx-skeleton-${variant} ${className}`.trim()} role="status" aria-busy="true">
      <span className="sx-visually-hidden">{label}</span>
      {variant === "block" ? (
        <div className="sx-skel-card" aria-hidden="true">
          <span className="sx-skel-bar sx-skel-title" />
          <span className="sx-skel-bar" />
          <span className="sx-skel-bar sx-skel-short" />
          <span className="sx-skel-bar" />
          <span className="sx-skel-bar sx-skel-short" />
        </div>
      ) : (
        Array.from({ length: count }, (_, i) => variant === "card" ? (
          <div key={i} className="sx-skel-card" aria-hidden="true">
            <span className="sx-skel-bar sx-skel-title" />
            <span className="sx-skel-bar" />
            <span className="sx-skel-bar sx-skel-short" />
          </div>
        ) : (
          <div key={i} className="sx-skel-row" aria-hidden="true">
            <span className="sx-skel-dot" />
            <span className="sx-skel-lines">
              <span className="sx-skel-bar" />
              <span className="sx-skel-bar sx-skel-short" />
            </span>
          </div>
        ))
      )}
    </div>
  );
}
