import { useEffect, useRef, useState, type TouchEvent } from "react";
import { Capacitor } from "@capacitor/core";
import emblem from "../../assets/sentrix-simbolo-volume.svg";
import "./welcome-tour.css";

type Spot = "welcome" | "map" | "tools" | "mode" | "security" | "menu" | "key" | "ai";

interface Slide {
  spot: Spot;
  kicker: string;
  title: string;
  text: string;
  where?: string;
}

function buildSlides(compact: boolean, native: boolean): Slide[] {
  return [
    {
      spot: "welcome",
      kicker: "Bem-vindo",
      title: "O seu veículo. Protegido. Sempre.",
      text: "Em menos de um minuto mostramos-lhe o que a SentriX faz e onde encontrar cada coisa.",
    },
    {
      spot: "map",
      kicker: "Localização",
      title: "O seu veículo no mapa",
      text: "A posição atualiza-se sozinha. No topo do mapa vê se a localização é recente e há quanto tempo foi medida.",
      where: "Ecrã principal",
    },
    {
      spot: "tools",
      kicker: "Mapa",
      title: "Ferramentas do mapa",
      text: "Mude entre 2D e 3D, centre o veículo, atualize a posição e amplie o mapa para ecrã inteiro.",
      where: "Canto superior direito",
    },
    {
      spot: "mode",
      kicker: "Proteção",
      title: "Modo de proteção",
      text: "Protegido, Oficina (outra pessoa conduz sem alertas) ou Ausência longa. Toque para mudar: pede o seu PIN.",
      where: "Por baixo das ferramentas do mapa",
    },
    {
      spot: "security",
      kicker: "Emergência",
      title: "SOS e roubo",
      text: "SOS: pede confirmação e mostra as ligações rápidas para o 112 e para o seu contacto. Declarar roubo: alerta e envia os relatórios em PDF ao seu contacto de emergência e a si. Enquanto estão ativos, os botões pulsam. O Relatório verificável está no menu.",
      where: "Em baixo, ao centro",
    },
    {
      spot: "menu",
      kicker: "Menu",
      title: compact ? "Tudo no painel do carro" : "Tudo na coluna da esquerda",
      text: "Os seus veículos, editar os dados, eventos, histórico de percursos, a chave do telemóvel e o modelo 3D.",
      where: compact ? "Botão do carro, no canto superior esquerdo (ou puxe da margem esquerda); as funções estão na barra em baixo" : "Coluna da esquerda",
    },
    {
      spot: "key",
      kicker: "Novo",
      title: "O telemóvel é a chave do carro",
      text: native
        ? "Registe este telemóvel com o PIN. O SentriX reconhece-o por Bluetooth e avisa se o carro for ligado sem ele. Ative \"Chave em segundo plano\" para funcionar com a app fechada."
        : "Na app Android, registe o telemóvel com o PIN: o SentriX reconhece-o por Bluetooth e avisa se o carro for ligado sem ele. Aqui pode ver e revogar os telemóveis registados.",
      where: compact ? "Painel do carro → Chave" : "Coluna da esquerda → Chave",
    },
    {
      spot: "ai",
      kicker: "Ajuda",
      title: "SENTRIX IA",
      text: "Tem uma dúvida sobre a app ou o seu veículo? Pergunte ao assistente: responde em segundos.",
      where: "Botão IA, no canto inferior direito",
    },
  ];
}

