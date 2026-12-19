import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import DrawnCheck from "./DrawnCheck";
import Icon, { type IconName } from "./Icon";
import "./swipe-row.css";

export interface SwipeAction {
  label: string;
  /** O que se lê depois de feito ("Eliminado"). */
  doneLabel: string;
  icon: IconName;
  tone: "danger" | "archive";
  /** Feita só depois do tempo para anular. Devolver false repõe a linha (a ação falhou). */
  run: () => void | boolean | Promise<void | boolean>;
  /** Abre logo algo que ainda pede confirmação (por exemplo, o PIN): a linha volta ao lugar e não há nada a anular. */
  confirms?: boolean;
}

const OPEN = 92;
const UNDO_MS = 4000;

/**
 * Linha que se arrasta para a esquerda: o botão estica atrás dela; largar cedo deixa-o à vista para tocar,
 * esticar bem faz a ação, com uns segundos para anular.
 */
export default function SwipeRow({ action, children, disabled = false }: { action: SwipeAction; children: ReactNode; disabled?: boolean }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; base: number; id: number; moving: boolean } | null>(null);
  const dragged = useRef(false);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [full, setFull] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const pending = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(action);
  useEffect(() => { latest.current = action; });

  const commit = useCallback(async () => {
    if (!pending.current) return;
    pending.current = false;
    window.clearTimeout(timer.current);
    if ((await latest.current.run()) === false) { setUndoing(false); setOffset(0); }
  }, []);
  // Fechar o painel não anula: o que já foi arrastado até ao fim fica feito.
  useEffect(() => () => { void commit(); }, [commit]);

  function trigger() {
    setFull(false);
    if (action.confirms) {
      setOffset(0);
      void action.run();
      return;
    }
    setOffset(0);
    setUndoing(true);
    pending.current = true;
    timer.current = window.setTimeout(() => void commit(), UNDO_MS);
  }

  function undo() {
    pending.current = false;
    window.clearTimeout(timer.current);
    setUndoing(false);
  }

  function onDown(event: React.PointerEvent) {
    dragged.current = false;
    if (disabled || (event.pointerType === "mouse" && event.button !== 0)) return;
    if ((event.target as HTMLElement).closest("input, select, textarea")) return;
    start.current = { x: event.clientX, y: event.clientY, base: offset, id: event.pointerId, moving: false };
  }

  function onMove(event: React.PointerEvent) {
    const from = start.current;
    if (!from || from.id !== event.pointerId) return;
    const dx = event.clientX - from.x;
    if (!from.moving) {
      const dy = event.clientY - from.y;
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { start.current = null; return; }
      if (Math.abs(dx) < 8) return;
      from.moving = true;
      dragged.current = true;
      setDragging(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const width = rowRef.current?.offsetWidth ?? 300;
    const next = Math.max(-width, Math.min(0, from.base + dx));
    setOffset(next);
    setFull(-next > width * 0.55);
  }

  function onUp(event: React.PointerEvent) {
    const from = start.current;
    start.current = null;
    if (!from?.moving) return;
    setDragging(false);
    if (event.type === "pointercancel") { setFull(false); setOffset(0); return; }
    if (full) {
      // Acaba de esticar até ao fim e só depois faz.
      setOffset(-(rowRef.current?.offsetWidth ?? 300));
      window.setTimeout(trigger, 200);
      return;
    }
    setOffset(-offset > OPEN / 2 ? -OPEN : 0);
  }

  if (undoing) {
    return (
      <div className="sw-undo" role="status">
        <DrawnCheck size={22} />
        <span>{action.doneLabel}</span>
        <button type="button" onClick={undo}>Anular</button>
      </div>
    );
  }

  return (
    <div className="sw" ref={rowRef} data-dragging={dragging ? "" : undefined} data-full={full ? "" : undefined} style={{ "--sw-x": `${offset}px`, "--sw-w": `${Math.max(0, -offset - 8)}px`, "--sw-o": Math.max(0, Math.min(1, (-offset - 44) / 36)) } as CSSProperties}>
      <button
        type="button"
        className={`sw-action sw-${action.tone}`}
        onClick={trigger}
        // Pelo teclado, chegar ao botão abre a linha; sair fecha-a.
        onFocus={() => { if (!dragging && offset === 0) setOffset(-OPEN); }}
        onBlur={() => { if (!dragging) setOffset(0); }}
        disabled={disabled}
      >
        <Icon name={action.icon} size={20} />
        <span>{action.label}</span>
      </button>
      <div
        className="sw-row"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        // Arrastar não conta como tocar no que está na linha; com o botão à vista, tocar na linha fecha-a.
        onClickCapture={(event) => {
          if (dragged.current || offset !== 0) {
            event.preventDefault();
            event.stopPropagation();
            if (!dragged.current) setOffset(0);
            dragged.current = false;
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
