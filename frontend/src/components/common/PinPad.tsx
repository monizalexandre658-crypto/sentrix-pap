import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import DrawnCheck from "./DrawnCheck";
import "./pin-pad.css";

const KEYS: [string, string][] = [["1", ""], ["2", "ABC"], ["3", "DEF"], ["4", "GHI"], ["5", "JKL"], ["6", "MNO"], ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"]];
/** Tempo para ver o certo a desenhar-se antes de o teclado sair. */
const DONE_MS = 850;

interface PinPadProps {
  title: string;
  titleId?: string;
  hint?: ReactNode;
  /** Recebe os 6 dígitos. Devolve o erro a mostrar, ou null se correu bem. */
  onComplete: (pin: string) => Promise<string | null> | string | null;
  /** Chamado depois de o certo se desenhar. */
  onDone: () => void;
  onCancel?: () => void;
  /** Passo intermédio (escolher o PIN antes de o repetir): segue logo, sem certo. */
  quiet?: boolean;
  initialError?: string;
  children?: ReactNode;
}

/** Teclado do PIN da própria página: igual em toda a app, transparente, com o que está por trás desfocado. */
export default function PinPad({ title, titleId, hint, onComplete, onDone, onCancel, quiet = false, initialError = "", children }: PinPadProps) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState(initialError);
  const pinRef = useRef("");
  const blocked = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const show = useCallback((next: string) => { pinRef.current = next; setPin(next); }, []);

  async function send(value: string) {
    blocked.current = true;
    setBusy(true);
    let message: string | null;
    try {
      message = await onComplete(value);
    } catch {
      message = "Ocorreu um erro. Tente novamente.";
    }
    if (!alive.current) return;
    setBusy(false);
    if (message) {
      blocked.current = false;
      show("");
      setError(message);
      return;
    }
    if (quiet) { onDone(); return; }
    setDone(true);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.setTimeout(() => { if (alive.current) onDone(); }, reduced ? 250 : DONE_MS);
  }

  function enter(digits: string) {
    if (blocked.current) return;
    setError("");
    const next = (pinRef.current + digits).slice(0, 6);
    show(next);
    // Ao sexto dígito continua logo, como num telemóvel.
    if (next.length === 6) void send(next);
  }

  function erase() {
    if (blocked.current) return;
    setError("");
    show(pinRef.current.slice(0, -1));
  }

  // Teclado físico: também escreve, apaga e cola o PIN.
  const actions = useRef({ enter, erase });
  useEffect(() => { actions.current = { enter, erase }; });
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (/^\d$/.test(event.key)) { event.preventDefault(); actions.current.enter(event.key); }
      else if (event.key === "Backspace") { event.preventDefault(); actions.current.erase(); }
    }
    function onPaste(event: ClipboardEvent) {
      const text = event.clipboardData?.getData("text").trim() ?? "";
      if (/^\d{6}$/.test(text) && pinRef.current === "") { event.preventDefault(); actions.current.enter(text); }
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("paste", onPaste); };
  }, []);

  return (
    <div className="pp" data-busy={busy ? "" : undefined}>
      <div className="pp-head">
        <h2 className="pp-title" id={titleId}>{title}</h2>
        {hint && <p className="pp-hint">{hint}</p>}
      </div>
      {done ? (
        <div className="pp-done"><DrawnCheck size={40} label="PIN confirmado" /></div>
      ) : (
        <div className={`pp-dots${error ? " is-error" : ""}`} role="status" aria-label={busy ? "A verificar" : `${pin.length} de 6 dígitos`}>
          {Array.from({ length: 6 }, (_, index) => <span key={index} data-on={index < pin.length ? "" : undefined} />)}
        </div>
      )}
      <p className="pp-error" role="alert">{error}</p>
      <div className="pp-keys" role="group" aria-label="Teclado do PIN">
        {KEYS.map(([digit, letters]) => (
          <button key={digit} type="button" className="pp-key" onClick={() => enter(digit)} aria-label={digit}>
            <span>{digit}</span><small aria-hidden="true">{letters}</small>
          </button>
        ))}
        <button type="button" className="pp-key pp-zero" onClick={() => enter("0")} aria-label="0"><span>0</span></button>
      </div>
      {/* Como no telemóvel: "Cancelar" passa a "Apagar" assim que há dígitos. */}
      <div className="pp-foot">
        {pin.length > 0
          ? <button type="button" className="pp-text" onClick={erase} disabled={busy || done}>Apagar</button>
          : onCancel && <button type="button" className="pp-text" onClick={onCancel} disabled={busy || done}>Cancelar</button>}
      </div>
      {children}
    </div>
  );
}

interface PinPromptProps {
  title?: string;
  hint?: ReactNode;
  /** Faz a ação com o PIN; se falhar, lança um erro com a mensagem a mostrar. */
  onPin: (pin: string) => Promise<void>;
  onDone: () => void;
  onCancel: () => void;
}

/** Pede o PIN por cima de tudo o que estiver aberto, com o ecrã desfocado por trás. */
export function PinPrompt({ title = "Digite o PIN", hint, onPin, onDone, onCancel }: PinPromptProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const sending = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  async function complete(pin: string): Promise<string | null> {
    sending.current = true;
    try {
      await onPin(pin);
      return null;
    } catch (err) {
      sending.current = false;
      return err instanceof Error && err.message ? err.message : "Não foi possível confirmar.";
    }
  }

  return createPortal(
    <dialog
      ref={ref}
      className="pp-dialog"
      aria-label={title}
      tabIndex={-1}
      onCancel={(event) => { event.preventDefault(); if (!sending.current) onCancel(); }}
    >
      <PinPad title={title} hint={hint} onComplete={complete} onDone={onDone} onCancel={onCancel} />
    </dialog>,
    document.querySelector(".app-shell") ?? document.body,
  );
}
