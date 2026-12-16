// Notificações push (Android, Firebase Cloud Messaging) para os alertas do carro: os urgentes, como "Ninguém fica para trás",
// no canal "sentrix_urgente"; os outros no canal "sentrix_avisos".
// Sem google-services.json na app ou sem FCM no servidor, nada parte: os avisos seguem por email e no ecrã.
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { apiFetch } from "./api";

const PUSH_TOKEN_KEY = "sentrix_push_token";
let started = false;

export function isPushAvailable(): boolean {
  return Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("PushNotifications");
}

/** Pede autorização, cria o canal urgente e envia o token ao servidor. Pode ser chamado várias vezes. */
export async function registerPush(): Promise<"ok" | "denied" | "unavailable"> {
  if (!isPushAvailable()) return "unavailable";
  try {
    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") perm = await PushNotifications.requestPermissions();
    if (perm.receive !== "granted") return "denied";
    await PushNotifications.createChannel({
      id: "sentrix_urgente",
      name: "Avisos urgentes",
      description: "Alguém ficou no carro e outras situações que pedem resposta imediata.",
      importance: 5,
      visibility: 1,
      vibration: true,
    });
    // Os outros alertas do carro (modo que terminou, comunicação perdida, visita do técnico…): canal normal.
    await PushNotifications.createChannel({
      id: "sentrix_avisos",
      name: "Avisos do carro",
      description: "Alertas do veículo que não precisam de resposta imediata.",
      importance: 3,
      visibility: 1,
      vibration: true,
    });
    if (!started) {
      started = true;
      await PushNotifications.addListener("registration", (t) => {
        try { localStorage.setItem(PUSH_TOKEN_KEY, t.value); } catch { /* sem armazenamento: volta a registar no próximo arranque */ }
        apiFetch("/api/push/tokens", { method: "POST", body: JSON.stringify({ token: t.value, platform: "android" }) }).catch(() => {});
      });
      await PushNotifications.addListener("registrationError", () => { started = false; });
    }
    await PushNotifications.register();
    return "ok";
  } catch {
    // Sem Firebase configurado o registo falha aqui: o resto da app continua.
    return "unavailable";
  }
}

/** Ao sair: o servidor deixa de enviar avisos desta conta para este telemóvel. Chamar ANTES de apagar a sessão. */
export function unregisterPush(): void {
  let token: string | null = null;
  try { token = localStorage.getItem(PUSH_TOKEN_KEY); localStorage.removeItem(PUSH_TOKEN_KEY); } catch { /* nada a remover */ }
  if (!token) return;
  apiFetch("/api/push/tokens/remove", { method: "POST", body: JSON.stringify({ token }) }).catch(() => {});
}
