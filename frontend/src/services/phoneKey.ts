// SentriX — chave do telemóvel na app Android.
//
// Registo: o servidor gera os dois segredos e entrega-os UMA vez; a app passa-os logo para o cofre do Android
// (plugin nativo PhoneKeyVault) e não os guarda em mais lado nenhum. Neste telemóvel fica só o que não é secreto
// (índice da chave, identificador do dispositivo, número de série) para saber a que carro responder.
// Ligação: Bluetooth ao SentriX ("SentriX-XXXX"), lê o desafio, o cofre assina, a app escreve a prova.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { BleClient } from "@capacitor-community/bluetooth-le";
import { apiFetch, ApiError } from "./api";
import {
  advertisedName, base64ToBytes, buildProofMessage, bytesToBase64, CHALLENGE_TTL_MS, contextFromPosition, decodeChallenge,
  encodeProof, hexToBytes, PHONEKEY_CHALLENGE_UUID, PHONEKEY_PROOF_UUID, PHONEKEY_SERVICE_UUID,
  type Challenge, type PhoneContext, type ProofKind,
} from "../lib/phoneKeyProtocol";

// ── Cofre (plugin nativo, android/app/src/main/java/pt/sentrix/app/PhoneKeyPlugin.java) ──
interface VaultStatus { supported: boolean; sdk: number; secureLockScreen: boolean; biometric: boolean }
interface PhoneKeyVaultPlugin {
  status(): Promise<VaultStatus>;
  hasKeys(o: { alias: string }): Promise<{ presence: boolean; auth: boolean }>;
  importKeys(o: { alias: string; presenceSecret: string; authSecret: string }): Promise<void>;
  deleteKeys(o: { alias: string }): Promise<void>;
  sign(o: { alias: string; kind: ProofKind; message: string; prompt?: boolean; reason?: string }): Promise<{ tag: string }>;
  startBackground(o: { alias: string; keyIndex: number; deviceIdHex: string; serial: string }): Promise<void>;
  stopBackground(): Promise<void>;
  backgroundStatus(): Promise<BackgroundStatus>;
  backgroundUnlock(): Promise<void>;
}

/** Estado do serviço em segundo plano (PhoneKeyService.java). */
export interface BackgroundStatus {
  running: boolean;
  enabled: boolean;
  alias: string | null;
  state: "idle" | "scanning" | "connecting" | "connected" | "bluetooth_off" | string;
  lastPresenceAt: number;
  lastAuthAt: number;
  lastError: string;
}
const Vault = registerPlugin<PhoneKeyVaultPlugin>("PhoneKeyVault");

export function isPhoneKeyAvailable(): boolean {
  return Capacitor.getPlatform() === "android";
}

export async function vaultStatus(): Promise<VaultStatus> {
  if (!isPhoneKeyAvailable()) return { supported: false, sdk: 0, secureLockScreen: false, biometric: false };
  return Vault.status();
}

