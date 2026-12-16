import { useEffect, useRef, type ReactNode } from "react";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  busy?: boolean;
  /** false: sem botão de fechar nem tecla Escape (passo obrigatório). */
  dismissible?: boolean;
}

// O <dialog> nativo trata do foco, da tecla Escape e de ficar acima do mapa.
export default function Dialog({ title, onClose, children, busy = false, dismissible = true }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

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
      className="cc-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy && dismissible) onClose();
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
          <button type="button" className="cc-dialog-close" onClick={onClose} disabled={busy} aria-label="Fechar">
            ×
          </button>
        )}
      </header>
      {children}
    </dialog>
  );
}
