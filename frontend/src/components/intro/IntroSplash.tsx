import { useEffect, useRef, type CSSProperties } from "react";
import { LETTERS, LETTER_X, MARK } from "../common/sentrix-brand-paths";
import "./intro-splash.css";

/** Momento (ms) em que o logótipo parte para o seu lugar; tem de bater com a linha do tempo em intro-splash.css. */
const EXIT_AT_MS = 2750;
const EXIT_MS = 680;
const SKIP_MS = 180;
const REDUCED_MS = 1300;
const SLOGAN = "Segurança, sempre consigo.";

// O símbolo é um só traço: gancho de cima, arco, diagonal, arco de baixo e gancho. Este é o eixo por onde a luz passa.
const STROKE = "M2.3 -2.3L7.071 -7.071A10 10 0 0 0 -7.071 -7.071L7.071 7.071A10 10 0 0 1 -7.071 7.071L-2.3 2.3";

// As letras num só caminho: separa-as para entrarem uma a uma (o R tem dois pedaços).
const PIECES = LETTERS.split(/(?=M)/);
const WORD = [PIECES[0], PIECES[1], PIECES[2], PIECES[3], PIECES[4] + PIECES[5], PIECES[6]];
// O X: a diagonal inteira e as duas metades da outra, que se encontram ao centro.
const X_PIECES = LETTER_X.split(/(?=M)/);
const X_FROM = ["-10px, -10px", "10px, -10px", "-10px, 10px"];

// Onde o logótipo aterra: entrada (telemóvel) ou página inicial (computador). O desenho e a proporção são os mesmos.
const TARGETS = ".login-form-logo-img, .landing-scope-logo";

function findTarget(): SVGElement | null {
  return Array.from(document.querySelectorAll<SVGElement>(TARGETS)).find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
  }) ?? null;
}

interface IntroSplashProps {
  onDone: () => void;
}

/**
 * Abertura da app (antes do login): um traço de luz desenha o símbolo de uma só vez, um anel de proteção abre-se,
 * o nome assenta por baixo com o X a fechar, e o logótipo segue até ao seu lugar no ecrã que está por trás.
 * Toque em qualquer sítio (ou Esc / Enter / "Saltar") para passar à frente.
 */
export default function IntroSplash({ onDone }: IntroSplashProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const logoRef = useRef<HTMLDivElement>(null);
  const skipRef = useRef<() => void>(() => {});
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let target: SVGElement | null = null;
    let leaving = false;
    let endTimer = 0;

    const leave = (ms: number, fly: boolean) => {
      if (leaving) return;
      leaving = true;
      window.clearTimeout(exitTimer);
      const root = rootRef.current;
      const logo = logoRef.current;
      target = fly ? findTarget() : null;
      if (root) {
        root.style.setProperty("--sx-exit", `${ms}ms`);
        root.classList.add(target ? "is-landing" : "is-leaving");
      }
      if (target && logo) {
        // O logótipo verdadeiro espera escondido; o da abertura vai ter com ele, ao píxel.
        const from = logo.getBoundingClientRect();
        const to = target.getBoundingClientRect();
        target.style.visibility = "hidden";
        logo.animate?.(
          [
            { transform: "none" },
            { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width})` },
          ],
          { duration: ms, easing: "cubic-bezier(0.65, 0, 0.15, 1)", fill: "forwards" },
        );
      }
      endTimer = window.setTimeout(() => {
        if (target) target.style.visibility = "";
        onDoneRef.current();
      }, ms);
    };

    const exitTimer = window.setTimeout(() => leave(reduced ? SKIP_MS : EXIT_MS, !reduced), reduced ? REDUCED_MS : EXIT_AT_MS);
    skipRef.current = () => leave(SKIP_MS, false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter" || event.key === " ") skipRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(exitTimer);
      window.clearTimeout(endTimer);
      window.removeEventListener("keydown", onKey);
      if (target) target.style.visibility = "";
    };
  }, []);

  return (
    <div ref={rootRef} className="sx-intro" onClick={() => skipRef.current()} role="presentation">
      <div className="sx-intro-bg" aria-hidden="true" />
      <div className="sx-intro-stage" aria-hidden="true">
        <div ref={logoRef} className="sx-intro-logo">
          <svg viewBox="-21.386 -12 42.772 35.2">
            <defs>
              <clipPath id="sx-intro-mark"><path d={MARK} /></clipPath>
              <clipPath id="sx-intro-word"><rect x="-1" y="-0.6" width="71" height="11.2" /></clipPath>
              {/* O traço, um nada mais largo do que o símbolo, revela-o à medida que avança. */}
              <mask id="sx-intro-reveal" maskUnits="userSpaceOnUse" x="-14" y="-14" width="28" height="28">
                <path className="sx-intro-stroke sx-intro-stroke-follow" d={STROKE} pathLength={1} />
              </mask>
            </defs>
            <g className="sx-intro-lift">
              <circle className="sx-intro-ring" r="12" />
              <g clipPath="url(#sx-intro-mark)">
                <path className="sx-intro-stroke sx-intro-stroke-lead" d={STROKE} pathLength={1} />
              </g>
              <path className="sx-intro-mark" d={MARK} mask="url(#sx-intro-reveal)" />
            </g>
            <g transform="translate(-21.386 17) scale(0.62)">
              <g clipPath="url(#sx-intro-word)">
                {WORD.map((d, i) => (
                  <path key={i} className="sx-intro-letter" d={d} style={{ animationDelay: `${1180 + i * 50}ms` }} />
                ))}
                {X_PIECES.map((d, i) => (
                  <path key={i} className="sx-intro-x" d={d} style={{ "--sx-from": X_FROM[i], animationDelay: `${1500 + (i ? 110 : 0)}ms` } as CSSProperties} />
                ))}
              </g>
            </g>
          </svg>
        </div>
        <p className="sx-intro-slogan">{SLOGAN}</p>
      </div>

      <span className="sx-intro-sr" role="status">SentriX. {SLOGAN}</span>
      <button
        type="button"
        className="sx-intro-skip"
        onClick={(event) => { event.stopPropagation(); skipRef.current(); }}
      >
        Saltar
      </button>
    </div>
  );
}