// ── Servidor ──
export interface PhoneKeyView {
  id: number;
  keyIndex: number;
  label: string;
  createdAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export async function listPhoneKeys(vehicleId: number): Promise<PhoneKeyView[]> {
  const data = await apiFetch(`/api/vehicles/${vehicleId}/phone-keys`);
  return Array.isArray(data.phoneKeys) ? data.phoneKeys : [];
}

export async function revokePhoneKey(vehicleId: number, keyId: number, pin: string, stolen = false): Promise<void> {
  await apiFetch(`/api/vehicles/${vehicleId}/phone-keys/${keyId}/revoke`, {
    method: "POST",
    body: JSON.stringify({ pin, stolen }),
  });
  const local = getLocalKey(vehicleId);
  if (local && local.keyId === keyId) await forgetLocalKey(vehicleId);
}

// ── O que este telemóvel sabe (sem segredos) ──
export interface LocalPhoneKey {
  vehicleId: number;
  keyId: number;
  keyIndex: number;
  label: string;
  deviceIdHex: string;
  serial: string;
  alias: string;
}

const LOCAL_PREFIX = "sentrix_phonekey_";

export function getLocalKey(vehicleId: number): LocalPhoneKey | null {
  try {
    const raw = localStorage.getItem(LOCAL_PREFIX + vehicleId);
    if (!raw) return null;
    const v = JSON.parse(raw) as LocalPhoneKey;
    return v && v.vehicleId === vehicleId && typeof v.alias === "string" ? v : null;
  } catch {
    return null;
  }
}

async function forgetLocalKey(vehicleId: number): Promise<void> {
  const local = getLocalKey(vehicleId);
  if (local && isPhoneKeyAvailable()) {
    // A chave deixou de valer: o serviço em segundo plano (se for desta chave) também pára.
    const bg = await Vault.backgroundStatus().catch(() => null);
    if (bg?.alias === local.alias) await Vault.stopBackground().catch(() => undefined);
    await Vault.deleteKeys({ alias: local.alias }).catch(() => undefined);
  }
  try { localStorage.removeItem(LOCAL_PREFIX + vehicleId); } catch { /* sem armazenamento */ }
}

/** A chave deste telemóvel ainda está no cofre? (pode ter sido apagada ao mudar o bloqueio do ecrã). */
export async function localKeyHealthy(vehicleId: number): Promise<boolean> {
  const local = getLocalKey(vehicleId);
  if (!local || !isPhoneKeyAvailable()) return false;
  const k = await Vault.hasKeys({ alias: local.alias }).catch(() => ({ presence: false, auth: false }));
  return k.presence && k.auth;
}

/**
 * Regista ESTE telemóvel como chave do veículo. Se o cofre recusar os segredos, a chave acabada de criar no
 * servidor é revogada logo (com o mesmo PIN): não fica uma chave ativa que nenhum telemóvel tem.
 */
export async function registerThisPhone(vehicleId: number, serial: string, label: string, pin: string): Promise<LocalPhoneKey> {
  if (!isPhoneKeyAvailable()) throw new Error("A chave do telemóvel só funciona na app Android.");
  const status = await Vault.status();
  if (!status.supported) throw new Error("É preciso Android 11 ou mais recente.");
  if (!status.secureLockScreen) throw new Error("Defina primeiro um bloqueio de ecrã (PIN, padrão ou palavra-passe) neste telemóvel.");

  const data = await apiFetch(`/api/vehicles/${vehicleId}/phone-keys`, {
    method: "POST",
    body: JSON.stringify({ label, pin }),
  });
  const reg = data.phoneKey as PhoneKeyView & { deviceId: string; presenceSecret: string; authSecret: string };
  const alias = `v${vehicleId}k${reg.id}`;
  try {
    await Vault.importKeys({ alias, presenceSecret: reg.presenceSecret, authSecret: reg.authSecret });
  } catch (error) {
    await apiFetch(`/api/vehicles/${vehicleId}/phone-keys/${reg.id}/revoke`, { method: "POST", body: JSON.stringify({ pin }) }).catch(() => undefined);
    throw new Error(error instanceof Error && error.message ? error.message : "O cofre do telemóvel recusou a chave.");
  } finally {
    // Os segredos deixam de existir no JavaScript (o objeto da resposta é descartado).
    reg.presenceSecret = "";
    reg.authSecret = "";
  }
  const previous = getLocalKey(vehicleId);
  if (previous && previous.alias !== alias) await Vault.deleteKeys({ alias: previous.alias }).catch(() => undefined);
  const local: LocalPhoneKey = {
    vehicleId, keyId: reg.id, keyIndex: reg.keyIndex, label: reg.label, deviceIdHex: reg.deviceId, serial, alias,
  };
  try { localStorage.setItem(LOCAL_PREFIX + vehicleId, JSON.stringify(local)); } catch { /* sem armazenamento */ }
  return local;
}

// ── Posição para o contexto assinado (opcional: sem ela a prova vai sem posição) ──
function currentPosition(timeoutMs = 4000): Promise<GeolocationPosition | null> {
  if (!("geolocation" in navigator)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => { window.clearTimeout(timer); resolve(p); },
      () => { window.clearTimeout(timer); resolve(null); },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: timeoutMs },
    );
  });
}

// ── Ligação Bluetooth ──
export type KeySessionState = "idle" | "scanning" | "connecting" | "connected" | "error";

export interface KeySessionEvents {
  onState?: (state: KeySessionState, detail?: string) => void;
  /** Uma prova foi escrita no SentriX (o dispositivo não responde se a aceitou: confirma-se nos eventos). */
  onProofSent?: (kind: ProofKind, at: number) => void;
}