/** Ecrã ilustrado da app com a zona do diapositivo em destaque. */
function MiniScreen({ spot, compact }: { spot: Spot; compact: boolean }) {
  // No computador o menu é a coluna da esquerda: mostra-se aberta (como o painel lateral).
  const sheetOpen = spot === "key" || (spot === "menu" && !compact);
  const on = (s: Spot) => (spot === s ? "wt-on" : "");
  return (
    <svg className={`wt-screen wt-spot-${spot}`} viewBox="0 0 220 300" aria-hidden="true">
      <defs>
        <pattern id="wt-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M20 0H0V20" fill="none" stroke="#14223a" strokeWidth="1" />
        </pattern>
        <radialGradient id="wt-pulse"><stop offset="0" stopColor="#38bdf8" stopOpacity="0.55" /><stop offset="1" stopColor="#38bdf8" stopOpacity="0" /></radialGradient>
        <linearGradient id="wt-route" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#1e6bff" stopOpacity="0.2" /><stop offset="1" stopColor="#38bdf8" /></linearGradient>
      </defs>
      <rect width="220" height="300" rx="18" fill="#08101d" />
      <rect width="220" height="300" rx="18" fill="url(#wt-grid)" />
      <path d="M-10 210 L50 192 L80 220 L130 170 L160 186 L230 130" stroke="#192842" strokeWidth="10" fill="none" strokeLinecap="round" />
      <path d="M-10 100 L70 118 L110 90 L230 110" stroke="#152239" strokeWidth="7" fill="none" strokeLinecap="round" />

      {/* Mapa: percurso e veículo */}
      <g className={`wt-part ${on("map")}`}>
        <path d="M24 252 C46 228 62 222 80 220 S116 186 130 170 S150 150 148 132" stroke="url(#wt-route)" strokeWidth="3.5" fill="none" strokeLinecap="round" />
        <circle cx="148" cy="128" r="22" fill="url(#wt-pulse)" className="wt-breathe" />
        <circle cx="148" cy="128" r="7" fill="#1e6bff" stroke="#fff" strokeWidth="2.5" />
        <rect x="50" y="14" width="120" height="26" rx="9" fill="rgba(13,26,46,0.92)" stroke="#22324e" />
        <circle cx="62" cy="27" r="3.5" fill="#38bdf8" />
        <text x="71" y="25" fontSize="7.5" fontWeight="600" fill="#e8f1ff">Localização atualizada</text>
        <text x="71" y="34" fontSize="6.5" fill="#7f93b2">Medida há 1 minuto</text>
      </g>

      {/* Telemóvel: o painel abre-se pelo botão do carro (canto superior esquerdo); as funções estão na barra em baixo.
          Computador: o menu é a coluna da esquerda. */}
      {compact ? (
        <g className={`wt-part ${on("menu")} ${on("key")}`}>
          <rect x="12" y="14" width="28" height="28" rx="9" fill="#0d1a2e" stroke="#2a3c5c" />
          <path d="M18 31l2-6h12l2 6v4H18zM21 35v2M31 35v2" stroke="#cfe3ff" strokeWidth="1.6" fill="none" strokeLinejoin="round" />
          <rect x="12" y="282" width="196" height="16" rx="7" fill="#0d1a2e" stroke="#2a3c5c" />
          <path d="M30 290h10M62 290h10M94 290h10M126 290h10M158 290h10M190 290h8" stroke="#cfe3ff" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      ) : (
        <g className={`wt-part ${on("key")}`}>
          <rect x="12" y="14" width="28" height="28" rx="9" fill="#0d1a2e" stroke="#2a3c5c" />
          <path d="M19 23h14M19 28h14M19 33h14" stroke="#cfe3ff" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )}

      {/* Ferramentas do mapa */}
      <g className={`wt-part ${on("tools")}`}>
        <rect x="180" y="14" width="28" height="92" rx="9" fill="#0d1a2e" stroke="#2a3c5c" />
        <text x="194" y="30" textAnchor="middle" fontSize="7" fontWeight="700" fill="#cfe3ff">2D</text>
        <text x="194" y="46" textAnchor="middle" fontSize="7" fontWeight="700" fill="#7fb0ff">3D</text>
        <circle cx="194" cy="62" r="5" fill="none" stroke="#cfe3ff" strokeWidth="1.5" />
        <path d="M189 78a5 5 0 1 0 1.5-3.5M189 73v3h3" stroke="#cfe3ff" strokeWidth="1.4" fill="none" strokeLinecap="round" />
        <path d="M188 92v-3h3M200 92v-3h-3M188 98v3h3M200 98v3h-3" stroke="#cfe3ff" strokeWidth="1.4" fill="none" strokeLinecap="round" />
      </g>

      {/* Modo */}
      <g className={`wt-part ${on("mode")}`}>
        <rect x="146" y="114" width="62" height="20" rx="10" fill="#0d1a2e" stroke="#2a3c5c" />
        <circle cx="157" cy="124" r="3.5" fill="#22c55e" />
        <text x="164" y="127" fontSize="7.5" fontWeight="600" fill="#dbeafe">Protegido</text>
      </g>

      {/* Segurança */}
      <g className={`wt-part ${on("security")}`}>
        <circle cx="88" cy="264" r="17" fill="#dc2626" />
        <text x="88" y="267" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#fff">SOS</text>
        <circle cx="132" cy="264" r="17" fill="#13233c" stroke="#f59e0b" strokeWidth="2" />
        <text x="132" y="262" textAnchor="middle" fontSize="5.5" fontWeight="700" fill="#fcd34d">DECLARAR</text>
        <text x="132" y="270" textAnchor="middle" fontSize="5.5" fontWeight="700" fill="#fcd34d">ROUBO</text>
      </g>

      {/* IA */}
      <g className={`wt-part ${on("ai")}`}>
        <circle cx="196" cy="276" r="13" fill="rgba(30,107,255,0.25)" stroke="#5b9dff" />
        <text x="196" y="279" textAnchor="middle" fontSize="8" fontWeight="700" fill="#e8f1ff">IA</text>
      </g>

      {/* Menu aberto com a Chave (só no diapositivo da chave) */}
      <g className={`wt-sheet ${sheetOpen ? "wt-sheet-open" : ""}`}>
        <rect x="0" y="0" width="128" height="300" rx="18" fill="#0a1424" stroke="#22324e" />
        <text x="16" y="34" fontSize="11" fontWeight="700" fill="#fff" letterSpacing="1.5">SENTRIX</text>
        {[["Veículos", 0], ["Histórico", 1], ["Rotas", 2], ["Documentos", 3], ["Chave", 4], ["Relatório", 5]].map(([label, i]) => (
          <g key={label as string} transform={`translate(12 ${58 + (i as number) * 30})`}>
            <rect width="104" height="24" rx="8" fill={label === "Chave" && spot === "key" ? "rgba(30,107,255,0.28)" : "rgba(255,255,255,0.03)"} stroke={label === "Chave" && spot === "key" ? "#5b9dff" : spot === "menu" ? "#2f4f80" : "#1c2a44"} />
            <text x="12" y="16" fontSize="8.5" fontWeight="600" fill={(label === "Chave" && spot === "key") || spot === "menu" ? "#ffffff" : "#9fb0c8"}>{label as string}</text>
          </g>
        ))}
      </g>
    </svg>
  );
}

