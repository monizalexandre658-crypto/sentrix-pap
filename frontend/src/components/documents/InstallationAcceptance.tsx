import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { acceptInstallation, installerPhotoUrl, pendingInstallation, type PendingInstallation } from "../../services/documents";
import Dialog from "../common/Dialog";
import DrawnCheck from "../common/DrawnCheck";
import { PinPrompt } from "../common/PinPad";
import Icon from "../common/Icon";

const DATE = new Intl.DateTimeFormat("pt-PT", { dateStyle: "long", timeStyle: "short" });

// Depois de o técnico concluir: "O Rui instalou o dispositivo … Confirma?" — o cliente confirma com o PIN e recebe o
// certificado e a garantia (assinados, na app e por email). Substitui a assinatura em papel.
export default function InstallationAcceptance({
  vehicleId,
  onOpenDocuments,
  onVisibleChange,
}: {
  vehicleId: number;
  onOpenDocuments: () => void;
  /** Diz ao pai se este aviso está à vista (os avisos aparecem um de cada vez). */
  onVisibleChange?: (visible: boolean) => void;
}) {
  const [pending, setPending] = useState<PendingInstallation | null>(null);
  const [open, setOpen] = useState(false);
  const [askPin, setAskPin] = useState(false);
  const resultRef = useRef<{ certificate: string; warranty: string; emailed: boolean } | null>(null);
  const [done, setDone] = useState<{ certificate: string; warranty: string; emailed: boolean } | null>(null);
  // F6.2: fotografia do técnico, para o cliente confirmar quem fez a instalação.
  const [photo, setPhoto] = useState<string | null>(null);
  const pendingId = pending?.id ?? null;
  const visible = Boolean(done || pending);
  useEffect(() => {
    onVisibleChange?.(visible);
  }, [visible, onVisibleChange]);
  useEffect(() => () => onVisibleChange?.(false), [onVisibleChange]);
  const withPhoto = Boolean(pending?.installerHasPhoto);
  useEffect(() => {
    let alive = true;
    if (!pendingId || !withPhoto) { setPhoto(null); return; }
    void installerPhotoUrl(vehicleId, pendingId).then((url) => {
      if (!alive) { if (url) URL.revokeObjectURL(url); return; }
      setPhoto((old) => { if (old) URL.revokeObjectURL(old); return url; });
    });
    return () => { alive = false; };
  }, [vehicleId, pendingId, withPhoto]);

  const load = useCallback(async () => {
    try {
      setPending(await pendingInstallation(vehicleId));
    } catch {
      setPending(null);
    }
  }, [vehicleId]);

  useEffect(() => {
    setDone(null);
    void load();
  }, [load]);

  function submit(event: FormEvent) {
    event.preventDefault();
    setAskPin(true);
  }

  async function accept(pin: string) {
    if (!pending) return;
    const r = await acceptInstallation(vehicleId, pending.id, pin);
    resultRef.current = { certificate: r.certificate.number, warranty: r.warranty.number, emailed: r.email === "QUEUED" };
  }

  function accepted() {
    setAskPin(false);
    setOpen(false);
    setPending(null);
    setDone(resultRef.current);
  }

  if (done) {
    return (
      <div className="dc-banner dc-banner-ok" role="status">
        <DrawnCheck size={22} />
        <p>
          Instalação confirmada. Certificado <strong>{done.certificate}</strong> e garantia <strong>{done.warranty}</strong>
          {done.emailed ? " emitidos e enviados por email." : " emitidos."}
        </p>
        <button type="button" className="cc-button" onClick={onOpenDocuments}>Ver documentos</button>
      </div>
    );
  }
  if (!pending) return null;

  return (
    <>
      <div className="dc-banner" role="status">
        {photo ? <img className="dc-tech-photo" src={photo} alt={`Fotografia de ${pending.installerName}`} /> : <Icon name="wrench" size={18} />}
        <p><strong>{pending.installerName}</strong> concluiu a instalação do dispositivo no {pending.plate}. Confirma?</p>
        <button type="button" className="cc-primary-button" onClick={() => setOpen(true)}>Confirmar</button>
      </div>

      {open && (
        <Dialog title="Confirmar a instalação" onClose={() => setOpen(false)}>
          <form className="cc-dialog-body" onSubmit={submit}>
            <dl className="dc-facts">
              <div>
                <dt>Técnico</dt>
                <dd className="dc-tech">
                  {photo && <img className="dc-tech-photo dc-tech-photo-lg" src={photo} alt={`Fotografia de ${pending.installerName}`} />}
                  {pending.installerName}
                </dd>
              </div>
              <div><dt>Concluída</dt><dd>{DATE.format(new Date(pending.completedAt))}</dd></div>
              <div><dt>Dispositivo</dt><dd className="dc-mono">{pending.deviceSerial}</dd></div>
              <div><dt>Montado</dt><dd>{pending.mountLocation}</dd></div>
              <div><dt>Teste final</dt><dd>{pending.testPassed ? "Aprovado" : "Não aprovado"}</dd></div>
            </dl>
            <p className="cc-dialog-lead">
              A sua confirmação substitui a assinatura em papel. Fica registada com a data e a posição do dispositivo, e recebe o
              certificado de instalação e a garantia, assinados digitalmente.
            </p>
            <div className="cc-dialog-actions">
              <button type="button" className="cc-button" onClick={() => setOpen(false)}>Agora não</button>
              <button type="submit" className="cc-primary-button">Confirmar instalação</button>
            </div>
          </form>
          {askPin && <PinPrompt hint="Para confirmar a instalação." onPin={accept} onDone={accepted} onCancel={() => setAskPin(false)} />}
        </Dialog>
      )}
    </>
  );
}
