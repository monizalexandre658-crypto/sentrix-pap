import { useEffect, useRef, useState, type FormEvent } from "react";
import { getLatestLocation, setVehicleMode } from "../../services/vehicles";
import {
  ABSENCE_DURATIONS,
  buildModeRequest,
  describeMode,
  formatRadius,
  MODE_INFO,
  modeNeedsPin,
  WORKSHOP_DURATIONS,
  ZONE_RADII,
  type ModeForm,
} from "../../lib/vehicleMode";
import type { Vehicle, VehicleModeName, VehicleModeView } from "../../types/vehicle";
import Dialog from "../common/Dialog";
import { PinPrompt } from "../common/PinPad";
import { useNow } from "../../hooks/useNow";

interface ModeDialogProps {
  vehicle: Vehicle;
  current: VehicleModeView | null;
  onClose: () => void;
  onDone: (next: VehicleModeView) => void;
  /** Modo já escolhido no seletor do mapa (o diálogo abre nele, para confirmar e completar). */
  initial?: VehicleModeName;
}

const MODES: VehicleModeName[] = ["PROTECTED", "WORKSHOP", "LONG_ABSENCE"];

export default function ModeDialog({ vehicle, current, onClose, onDone, initial }: ModeDialogProps) {
  const startMode = initial ?? current?.mode ?? "PROTECTED";
  const [form, setForm] = useState<ModeForm>({
    mode: startMode,
    durationMin: startMode === "WORKSHOP" ? 4 * 60 : null,
    useZone: false,
    radiusM: 1000,
    pin: "",
  });
  const [center, setCenter] = useState<{ latitude: number; longitude: number } | null>(null);
  const [centerStatus, setCenterStatus] = useState<"loading" | "ok" | "none" | "error">("loading");
  // Sem posição do veículo, a zona pode usar a posição deste telemóvel (o dono está junto ao carro ao deixá-lo na oficina).
  const [phoneStatus, setPhoneStatus] = useState<"idle" | "asking" | "ok" | "denied" | "failed">("idle");
  const [phoneAccuracy, setPhoneAccuracy] = useState<number | null>(null);
  // Aberto a partir do botão do mapa: o modo já foi escolhido, por isso o diálogo mostra só o que ele pede.
  const focused = initial !== undefined;
  const [submitting, setSubmitting] = useState(false);
  const [askPin, setAskPin] = useState(false);
  const changedRef = useRef<VehicleModeView | null>(null);
  const [error, setError] = useState("");
  const now = useNow(30_000);

  useEffect(() => {
    let active = true;
    getLatestLocation(vehicle.id)
      .then((r) => {
        if (!active) return;
        if (r.location) {
          setCenter({ latitude: r.location.latitude, longitude: r.location.longitude });
          setCenterStatus("ok");
        } else {
          setCenterStatus("none");
        }
      })
      .catch(() => { if (active) setCenterStatus("error"); });
    return () => { active = false; };
  }, [vehicle.id]);

  function takePhonePosition() {
    if (!("geolocation" in navigator)) { setPhoneStatus("failed"); return; }
    setPhoneStatus("asking");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setCenter({ latitude: p.coords.latitude, longitude: p.coords.longitude });
        setPhoneAccuracy(Math.round(p.coords.accuracy));
        setPhoneStatus("ok");
        setForm((f) => ({ ...f, useZone: true }));
      },
      (err) => setPhoneStatus(err.code === err.PERMISSION_DENIED ? "denied" : "failed"),
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 15_000 },
    );
  }

  function choose(mode: VehicleModeName) {
    setError("");
    setForm((f) => ({
      ...f,
      mode,
      durationMin: mode === "WORKSHOP" ? (f.mode === "WORKSHOP" ? f.durationMin : 4 * 60) : null,
      pin: modeNeedsPin(mode) ? f.pin : "",
    }));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (modeNeedsPin(form.mode)) {
      // Confere o resto do formulário antes de pedir o PIN; o PIN vem do teclado.
      const check = buildModeRequest({ ...form, pin: "000000" }, center);
      if (check.ok) setAskPin(true);
      else setError(check.message);
      return;
    }
    const req = buildModeRequest(form, center);
    if (!req.ok) { setError(req.message); return; }
    setSubmitting(true);
    try {
      onDone(await setVehicleMode(vehicle.id, req.body));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível mudar o modo.");
      setSubmitting(false);
    }
  }

  async function submitWithPin(pin: string) {
    const req = buildModeRequest({ ...form, pin }, center);
    if (!req.ok) throw new Error(req.message);
    changedRef.current = await setVehicleMode(vehicle.id, req.body);
  }

  const theftBlocksWorkshop = current?.theftActive === true;
  const status = current ? describeMode(current, now) : null;

  return (
    <Dialog title={focused ? `Modo ${MODE_INFO[form.mode].label}` : "Modo do veículo"} onClose={onClose} busy={submitting}>
      <form className="cc-dialog-body" onSubmit={handleSubmit}>
        {focused && <p className="cc-field-help">{MODE_INFO[form.mode].summary}</p>}
        {!focused && status && (
          <p className="cc-dialog-lead">
            Agora: <strong>{MODE_INFO[current!.mode].label}</strong> · {status.detail}
          </p>
        )}

        {!focused && <div className="cc-mode-options" role="radiogroup" aria-label="Escolha o modo">
          {MODES.map((m) => {
            const disabled = submitting || (m === "WORKSHOP" && theftBlocksWorkshop);
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={form.mode === m}
                className="cc-mode-option"
                onClick={() => choose(m)}
                disabled={disabled}
              >
                <span className="cc-mode-option-name">{MODE_INFO[m].label}</span>
                <span className="cc-mode-option-summary">{MODE_INFO[m].summary}</span>
              </button>
            );
          })}
        </div>}
        {theftBlocksWorkshop && (
          <p className="cc-field-warning">Há uma declaração de roubo ativa: o modo Oficina não está disponível.</p>
        )}

        {form.mode === "WORKSHOP" && (
          <fieldset className="cc-fieldset">
            {!focused && <legend>Oficina</legend>}
            <label className="cc-field">
              <span>Duração</span>
              <select
                value={form.durationMin ?? ""}
                onChange={(e) => setForm((f) => ({ ...f, durationMin: Number(e.target.value) }))}
                disabled={submitting}
              >
                {WORKSHOP_DURATIONS.map((d) => <option key={d.minutes} value={d.minutes}>{d.label}</option>)}
              </select>
            </label>
            <label className="cc-mode-check">
              <input
                type="checkbox"
                checked={form.useZone}
                onChange={(e) => setForm((f) => ({ ...f, useZone: e.target.checked }))}
                disabled={submitting || !center}
              />
              <span>Avisar-me se o veículo sair de uma zona à volta da posição atual</span>
            </label>
            {centerStatus === "loading" && <p className="cc-field-help">A obter a posição do veículo…</p>}
            {(centerStatus === "none" || centerStatus === "error") && phoneStatus !== "ok" && (
              <div className="cc-zone-phone">
                <p className="cc-field-help">
                  {centerStatus === "none" ? "O veículo ainda não enviou nenhuma posição." : "Não foi possível obter a posição do veículo."}{" "}
                  Se estiver junto ao carro, a zona pode usar a posição deste telemóvel.
                </p>
                <button type="button" className="cc-button" onClick={takePhonePosition} disabled={submitting || phoneStatus === "asking"}>
                  {phoneStatus === "asking" ? "A obter a posição…" : "Usar a posição deste telemóvel"}
                </button>
                {phoneStatus === "denied" && <p className="cc-field-warning">O acesso à localização foi recusado. Pode autorizá-lo nas definições do navegador ou do telemóvel.</p>}
                {phoneStatus === "failed" && <p className="cc-field-warning">Não foi possível obter a posição deste telemóvel. Tente ao ar livre ou mais tarde.</p>}
              </div>
            )}
            {phoneStatus === "ok" && (
              <p className="cc-field-help">Zona centrada na posição deste telemóvel{phoneAccuracy ? ` (precisão de cerca de ${phoneAccuracy} m)` : ""}.</p>
            )}
            {form.useZone && center && (
              <label className="cc-field">
                <span>Raio da zona</span>
                <select
                  value={form.radiusM}
                  onChange={(e) => setForm((f) => ({ ...f, radiusM: Number(e.target.value) }))}
                  disabled={submitting}
                >
                  {ZONE_RADII.map((r) => <option key={r} value={r}>{formatRadius(r)}</option>)}
                </select>
              </label>
            )}
            <p className="cc-field-help">No fim do prazo o veículo volta sozinho a Protegido e recebe um email.</p>
          </fieldset>
        )}

        {form.mode === "LONG_ABSENCE" && (
          <label className="cc-field">
            <span>Duração</span>
            <select
              value={form.durationMin ?? ""}
              onChange={(e) => setForm((f) => ({ ...f, durationMin: e.target.value === "" ? null : Number(e.target.value) }))}
              disabled={submitting}
            >
              {ABSENCE_DURATIONS.map((d) => <option key={d.label} value={d.minutes ?? ""}>{d.label}</option>)}
            </select>
          </label>
        )}

        <p className="cc-field-help">
          O dispositivo recebe a mudança na próxima ligação ao servidor (normalmente em menos de 5 minutos).
        </p>

        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}

        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onClose} disabled={submitting}>Cancelar</button>
          <button
            type="submit"
            className="cc-primary-button"
            disabled={submitting}
          >
            {submitting ? "A guardar..." : `Mudar para ${MODE_INFO[form.mode].label}`}
          </button>
        </div>
      </form>
      {askPin && (
        <PinPrompt
          hint={`Para mudar para o modo ${MODE_INFO[form.mode].label}.`}
          onPin={submitWithPin}
          onDone={() => { if (changedRef.current) onDone(changedRef.current); }}
          onCancel={() => setAskPin(false)}
        />
      )}
    </Dialog>
  );
}