interface WelcomeTourProps {
  onClose: () => void;
}

export default function WelcomeTour({ onClose }: WelcomeTourProps) {
  // O computador tem o mesmo layout do telemóvel, por isso o tour mostra-o igual.
  const compact = true;
  const native = Capacitor.isNativePlatform();
  const slides = buildSlides(compact, native);
  const [index, setIndex] = useState(0);
  const nextRef = useRef<HTMLButtonElement>(null);
  const touchX = useRef<number | null>(null);
  const slide = slides[index];
  const last = index === slides.length - 1;

  useEffect(() => { nextRef.current?.focus(); }, [index]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "ArrowRight") setIndex((i) => Math.min(slides.length - 1, i + 1));
      else if (event.key === "ArrowLeft") setIndex((i) => Math.max(0, i - 1));
      else if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [slides.length, onClose]);

  function onTouchStart(event: TouchEvent) { touchX.current = event.touches[0].clientX; }
  function onTouchEnd(event: TouchEvent) {
    if (touchX.current === null) return;
    const dx = event.changedTouches[0].clientX - touchX.current;
    touchX.current = null;
    if (dx < -45 && !last) setIndex(index + 1);
    else if (dx > 45 && index > 0) setIndex(index - 1);
  }

  return (
    <div className="wt-backdrop">
      <section
        className="wt-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wt-title"
        aria-describedby="wt-text"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <button type="button" className="wt-skip" onClick={onClose}>{last ? "Fechar" : "Saltar"}</button>

        <div className="wt-visual" key={slide.spot}>
          {slide.spot === "welcome" ? (
            <div className="wt-welcome">
              <img src={emblem} alt="" />
            </div>
          ) : (
            <MiniScreen spot={slide.spot} compact={compact} />
          )}
        </div>

        <div className="wt-body" key={`b-${index}`}>
          <span className="wt-kicker">{slide.kicker}</span>
          <h2 id="wt-title">{slide.title}</h2>
          <p id="wt-text">{slide.text}</p>
          {slide.where && (
            <span className="wt-where">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" />
              </svg>
              {slide.where}
            </span>
          )}
        </div>

        <footer className="wt-footer">
          <div className="wt-dots" role="tablist" aria-label="Passos do guia">
            {slides.map((s, i) => (
              <button
                key={s.spot}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={`Passo ${i + 1} de ${slides.length}`}
                className={i === index ? "wt-dot wt-dot-on" : "wt-dot"}
                onClick={() => setIndex(i)}
              />
            ))}
          </div>
          <div className="wt-nav">
            {index > 0 && (
              <button type="button" className="wt-btn wt-btn-ghost" onClick={() => setIndex(index - 1)}>Anterior</button>
            )}
            <button
              ref={nextRef}
              type="button"
              className="wt-btn"
              onClick={() => (last ? onClose() : setIndex(index + 1))}
            >
              {last ? "Começar" : index === 0 ? "Mostrar" : "Seguinte"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
