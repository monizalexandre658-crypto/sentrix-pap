// Notificações Web Push: iPhone (só com a app adicionada ao ecrã principal, iOS 16.4 ou mais recente),
// Chrome, Edge e Firefox. A app Android usa o Firebase (services/push.ts) e não passa por aqui.
// O iOS só deixa pedir autorização depois de um toque da pessoa, por isso há um botão em vez de um pedido automático.
import { Capacitor } from "@capacitor/core";
import { apiFetch, API_URL } from "./api";

const SUB_KEY = "sentrix_webpush_sub";

export type WebPushState =
  | "unsupported"   // browser sem notificações
  | "needs-install" // iPhone/iPad no Safari: primeiro adicionar ao ecrã principal
  | "server-off"    // o servidor não tem Web Push configurado
  | "denied"        // a pessoa bloqueou as notificações nas definições
  | "off"           // pode ativar
  | "on";           // ativas neste aparelho

export function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function supported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** O botão só existe no browser (na app Android as notificações vêm pelo Firebase). */
export function webPushRelevant(): boolean {
  return !Capacitor.isNativePlatform();
}

/** Regista o service worker cedo, para o estado "on" sobreviver a recarregar a página. Nunca lança. */
export function registerServiceWorker(): void {
  if (!webPushRelevant() || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => { /* sem service worker: sem notificações */ });
}

let cachedKey: string | null | undefined;
async function serverKey(): Promise<string | null> {
  if (cachedKey !== undefined) return cachedKey;
  try {
    const res = await fetch(`${API_URL}/api/push/web-key`);
    const data = (await res.json()) as { publicKey?: string | null };
    cachedKey = res.ok ? data.publicKey ?? null : null;
  } catch {
    return null; // sem rede: tenta outra vez da próxima vez
  }
  return cachedKey;
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function webPushState(): Promise<WebPushState> {
  if (!supported()) return isIos() && !isStandalone() ? "needs-install" : "unsupported";
  if (isIos() && !isStandalone()) return "needs-install";
  if (Notification.permission === "denied") return "denied";
  if (!(await serverKey())) return "server-off";
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    return sub && Notification.permission === "granted" ? "on" : "off";
  } catch {
    return "off";
  }
}

/** Chamar só a partir de um toque (o iOS exige). Pede autorização, subscreve e envia a subscrição ao servidor. */
export async function enableWebPush(): Promise<WebPushState> {
  const key = await serverKey();
  if (!key) return "server-off";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription())
    ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
  const token = JSON.stringify(sub.toJSON());
  // apiFetch devolve o corpo já lido e lança um erro se o servidor recusar.
  await apiFetch("/api/push/tokens", { method: "POST", body: JSON.stringify({ token, platform: "web" }) });
  try { localStorage.setItem(SUB_KEY, token); } catch { /* sem armazenamento: volta a registar quando ativar */ }
  return "on";
}

/** Desligar neste aparelho: o servidor esquece a subscrição e o browser cancela-a. */
export async function disableWebPush(): Promise<WebPushState> {
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await apiFetch("/api/push/tokens/remove", { method: "POST", body: JSON.stringify({ token: JSON.stringify(sub.toJSON()), platform: "web" }) }).catch(() => {});
      await sub.unsubscribe();
    }
  } finally {
    try { localStorage.removeItem(SUB_KEY); } catch { /* nada a remover */ }
  }
  return "off";
}

/** Ao sair da conta: este browser deixa de receber os avisos desta conta. Chamar ANTES de apagar a sessão. */
export function unregisterWebPush(): void {
  let token: string | null = null;
  // A pergunta "Notificações" volta a aparecer da próxima vez que alguém entrar neste aparelho.
  try { localStorage.removeItem("sentrix_webpush_asked"); } catch { /* nada a remover */ }
  try { token = localStorage.getItem(SUB_KEY); localStorage.removeItem(SUB_KEY); } catch { /* nada a remover */ }
  if (!token) return;
  apiFetch("/api/push/tokens/remove", { method: "POST", body: JSON.stringify({ token, platform: "web" }) }).catch(() => {});
  navigator.serviceWorker?.getRegistration("/").then((r) => r?.pushManager.getSubscription()).then((s) => s?.unsubscribe()).catch(() => {});
}
