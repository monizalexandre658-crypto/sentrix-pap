import { useEffect, useRef, useState, type ReactNode } from "react";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  busy?: boolean;
  /** false: sem botão de fechar nem tecla Escape (passo obrigatório). */
  dismissible?: boolean;
  /** Painel de vidro do lado esquerdo, igual aos da barra de baixo, em vez de uma caixa ao centro. */
  panel?: boolean;
}

const PANEL_EXIT_MS = 380;

// O <dialog> nativo trata do foco, da tecla Escape e de ficar acima do mapa.
export default function Dialog({ title, onClose, children, busy = false, dismissible = true, panel = false }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [leaving, setLeaving] = useState(false);

  // O painel desliza para fora antes de desaparecer; a caixa fecha logo.
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(onClose, PANEL_EXIT_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);

  function close() {
    if (panel) setLeaving(true);
    else onClose();
  }

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // O showModal põe o foco no primeiro elemento focável, que é o "×" do cabeçalho: um Enter fechava o
      // diálogo. Se houver um campo para preencher, o cursor vai para ele.
      const field = dialog.querySelector<HTMLElement>(
        ".cc-dialog-header ~ * :is(input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea):not(:disabled)",
      );
      field?.focus();
    }
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`cc-dialog${panel ? " cc-dialog-panel" : ""}${leaving ? " is-closing" : ""}`}
      aria-label={title}
      onClick={(event) => {
        // Tocar fora do painel (o fundo do <dialog>) fecha-o.
        if (!panel || busy || event.target !== event.currentTarget) return;
        if (event.clientX > event.currentTarget.getBoundingClientRect().right) close();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy && dismissible) close();
      }}
      onClose={(event) => {
        // O Chrome ignora o preventDefault do Escape sem interação prévia: um passo obrigatório volta a abrir.
        const dialog = event.currentTarget;
        if (!dismissible && dialog.isConnected && !dialog.open) {
          try { dialog.showModal(); } catch { /* a sair da página */ }
        }
      }}
    >
      <header className="cc-dialog-header">
        <h2>{title}</h2>
        {dismissible && (
          <button type="button" className="cc-dialog-close" onClick={close} disabled={busy} aria-label="Fechar">
            ×
          </button>
        )}
      </header>
      {children}
    </dialog>
  );
}
