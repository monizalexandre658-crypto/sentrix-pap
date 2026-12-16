import sentrixLogo from "../../assets/sentrix-logo.png";

// Cena de fundo, como na página inicial: o logótipo SENTRIX com o brilho e as etiquetas. O radar do fundo
// animado (TechBackground) centra-se nela (data-radar-anchor). Só decoração: não recebe cliques.
// Usada na administração (/admin) e na área do instalador (/instalador).
export default function AdminBackdrop() {
  return (
    <div className="adm-scope" data-radar-anchor aria-hidden="true">
      <div className="adm-scope-glow" />
      <img src={sentrixLogo} alt="" className="adm-scope-logo" />
      <span className="adm-scope-chip adm-scope-chip-a">Localização</span>
      <span className="adm-scope-chip adm-scope-chip-b">Alertas</span>
      <span className="adm-scope-chip adm-scope-chip-c">Controlo</span>
    </div>
  );
}
