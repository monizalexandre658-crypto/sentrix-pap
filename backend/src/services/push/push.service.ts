// Notificações push para a app Android do dono (Firebase Cloud Messaging, API HTTP v1).
//
// Configuração (no servidor, fora do código): FCM_SERVICE_ACCOUNT_FILE = caminho do ficheiro JSON da conta de
// serviço do projeto Firebase. Sem ele, o push fica desligado e os avisos seguem só por email (nunca falha).
// A autenticação usa a google-auth-library, que o backend já tem (entrar com Google): não há dependência nova.
//
// Os tokens que o FCM diz que já não existem (app desinstalada, token renovado) são apagados.

import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";
import type { PrismaClient } from "../../generated/prisma/client";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { writeAuditSafely } from "../audit.service";
import { parseWebSubscription, webPushSender, WebSubscriptionError } from "./web-push";

export const TOKEN_MAX_LENGTH = 4096;
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const SEND_TIMEOUT_MS = 5_000;

export interface PushMessage {
  title: string;
  body: string;
  /** Dados para a app abrir o ecrã certo (só texto). */
  data?: Record<string, string>;
  /** Avisos de vida ou morte: canal urgente, prioridade alta. */
  urgent?: boolean;
}

export type SendResult = "SENT" | "INVALID_TOKEN" | "FAILED";
export type PushSender = (token: string, message: PushMessage) => Promise<SendResult>;

export class PushTokenValidationError extends Error {
  constructor(message: string) { super(message); this.name = "PushTokenValidationError"; }
}

export function validateToken(raw: unknown): string {
  if (typeof raw !== "string") throw new PushTokenValidationError("Token em falta.");
  const token = raw.trim();
  if (token.length < 20 || token.length > TOKEN_MAX_LENGTH || /\s/.test(token)) {
    throw new PushTokenValidationError("Token inválido.");
  }
  return token;
}

/** Corpo do pedido ao FCM (exportado para os testes). */
export function buildFcmBody(token: string, m: PushMessage) {
  return {
    message: {
      token,
      notification: { title: m.title, body: m.body },
      data: m.data ?? {},
      android: {
        priority: m.urgent ? "HIGH" : "NORMAL",
        ttl: m.urgent ? "300s" : "3600s",
        notification: { channel_id: m.urgent ? "sentrix_urgente" : "sentrix_avisos", sound: "default" },
      },
    },
  };
}

let fcmSender: PushSender | null | undefined;

