import { useEffect, useRef } from "react";
import emblem from "../../assets/sentrix-emblem.webp";

const INTRO_KEY = "sentrix_admin_intro_seen";
const DURATION_MS = 2400;

// Já foi vista neste separador? (Mostra-se uma vez por sessão, antes da entrada na administração.)
export function adminIntroSeen(): boolean {
  try { return sessionStorage.getItem(INTRO_KEY) === "1"; } catch { return true; }
}

function markSeen() {
  try { sessionStorage.setItem(INTRO_KEY, "1"); } catch { /* sem armazenamento */ }
}

// Abertura da área de administração: o emblema SentriX acende, o anel de radar roda e a linha de
// carregamento enche. Um clique ou uma tecla saltam. Com movimento reduzido, passa quase logo.
export default function AdminIntro({ onDone }: { onDone: () => void }) {
  const done = useRef(false);

  useEffect(() => {
    const finish = () => {
      if (done.current) return;
      done.current = true;
      markSeen();
      onDone();
    };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(finish, reduced ? 400 : DURATION_MS);
    window.addEventListener("keydown", finish);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", finish);
    };
  }, [onDone]);

  return (
    <main
      className="adm-intro"
      onClick={() => {
        if (done.current) return;
        done.current = true;
        markSeen();
        onDone();
      }}
      aria-label="A abrir a administração SentriX"
    >
      <div className="adm-intro-stage" aria-hidden="true">
        <span className="adm-intro-ring" />
        <span className="adm-intro-ring adm-intro-ring-2" />
        <span className="adm-intro-sweep" />
        <img src={emblem} alt="" width={96} height={96} className="adm-intro-emblem" />
      </div>
      <div className="adm-intro-text">
        <span className="adm-intro-name">SENTRIX</span>
        <span className="adm-intro-sub">Centro de operações</span>
      </div>
      <span className="adm-intro-bar" aria-hidden="true"><span /></span>
      <span className="adm-intro-skip">Toque para continuar</span>
    </main>
  );
}