const SCAN_TIMEOUT_MS = 15000;

/**
 * Sessão com o SentriX do veículo. Enquanto está ligada, envia uma prova PRESENCE a cada desafio novo (5 s);
 * unlock() envia a prova AUTH (pede a impressão digital ou o código se a última autenticação tiver mais de 2 min).
 */
export class PhoneKeySession {
  private deviceAddress: string | null = null;
  private challenge: { value: Challenge; at: number } | null = null;
  private context: PhoneContext = contextFromPosition(null);
  private contextAt = 0;
  private stopped = false;
  private sending = false;

  private readonly key: LocalPhoneKey;
  private readonly events: KeySessionEvents;

  constructor(key: LocalPhoneKey, events: KeySessionEvents = {}) {
    this.key = key;
    this.events = events;
  }

  private setState(state: KeySessionState, detail?: string) {
    this.events.onState?.(state, detail);
  }

  async start(): Promise<void> {
    this.stopped = false;
    try {
      await BleClient.initialize({ androidNeverForLocation: false });
      if (!(await BleClient.isEnabled())) throw new Error("Ligue o Bluetooth do telemóvel.");
      this.setState("scanning");
      const address = await this.scan();
      if (this.stopped) return;
      this.setState("connecting");
      await BleClient.connect(address, () => this.handleDisconnect());
      this.deviceAddress = address;
      await BleClient.startNotifications(address, PHONEKEY_SERVICE_UUID, PHONEKEY_CHALLENGE_UUID, (value) => this.onChallenge(value, true));
      // O valor atual pode ter até 5 s: serve para uma primeira prova; a seguinte usa o desafio notificado.
      const current = await BleClient.read(address, PHONEKEY_SERVICE_UUID, PHONEKEY_CHALLENGE_UUID);
      this.onChallenge(current, false);
      this.setState("connected");
      void this.refreshContext();
    } catch (error) {
      await this.stop();
      this.setState("error", error instanceof Error ? error.message : "Não foi possível ligar ao SentriX.");
    }
  }

