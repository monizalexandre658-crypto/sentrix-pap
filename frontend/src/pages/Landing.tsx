import sentrixLogo from "../assets/sentrix-logo.png";
import "./Landing.css";

interface LandingProps {
  onLogin: () => void;
  onRegister: () => void;
}

const FEATURES = [
  {
    label: "Proteção Avançada",
    icon: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
  },
  {
    label: "Localização Inteligente",
    icon: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
      </>
    ),
  },
  {
    label: "Monitorização em Tempo Real",
    icon: <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />,
  },
  {
    label: "Controlo Total",
    icon: (
      <>
        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
        <path d="M7 11V7a5 5 0 0110 0v4" />
      </>
    ),
  },
];

export default function Landing({ onLogin, onRegister }: LandingProps) {
  return (
    <div className="landing-root">
      <header className="landing-header">
        <div className="landing-wordmark" aria-label="SENTRIX">
          <span className="landing-wordmark-name">SENTRIX</span>
          <span className="landing-wordmark-dot" />
        </div>
        <div className="landing-header-actions">
          <button className="btn-ghost" onClick={onRegister}>Criar conta</button>
          <button className="btn-primary-sm" onClick={onLogin}>Entrar</button>
        </div>
      </header>

      <main className="landing-hero">
        <div className="landing-hero-content">
          {/* unslop: sem etiqueta em cápsula nem título genérico — diz o que o SentriX faz. */}
          <h1 className="landing-title">
            Saiba sempre<br />
            onde está o<br />
            <span className="landing-title-accent">seu carro</span>
          </h1>
          <p className="landing-subtitle">
            Localização em tempo real, alerta de roubo no telemóvel e um relatório verificável
            com QR para entregar às autoridades.
          </p>
          <div className="landing-actions">
            <button className="btn-primary" onClick={onRegister}>
              Começar agora
              <span className="btn-arrow" aria-hidden="true">→</span>
            </button>
            <button className="btn-outline" onClick={onLogin}>
              Já tenho conta
            </button>
          </div>
        </div>

        <div className="landing-scope" data-radar-anchor>
          <div className="landing-scope-glow" aria-hidden="true" />
          <img src={sentrixLogo} alt="" className="landing-scope-logo" />
          <span className="landing-scope-chip landing-scope-chip-a">Localização</span>
          <span className="landing-scope-chip landing-scope-chip-b">Alertas</span>
          <span className="landing-scope-chip landing-scope-chip-c">Controlo</span>
        </div>
      </main>

      <footer className="landing-features">
        {FEATURES.map((feature, index) => (
          <div className="landing-feature" key={feature.label}>
            <span className="feature-index" aria-hidden="true">
              {String(index + 1).padStart(2, "0")}
            </span>
            <div className="feature-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                {feature.icon}
              </svg>
            </div>
            <div className="feature-label">{feature.label}</div>
          </div>
        ))}
      </footer>

      <p className="landing-legal">
        <a href="/termos/">Termos de utilização</a>
        <span aria-hidden="true">·</span>
        <a href="/privacidade/">Política de Privacidade</a>
      </p>
    </div>
  );
}
