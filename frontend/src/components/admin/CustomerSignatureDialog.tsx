import { useEffect, useRef, useState } from "react";
import Dialog from "../common/Dialog";
import { ApiError } from "../../services/api";

// Concluir a instalação com a assinatura do cliente, feita com o dedo no telemóvel do técnico. O nome e a imagem
// (PNG) vão para o certificado; quando o cliente confirma na app, o hash da imagem entra no documento assinado.
// A tela tem resolução fixa (não depende do ecrã) para o PNG ficar pequeno e sempre com o mesmo tamanho.
const CANVAS_W = 900;
const CANVAS_H = 300;
const INK = "#111827";

const EUR = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" });

interface Props {
  /** Total por pagar (cêntimos) de uma marcação online; null se não houver nada a registar. */
  dueCents: number | null;
  number: string;
  plate: string;
  defaultName: string;
  onClose: () => void;
  onConfirm: (input: { signerName: string; signature: string; paymentMethod?: string }) => Promise<void>;
}

export default function CustomerSignatureDialog({ number, plate, defaultName, dueCents, onClose, onConfirm }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [name, setName] = useState(defaultName);
  const [payment, setPayment] = useState("");
  const [hasInk, setHasInk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    ctx.lineWidth = 4.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
  }, []);

  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) / rect.width) * CANVAS_W, y: ((e.clientY - rect.top) / rect.height) * CANVAS_H };
  }

  function down(e: React.PointerEvent<HTMLCanvasElement>) {
    if (busy) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const p = point(e);
    last.current = p;
    const ctx = e.currentTarget.getContext("2d");
    if (ctx) { ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2); ctx.fill(); }
    setHasInk(true);
  }

  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || !last.current) return;
    e.preventDefault();
    const ctx = e.currentTarget.getContext("2d");
    const p = point(e);
    if (ctx) { ctx.beginPath(); ctx.moveTo(last.current.x, last.current.y); ctx.lineTo(p.x, p.y); ctx.stroke(); }
    last.current = p;
  }

  function up() {
    drawing.current = false;
    last.current = null;
  }

  function clear() {
    canvasRef.current?.getContext("2d")?.clearRect(0, 0, CANVAS_W, CANVAS_H);
    setHasInk(false);
  }

  async function confirm() {
    const canvas = canvasRef.current;
    if (!canvas || !hasInk) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm({ signerName: name.trim(), signature: canvas.toDataURL("image/png"), paymentMethod: dueCents !== null ? payment : undefined });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível concluir.");
      setBusy(false);
    }
  }

  const ready = hasInk && name.trim().length >= 2 && (dueCents === null || payment !== "");

  return (
    <Dialog title="Concluir instalação" onClose={onClose} busy={busy}>
      <div className="cc-dialog-body adm-sign">
        <div className="cc-dialog-lead">
          <p>Fecha <strong>{number}</strong> ({plate}). Depois já não se altera e fica disponível o certificado.</p>
          <p className="adm-sub">Passe o telemóvel ao cliente: assina com o dedo no quadro. A assinatura vai para o certificado de instalação.</p>
        </div>
        {dueCents !== null && (
          <label className="cc-field"><span>Pagamento de <strong>{EUR.format(dueCents / 100)}</strong> <em>(a administração confirma depois)</em></span>
            <select value={payment} onChange={(e) => setPayment(e.target.value)} disabled={busy}>
              <option value="">Escolha</option>
              <option value="MB WAY">MB WAY</option>
              <option value="Multibanco">Multibanco</option>
              <option value="Transferência bancária">Transferência bancária</option>
              <option value="NONE">Ainda não pagou</option>
            </select></label>
        )}
        <label className="cc-field"><span>Nome de quem assina</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" disabled={busy} />
        </label>
        <div className="adm-sign-pad">
          <canvas
            ref={canvasRef}
            width={CANVAS_W}
            height={CANVAS_H}
            aria-label="Quadro para a assinatura do cliente"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onPointerLeave={up}
          />
          {!hasInk && <span className="adm-sign-hint" aria-hidden="true">Assine aqui</span>}
          <span className="adm-sign-line" aria-hidden="true" />
        </div>
        <div className="adm-sign-tools">
          <button type="button" className="cc-button" onClick={clear} disabled={busy || !hasInk}>Limpar</button>
        </div>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={busy}>Voltar</button>
          <button type="button" className="cc-primary-button" onClick={confirm} disabled={busy || !ready}>
            {busy ? "A concluir..." : "Concluir com assinatura"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
