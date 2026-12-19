import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Vehicle } from "../../types/vehicle";
import {
  backgroundKeyStatus, backgroundUnlock, describeKeyError, getLocalKey, isPhoneKeyAvailable, listPhoneKeys, localKeyHealthy,
  PhoneKeySession, registerThisPhone, revokePhoneKey, startBackgroundKey, stopBackgroundKey, vaultStatus,
  type BackgroundStatus, type KeySessionState, type LocalPhoneKey, type PhoneKeyView,
} from "../../services/phoneKey";
import "./phone-key.css";
import Skeleton from "../common/Skeleton";
import { PinPrompt } from "../common/PinPad";
import SwipeRow from "../common/SwipeRow";
import XrayCar, { type XrayPart } from "../common/XrayCar";

const KEY_PARTS: XrayPart[] = [{ id: "device", label: "Dispositivo SentriX", at: [421, 70] }];

/** O telemóvel fala por Bluetooth com o dispositivo escondido no carro: o desenho em vez do texto. */
function KeyPicture({ linked, vehicle }: { linked: boolean; vehicle: Vehicle }) {
  return (
    <div className="pk-picture">
      <XrayCar label="O telemóvel liga-se por Bluetooth ao dispositivo SentriX dentro do carro" vehicle={vehicle} parts={KEY_PARTS}>
        {({ device: [x, y] }) => (
          <>
            <path className={`pk-link${linked ? " is-linked" : ""}`} d={`M925 660C830 560 ${x + 190} ${y + 120} ${x + 31} ${y + 18}`} />
            <g className="pk-phone">
              <rect x="912" y="590" width="104" height="190" rx="22" />
              <path d="M946 612h36" />
              <path className="pk-phone-key" d="M964 660a20 20 0 1 1-.1 0zM964 700v48M964 728h16M964 746h12" />
            </g>
          </>
        )}
      </XrayCar>
      <p className="pk-caption">O seu telemóvel é a chave. Sem ele por perto, recebe um aviso.</p>
    </div>
  );
}

interface PhoneKeyPanelProps {
  vehicle: Vehicle;
}

const MAX_ACTIVE = 4;

function formatDate(value: string): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("pt-PT", { day: "2-digit", month: "short", year: "numeric" });
}