/** Remetente real, ou null se o FCM não estiver configurado neste servidor. */
function defaultSender(): PushSender | null {
  if (fcmSender !== undefined) return fcmSender;
  const file = process.env.FCM_SERVICE_ACCOUNT_FILE;
  if (!file) { fcmSender = null; return null; }
  try {
    const credentials = JSON.parse(readFileSync(file, "utf8")) as { project_id?: string };
    const projectId = credentials.project_id;
    if (!projectId) throw new Error("project_id em falta no ficheiro da conta de serviço");
    const auth = new GoogleAuth({ credentials, scopes: [FCM_SCOPE] });
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`;
    fcmSender = async (token, message) => {
      try {
        const client = await auth.getClient();
        const { token: accessToken } = await client.getAccessToken();
        const res = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
          body: JSON.stringify(buildFcmBody(token, message)),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        if (res.ok) return "SENT";
        const text = await res.text().catch(() => "");
        if (res.status === 404 || text.includes("UNREGISTERED") || (res.status === 400 && text.includes("registration token"))) {
          return "INVALID_TOKEN";
        }
        console.error(`[SentriX Push] FCM respondeu ${res.status}`);
        return "FAILED";
      } catch (err) {
        console.error("[SentriX Push] Envio falhou:", err instanceof Error ? err.message : String(err));
        return "FAILED";
      }
    };
  } catch (err) {
    console.error("[SentriX Push] Configuração do FCM inválida; push desligado:", err instanceof Error ? err.message : String(err));
    fcmSender = null;
  }
  return fcmSender;
}

export interface PushDeps {
  prisma?: PrismaClient;
  /** null = push desligado. Por omissão: FCM se estiver configurado. */
  sender?: PushSender | null;
  /** Subscrições web (iPhone no ecrã principal, browsers). null = desligado. Por omissão: VAPID se estiver configurado. */
  webSender?: PushSender | null;
}

export type PushPlatform = "android" | "web";

export class PushService {
  constructor(private readonly deps: PushDeps = {}) {}
  private get db(): PrismaClient { return this.deps.prisma ?? defaultPrisma; }
  private sender(): PushSender | null { return this.deps.sender !== undefined ? this.deps.sender : defaultSender(); }
  private webSender(): PushSender | null { return this.deps.webSender !== undefined ? this.deps.webSender : webPushSender(); }

  isEnabled(platform: PushPlatform = "android"): boolean {
    return (platform === "web" ? this.webSender() : this.sender()) !== null;
  }

  /** Token guardado: no Android, o do FCM; na web, a subscrição do browser em JSON normalizado. */
  private normalize(rawToken: unknown, platform: PushPlatform): string {
    if (platform !== "web") return validateToken(rawToken);
    try {
      return JSON.stringify(parseWebSubscription(rawToken));
    } catch (e) {
      throw new PushTokenValidationError(e instanceof WebSubscriptionError ? e.message : "Subscrição inválida.");
    }
  }

  /** Regista (ou atualiza) o token deste telemóvel/browser para a conta. Um token pertence a uma só conta. */
  async register(userId: number, rawToken: unknown, rawPlatform?: unknown): Promise<void> {
    const platform: PushPlatform = rawPlatform === "web" ? "web" : "android";
    const token = this.normalize(rawToken, platform);
    await this.db.pushToken.upsert({
      where: { token },
      create: { userId, token, platform },
      update: { userId, platform, lastSeenAt: new Date() },
    });
    await writeAuditSafely({ action: "PUSH_TOKEN_REGISTERED", outcome: "OK", userId, metadata: { platform } });
  }

  /** Remove o token (ao sair da conta). Só apaga se for desta conta. */
  async remove(userId: number, rawToken: unknown, rawPlatform?: unknown): Promise<void> {
    const token = this.normalize(rawToken, rawPlatform === "web" ? "web" : "android");
    const { count } = await this.db.pushToken.deleteMany({ where: { token, userId } });
    if (count > 0) await writeAuditSafely({ action: "PUSH_TOKEN_REMOVED", outcome: "OK", userId });
  }

  /** Envia a todos os telemóveis da conta. Devolve quantos aceitaram. Nunca lança. */
  async sendToUser(userId: number, message: PushMessage): Promise<number> {
    const android = this.sender();
    const web = this.webSender();
    if (!android && !web) return 0;
    try {
      const tokens = await this.db.pushToken.findMany({ where: { userId }, select: { id: true, token: true, platform: true }, take: 10 });
      let sent = 0;
      for (const t of tokens) {
        const send = t.platform === "web" ? web : android;
        if (!send) continue;
        const r = await send(t.token, message);
        if (r === "SENT") sent++;
        else if (r === "INVALID_TOKEN") await this.db.pushToken.deleteMany({ where: { id: t.id } });
      }
      return sent;
    } catch (err) {
      console.error("[SentriX Push] Falha ao enviar:", err instanceof Error ? err.message : String(err));
      return 0;
    }
  }
}

export const pushService = new PushService();

/**
 * Alerta do carro também como notificação, com o mesmo texto do assunto do email
 * ("SentriX: a ignição foi ligada - AA-00-AA" → "A ignição foi ligada - AA-00-AA").
 * Os graves vão no canal urgente; os outros no canal normal. Com o PIN de coação ativo, não envia. Nunca lança.
 */
// ── Regras de entrega dos alertas do carro (email, notificação ou os dois) ───────────────────────
// Para não encher a caixa de email do dono:
//   GRAVE  (roubo, ignição sem a chave, bloqueio de sinal, caixa aberta, silêncio suspeito, risco alto):
//          email + notificação urgente. O email fica como registo e chega mesmo sem a app.
//   INFO   (ignição, porta, movimento, alimentação, comunicação perdida/recuperada, modos, zona, anomalias):
//          só notificação. O email só é enviado se nenhuma notificação chegou a um aparelho do dono
//          (sem aparelhos registados, notificações desligadas no servidor ou PIN de coação ativo).
//   Com uma declaração de roubo ativa, todos os alertas do carro passam a GRAVE.
// Conta e documentos (códigos, palavra-passe, relatórios, certificados, marcações, pagamentos) e os
// guardiões continuam só por email: não passam por aqui.
export type AlertLevel = "GRAVE" | "INFO";

export interface OwnerAlert {
  userId: number;
  email: string;
  subject: string;
  html: string;
  level: AlertLevel;
  vehicleId: number;
  kind: string;
}

export interface OwnerAlertDeps {
  outbox: { enqueue: (userId: number, ticketId: number | null, to: string, subject: string, html: string) => Promise<unknown> };
  push?: Pick<PushService, "sendToUser">;
  db?: PrismaClient;
}

export interface OwnerAlertResult {
  level: AlertLevel;
  emailQueued: boolean;
  pushed: number;
}

async function theftDeclared(db: PrismaClient, vehicleId: number): Promise<boolean> {
  const last = await db.vehicleEvent.findFirst({
    where: { vehicleId, type: "THEFT_BUTTON", source: "USER" },
    orderBy: { id: "desc" },
    select: { id: true },
  });
  if (!last) return false;
  const cleared = await db.vehicleEvent.findFirst({
    where: { vehicleId, type: "THEFT_CLEARED", id: { gt: last.id } },
    select: { id: true },
  });
  return !cleared;
}

export async function deliverOwnerAlert(alert: OwnerAlert, deps: OwnerAlertDeps): Promise<OwnerAlertResult> {
  const db = deps.db ?? defaultPrisma;
  let level = alert.level;
  if (level === "INFO") {
    try {
      if (await theftDeclared(db, alert.vehicleId)) level = "GRAVE";
    } catch {
      level = "GRAVE"; // na dúvida, o dono recebe os dois
    }
  }
  if (level === "GRAVE") {
    await deps.outbox.enqueue(alert.userId, null, alert.email, alert.subject, alert.html);
    const pushed = await pushAlertFromEmail(alert.userId, alert.subject,
      { urgent: true, vehicleId: alert.vehicleId, kind: alert.kind }, deps.push, db);
    return { level, emailQueued: true, pushed };
  }
  const pushed = await pushAlertFromEmail(alert.userId, alert.subject,
    { urgent: false, vehicleId: alert.vehicleId, kind: alert.kind }, deps.push, db);
  if (pushed > 0) return { level, emailQueued: false, pushed };
  await deps.outbox.enqueue(alert.userId, null, alert.email, alert.subject, alert.html);
  return { level, emailQueued: true, pushed };
}

export async function pushAlertFromEmail(
  userId: number,
  emailSubject: string,
  opts: { urgent: boolean; vehicleId: number; kind: string },
  push: Pick<PushService, "sendToUser"> = pushService,
  db: PrismaClient = defaultPrisma,
): Promise<number> {
  try {
    // PIN de coação ativo: quem obrigou o dono pode estar com o telemóvel dele. Nada que denuncie o alarme silencioso.
    const state = await db.vehicleModeState.findUnique({ where: { vehicleId: opts.vehicleId }, select: { duressActive: true } });
    if (state?.duressActive) return 0;
    const text = emailSubject.replace(/^SentriX:\s*/, "").trim();
    const body = text.charAt(0).toUpperCase() + text.slice(1);
    return await push.sendToUser(userId, {
      title: opts.urgent ? "Alerta SentriX" : "SentriX",
      body,
      urgent: opts.urgent,
      data: { type: "VEHICLE_ALERT", kind: opts.kind, vehicleId: String(opts.vehicleId) },
    });
  } catch {
    return 0;
  }
}