  private scan(): Promise<string> {
    const wanted = advertisedName(this.key.serial);
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        void BleClient.stopLEScan().catch(() => undefined).then(fn);
      };
      const timer = window.setTimeout(() => finish(() => reject(new Error(`${wanted} não foi encontrado. Aproxime-se do carro.`))), SCAN_TIMEOUT_MS);
      BleClient.requestLEScan({ services: [PHONEKEY_SERVICE_UUID] }, (result) => {
        const name = result.localName ?? result.device.name;
        if (name === wanted) finish(() => resolve(result.device.deviceId));
      }).catch((error) => finish(() => reject(error)));
    });
  }

  private onChallenge(view: DataView, fresh: boolean) {
    try {
      const value = decodeChallenge(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
      // Sem notificação não se sabe a idade: conta-se como já com 4 s (só serve se a prova sair logo).
      this.challenge = { value, at: fresh ? Date.now() : Date.now() - 4000 };
      void this.sendPresence();
    } catch {
      // desafio mal formado: espera pelo próximo
    }
  }

  private handleDisconnect() {
    this.deviceAddress = null;
    this.challenge = null;
    if (!this.stopped) this.setState("error", "A ligação ao SentriX caiu.");
  }

  private async refreshContext() {
    const p = await currentPosition();
    this.context = contextFromPosition(p ? { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy, speed: p.coords.speed } : null);
    this.contextAt = Date.now();
  }

  private async sendPresence() {
    if (this.sending) return;
    this.sending = true;
    try { await this.send("P", false); } catch { /* repete no próximo desafio */ }
    finally { this.sending = false; }
    if (Date.now() - this.contextAt > 20000) void this.refreshContext();
  }

  /** Prova de que é o dono (chave AUTH). Envia já e outra vez no desafio seguinte (o primeiro pode expirar). */
  async unlock(): Promise<void> {
    if (!this.deviceAddress) throw new Error("Ainda não está ligado ao SentriX.");
    await this.send("A", true);
    const first = this.challenge?.value.counter;
    await new Promise<void>((resolve) => {
      const started = Date.now();
      const poll = window.setInterval(() => {
        if (this.challenge?.value.counter !== first || Date.now() - started > CHALLENGE_TTL_MS + 1000) {
          window.clearInterval(poll);
          resolve();
        }
      }, 200);
    });
    if (this.challenge?.value.counter !== first) await this.send("A", false).catch(() => undefined);
  }

  private async send(kind: ProofKind, prompt: boolean): Promise<void> {
    const address = this.deviceAddress;
    const ch = this.challenge;
    if (!address || !ch) throw new Error("Sem desafio do SentriX.");
    const message = buildProofMessage(kind, hexToBytes(this.key.deviceIdHex), ch.value, this.context);
    let tag: Uint8Array;
    try {
      const r = await Vault.sign({ alias: this.key.alias, kind, message: bytesToBase64(message), prompt });
      tag = base64ToBytes(r.tag);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "INVALIDATED") throw new Error("A chave deste telemóvel deixou de ser válida. Registe-o de novo.");
      throw error;
    }
    // A autenticação pode ter demorado: se o desafio mudou entretanto, assina o novo (já sem pedir de novo).
    const latest = this.challenge;
    if (latest && latest.value.counter !== ch.value.counter) {
      const again = buildProofMessage(kind, hexToBytes(this.key.deviceIdHex), latest.value, this.context);
      tag = base64ToBytes((await Vault.sign({ alias: this.key.alias, kind, message: bytesToBase64(again), prompt: false })).tag);
      await this.write(address, kind, tag);
      return;
    }
    if (Date.now() - ch.at > CHALLENGE_TTL_MS) return; // expirado: o próximo desafio chega em menos de 5 s
    await this.write(address, kind, tag);
  }

  private async write(address: string, kind: ProofKind, tag: Uint8Array) {
    const packet = encodeProof(this.key.keyIndex, kind, this.context, tag);
    await BleClient.write(address, PHONEKEY_SERVICE_UUID, PHONEKEY_PROOF_UUID, new DataView(packet.buffer));
    this.events.onProofSent?.(kind, Date.now());
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const address = this.deviceAddress;
    this.deviceAddress = null;
    this.challenge = null;
    if (address) {
      await BleClient.stopNotifications(address, PHONEKEY_SERVICE_UUID, PHONEKEY_CHALLENGE_UUID).catch(() => undefined);
      await BleClient.disconnect(address).catch(() => undefined);
    }
    this.setState("idle");
  }
}

export function describeKeyError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "PIN_REJECTED") return "PIN incorreto.";
    if (error.code === "LIMIT") return error.message;
  }
  const code = (error as { code?: string } | null)?.code;
  if (code === "AUTH_CANCELLED") return "Confirmação cancelada.";
  if (code === "LOCKED") return "Desbloqueie o telemóvel para usar a chave.";
  return error instanceof Error && error.message ? error.message : "Não foi possível concluir.";
}

// ── Chave em segundo plano (serviço Android com notificação) ──

/**
 * Liga a chave em segundo plano: pede antes as permissões de Bluetooth (e a da posição, para o contexto assinado
 * deteta o relay). O serviço continua com a app fechada até o dono o parar.
 */
export async function startBackgroundKey(key: LocalPhoneKey): Promise<void> {
  if (!isPhoneKeyAvailable()) throw new Error("A chave em segundo plano só funciona na app Android.");
  await BleClient.initialize({ androidNeverForLocation: false });
  if (!(await BleClient.isEnabled())) throw new Error("Ligue o Bluetooth do telemóvel.");
  await currentPosition(6000); // pede a permissão da posição (opcional: sem ela as provas vão sem posição)
  await Vault.startBackground({ alias: key.alias, keyIndex: key.keyIndex, deviceIdHex: key.deviceIdHex, serial: key.serial });
}

export async function stopBackgroundKey(): Promise<void> {
  if (isPhoneKeyAvailable()) await Vault.stopBackground();
}

export async function backgroundKeyStatus(): Promise<BackgroundStatus | null> {
  if (!isPhoneKeyAvailable()) return null;
  return Vault.backgroundStatus().catch(() => null);
}

/** Impressão digital e prova de dono pelo serviço (a ligação Bluetooth é a dele). */
export async function backgroundUnlock(): Promise<void> {
  await Vault.backgroundUnlock();
}