function formatTime(at: number | null): string {
  if (!at) return "—";
  return new Date(at).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const STATE_TEXT: Record<KeySessionState, string> = {
  idle: "Desligado",
  scanning: "À procura do SentriX…",
  connecting: "A ligar…",
  connected: "Ligado",
  error: "Sem ligação",
};

export default function PhoneKeyPanel({ vehicle }: PhoneKeyPanelProps) {
  const native = isPhoneKeyAvailable();
  const serial = vehicle.device?.serial ?? null;
  const [keys, setKeys] = useState<PhoneKeyView[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [local, setLocal] = useState<LocalPhoneKey | null>(() => getLocalKey(vehicle.id));
  const [localOk, setLocalOk] = useState<boolean | null>(null);
  const [vaultNote, setVaultNote] = useState("");

  const refresh = useCallback(async () => {
    setLoadError("");
    try {
      setKeys(await listPhoneKeys(vehicle.id));
    } catch (error) {
      setLoadError(describeKeyError(error));
    }
    const current = getLocalKey(vehicle.id);
    setLocal(current);
    setLocalOk(current ? await localKeyHealthy(vehicle.id) : null);
  }, [vehicle.id]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!native) return;
    void vaultStatus().then((s) => {
      if (!s.supported) setVaultNote("Este telemóvel tem Android antigo: a chave precisa de Android 11 ou mais recente.");
      else if (!s.secureLockScreen) setVaultNote("Defina um bloqueio de ecrã (PIN, padrão ou palavra-passe) neste telemóvel para poder usar a chave.");
      else setVaultNote("");
    });
  }, [native]);

  // A chave local só conta se a chave do servidor continuar ativa (pode ter sido revogada noutro aparelho).
  const serverKey = local && keys ? keys.find((k) => k.id === local.keyId) ?? null : null;
  const localActive = Boolean(local && serverKey && !serverKey.revokedAt && localOk);
  const active = (keys ?? []).filter((k) => !k.revokedAt);
  const revoked = (keys ?? []).filter((k) => k.revokedAt);

  return (
    <div className="pk-panel">
      <KeyPicture linked={localActive} vehicle={vehicle} />

      {!serial && <div className="pk-card pk-warn">Associe primeiro um dispositivo SentriX a este veículo.</div>}

      {serial && native && (
        localActive && local
          ? <ThisPhoneCard keyInfo={local} />
          : <RegisterCard
              vehicleId={vehicle.id}
              serial={serial}
              disabledReason={vaultNote || (active.length >= MAX_ACTIVE ? `Já há ${MAX_ACTIVE} telemóveis ativos: revogue um para registar este.` : "")}
              stale={Boolean(local && keys && !localActive)}
              onRegistered={() => void refresh()}
            />
      )}

      {serial && !native && (
        <div className="pk-card pk-muted">
          Para registar a chave, abra a app SentriX no Android.
        </div>
      )}

      <section className="pk-section" aria-label="Telemóveis registados">
        <h3>Telemóveis registados <span className="pk-count">{active.length}/{MAX_ACTIVE}</span></h3>
        {loadError && <div className="cc-dialog-error" role="alert"><p>{loadError}</p></div>}
        {keys === null && !loadError && <Skeleton count={2} label="A carregar as chaves…" />}
        {keys !== null && active.length === 0 && <p className="pk-muted-text">Nenhum telemóvel registado.</p>}
        <ul className="pk-list">
          {active.map((k) => (
            <KeyRow key={k.id} vehicleId={vehicle.id} item={k} isThisPhone={local?.keyId === k.id} onRevoked={() => void refresh()} />
          ))}
        </ul>
        {revoked.length > 0 && (
          <details className="pk-revoked">
            <summary>Revogados ({revoked.length})</summary>
            <ul className="pk-list">
              {revoked.map((k) => (
                <li key={k.id} className="pk-row pk-row-revoked">
                  <div>
                    <strong>{k.label}</strong>
                    <span>{k.revokedReason === "STOLEN" ? "Roubado" : "Revogado"} em {formatDate(k.revokedAt ?? "")}</span>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </div>
  );
}

function RegisterCard({ vehicleId, serial, disabledReason, stale, onRegistered }: {
  vehicleId: number; serial: string; disabledReason: string; stale: boolean; onRegistered: () => void;
}) {
  const [label, setLabel] = useState("O meu telemóvel");
  const [askPin, setAskPin] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    setAskPin(true);
  }

  async function register(pin: string) {
    try {
      await registerThisPhone(vehicleId, serial, label.trim(), pin);
    } catch (err) {
      throw new Error(describeKeyError(err));
    }
  }

  return (
    <form className="pk-card" onSubmit={submit}>
      <h3>Registar este telemóvel</h3>
      {stale && <p className="pk-muted-text">A chave que este telemóvel tinha já não é válida (foi revogada ou o bloqueio do ecrã mudou).</p>}
      {disabledReason ? (
        <p className="pk-muted-text">{disabledReason}</p>
      ) : (
        <>
          <label className="cc-field">
            <span>Nome do telemóvel</span>
            <input value={label} maxLength={40} required onChange={(e) => setLabel(e.target.value)} />
          </label>
          <button type="submit" className="cc-primary-button" disabled={!label.trim()}>Registar como chave</button>
          {askPin && (
            <PinPrompt
              hint="Para registar este telemóvel como chave."
              onPin={register}
              onDone={() => { setAskPin(false); onRegistered(); }}
              onCancel={() => setAskPin(false)}
            />
          )}
          <p className="pk-fine">
            Ao ligar o carro, é pedida a impressão digital ou o código do telemóvel.
          </p>
        </>
      )}
    </form>
  );
}

const BG_STATE_TEXT: Record<string, string> = {
  idle: "Desligado",
  scanning: "À procura do carro",
  connecting: "A ligar…",
  connected: "Perto do carro",
  bluetooth_off: "Bluetooth desligado",
};

function ThisPhoneCard({ keyInfo }: { keyInfo: LocalPhoneKey }) {
  const [state, setState] = useState<KeySessionState>("idle");
  const [detail, setDetail] = useState("");
  const [lastPresence, setLastPresence] = useState<number | null>(null);
  const [lastAuth, setLastAuth] = useState<number | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [message, setMessage] = useState("");
  const [bg, setBg] = useState<BackgroundStatus | null>(null);
  const [bgBusy, setBgBusy] = useState(false);
  const sessionRef = useRef<PhoneKeySession | null>(null);

  useEffect(() => () => { void sessionRef.current?.stop(); sessionRef.current = null; }, []);

  // Estado do serviço em segundo plano (lido de 2 em 2 s enquanto este ecrã está aberto).
  useEffect(() => {
    let alive = true;
    const read = async () => { const s = await backgroundKeyStatus(); if (alive) setBg(s); };
    void read();
    const timer = window.setInterval(() => void read(), 2000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  const background = Boolean(bg?.running && bg.alias === keyInfo.alias);

  async function connect() {
    setMessage("");
    await sessionRef.current?.stop();
    const session = new PhoneKeySession(keyInfo, {
      onState: (s, d) => { setState(s); setDetail(d ?? ""); },
      onProofSent: (kind, at) => (kind === "A" ? setLastAuth(at) : setLastPresence(at)),
    });
    sessionRef.current = session;
    await session.start();
  }

  async function disconnect() {
    await sessionRef.current?.stop();
    sessionRef.current = null;
  }

  async function unlock() {
    setUnlocking(true);
    setMessage("");
    try {
      if (background) {
        await backgroundUnlock();
        setMessage("Confirme a identidade: a prova de dono sai logo a seguir.");
      } else if (sessionRef.current) {
        await sessionRef.current.unlock();
        setMessage("Prova de dono enviada. Pode ligar o carro.");
      }
    } catch (error) {
      setMessage(describeKeyError(error));
    } finally {
      setUnlocking(false);
    }
  }

  async function toggleBackground() {
    setBgBusy(true);
    setMessage("");
    try {
      if (background) {
        await stopBackgroundKey();
      } else {
        // A ligação Bluetooth passa a ser do serviço: a da app fecha-se (o SentriX aceita um telemóvel de cada vez).
        await disconnect();
        await startBackgroundKey(keyInfo);
      }
      setBg(await backgroundKeyStatus());
    } catch (error) {
      setMessage(describeKeyError(error));
    } finally {
      setBgBusy(false);
    }
  }

  const connected = background ? bg?.state === "connected" : state === "connected";
  const working = state === "scanning" || state === "connecting";
  const stateClass = background ? (bg?.state === "bluetooth_off" ? "error" : bg?.state ?? "idle") : state;
  const stateText = background ? BG_STATE_TEXT[bg?.state ?? "idle"] ?? "Ativo" : STATE_TEXT[state];
  const presenceAt = background ? (bg?.lastPresenceAt || null) : lastPresence;
  const authAt = background ? (bg?.lastAuthAt || null) : lastAuth;

  return (
    <div className="pk-card pk-this">
      <div className="pk-this-head">
        <div>
          <span className="pk-kicker">Este telemóvel</span>
          <h3>{keyInfo.label}</h3>
        </div>
        <span className={`pk-state pk-state-${stateClass}`}>{stateText}</span>
      </div>
      {!background && state === "error" && detail && <p className="pk-muted-text">{detail}</p>}
      {background && bg?.lastError && <p className="pk-muted-text">{bg.lastError}</p>}

      {background ? (
        <button type="button" className="cc-primary-button pk-unlock" onClick={() => void unlock()} disabled={unlocking || !connected}>
          {unlocking ? "A confirmar…" : connected ? "Sou o dono — ligar o carro" : "À espera do carro…"}
        </button>
      ) : connected ? (
        <div className="pk-actions">
          <button type="button" className="cc-primary-button pk-unlock" onClick={() => void unlock()} disabled={unlocking}>
            {unlocking ? "A confirmar…" : "Sou o dono — ligar o carro"}
          </button>
          <button type="button" className="cc-button" onClick={() => void disconnect()}>Desligar</button>
        </div>
      ) : (
        <button type="button" className="cc-primary-button" onClick={() => void connect()} disabled={working}>
          {working ? STATE_TEXT[state] : "Ligar ao SentriX"}
        </button>
      )}
      {message && <p className="pk-message" role="status">{message}</p>}

      <label className="pk-switch">
        <input type="checkbox" checked={background} onChange={() => void toggleBackground()} disabled={bgBusy} />
        <span className="pk-switch-track" aria-hidden="true" />
        <span className="pk-switch-text">
          <strong>Chave em segundo plano</strong>
          <span>Funciona com a app fechada.</span>
        </span>
      </label>

      <dl className="pk-stats">
        <div><dt>Presença enviada</dt><dd>{formatTime(presenceAt)}</dd></div>
        <div><dt>Prova de dono</dt><dd>{formatTime(authAt)}</dd></div>
      </dl>
      <p className="pk-fine">
        {background ? "" : "Sem segundo plano, só funciona com este ecrã aberto. "}
        O resultado de cada prova aparece nos Eventos.
      </p>
    </div>
  );
}

function KeyRow({ vehicleId, item, isThisPhone, onRevoked }: {
  vehicleId: number; item: PhoneKeyView; isThisPhone: boolean; onRevoked: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [stolen, setStolen] = useState(false);
  const [askPin, setAskPin] = useState(false);

  async function revoke(pin: string) {
    try {
      await revokePhoneKey(vehicleId, item.id, pin, stolen);
    } catch (err) {
      throw new Error(describeKeyError(err));
    }
  }

  return (
    <li>
      <SwipeRow disabled={open} action={{ label: "Revogar", doneLabel: "Revogado", icon: "trash", tone: "danger", confirms: true, run: () => setOpen(true) }}>
        <div className="pk-row">
          <div className="pk-row-main">
            <div>
              <strong>{item.label}{isThisPhone && <em className="pk-badge">este</em>}</strong>
              <span>Chave n.º {item.keyIndex} · desde {formatDate(item.createdAt)}</span>
            </div>
            {!open && <button type="button" className="pk-link" onClick={() => setOpen(true)}>Revogar</button>}
          </div>
          {open && (
            <form className="pk-revoke" onSubmit={(event) => { event.preventDefault(); setAskPin(true); }}>
              <label className="pk-check">
                <input type="checkbox" checked={stolen} onChange={(e) => setStolen(e.target.checked)} />
                <span>Este telemóvel foi roubado ou perdido</span>
              </label>
              <div className="pk-actions">
                <button type="button" className="cc-button" onClick={() => setOpen(false)}>Cancelar</button>
                <button type="submit" className="cc-primary-button pk-danger">Revogar</button>
              </div>
            </form>
          )}
        </div>
      </SwipeRow>
      {askPin && (
        <PinPrompt
          hint={`Para revogar a chave «${item.label}».`}
          onPin={revoke}
          onDone={onRevoked}
          onCancel={() => setAskPin(false)}
        />
      )}
    </li>
  );
}
