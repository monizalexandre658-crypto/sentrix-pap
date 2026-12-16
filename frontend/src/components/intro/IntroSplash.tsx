import { useEffect, useRef, type CSSProperties } from "react";
import emblem from "../../assets/sentrix-emblem.webp";
import logo from "../../assets/sentrix-logo-intro.webp";
import "./intro-splash.css";

/** Duração total (ms) — tem de bater com a linha do tempo em intro-splash.css. */
const TOTAL_MS = 5400;
const REDUCED_MS = 1600;
const SLOGAN = "Segurança, sempre consigo.";

// Partículas que convergem para formar o símbolo (posições fixas: a abertura é sempre igual).
const PARTICLES = Array.from({ length: 28 }, (_, i) => {
  const angle = (i / 28) * Math.PI * 2 + (i % 3) * 0.35;
  const dist = 34 + ((i * 37) % 26);           // vmin
  return {
    x: Math.cos(angle) * dist,
    y: Math.sin(angle) * dist * 0.8,
    delay: (i % 7) * 35,
    size: 2 + (i % 3),
  };
});

// Estrelas do céu (por cima do horizonte).
const STARS = Array.from({ length: 46 }, (_, i) => ({
  x: (i * 61.8) % 100,
  y: ((i * 37.3) % 44) + 1,
  s: i % 5 === 0 ? 2 : 1,
  d: (i % 9) * 0.35,
}));

interface IntroSplashProps {
  onDone: () => void;
}

/**
 * Abertura da app (antes do login): partículas formam o símbolo, que gira 3 vezes com reflexo de luz, cai para
 * trás com uma onda de choque e torna-se uma estrada viva (rastos de faróis, olhos-de-gato, aurora); por fim o
 * logotipo sobe com um brilho a percorrer o metal e o slogan revela-se letra a letra.
 * Toque em qualquer sítio (ou Esc / Enter / "Saltar") para passar à frente.
 */
export default function IntroSplash({ onDone }: IntroSplashProps) {
  const doneRef = useRef(false);

  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(finish, reduced ? REDUCED_MS : TOTAL_MS);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter" || event.key === " ") finish();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function finish() {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone();
  }

  const maskVars = { "--sx-emblem": `url(${emblem})`, "--sx-logo": `url(${logo})` } as CSSProperties;

  return (
    <div className="sx-intro" onClick={finish} role="presentation" style={maskVars}>
      <div className="sx-intro-camera" aria-hidden="true">
        <div className="sx-intro-sky">
          {STARS.map((s, i) => (
            <span key={i} style={{ left: `${s.x}%`, top: `${s.y}%`, width: s.s, height: s.s, animationDelay: `${s.d}s` }} />
          ))}
        </div>
        <div className="sx-intro-aurora" />
        <div className="sx-intro-halo" />

        <div className="sx-intro-stage">
          <div className="sx-intro-road">
            <div className="sx-intro-asphalt" />
            <div className="sx-intro-trails sx-intro-trails-in" />
            <div className="sx-intro-trails sx-intro-trails-out" />
            <div className="sx-intro-dashes" />
            <div className="sx-intro-cats" />
            <div className="sx-intro-edges" />
          </div>
        </div>
        <div className="sx-intro-horizon" />
        <div className="sx-intro-shock" />

        <div className="sx-intro-particles">
          {PARTICLES.map((p, i) => (
            <span
              key={i}
              style={{
                "--px": `${p.x}vmin`, "--py": `${p.y}vmin`, width: p.size, height: p.size, animationDelay: `${p.delay}ms`,
              } as CSSProperties}
            />
          ))}
        </div>

        <div className="sx-intro-emblem-wrap">
          <div className="sx-intro-spin">
            <img className="sx-intro-emblem sx-intro-ghost sx-intro-ghost-2" src={emblem} alt="" draggable={false} />
            <img className="sx-intro-emblem sx-intro-ghost sx-intro-ghost-1" src={emblem} alt="" draggable={false} />
            <img className="sx-intro-emblem" src={emblem} alt="" draggable={false} />
            <div className="sx-intro-shine" />
          </div>
          <div className="sx-intro-flare" />
        </div>

        <div className="sx-intro-brand">
          <div className="sx-intro-logo-wrap">
            <img className="sx-intro-logo" src={logo} alt="" draggable={false} />
            <div className="sx-intro-logo-shine" />
          </div>
          <p className="sx-intro-slogan">
            {Array.from(SLOGAN).map((ch, i) => (
              <span key={i} style={{ animationDelay: `${3.45 + i * 0.028}s` }}>{ch === " " ? " " : ch}</span>
            ))}
          </p>
        </div>
        <div className="sx-intro-vignette" />
      </div>

      <span className="sx-intro-sr" role="status">SentriX. {SLOGAN}</span>
      <button
        type="button"
        className="sx-intro-skip"
        onClick={(event) => { event.stopPropagation(); finish(); }}
      >
        Saltar
      </button>
    </div>
  );
}
