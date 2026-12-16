// Fase B da autonomia: deteta anomalias físicas do dispositivo, avisa o dono uma vez e regista tudo.
//
// Sem tabelas novas para as anomalias:
//  - o estado de cada anomalia (aberta/resolvida) é o último registo DEVICE_ANOMALY_OPENED/RESOLVED na auditoria,
//    que também é o histórico para a administração;
//  - "desde quando a condição dura" fica no Redis (perder o Redis só atrasa o próximo aviso, nunca o repete);
//  - a visita do técnico é uma marcação própria (ServiceVisit, ver service-visits.service.ts).
// Veículos fora do estado Normal (suspeita ou roubo) ficam de fora: aí quem fala é o fluxo do roubo.
import { prisma } from "../../lib/prisma";
import { getRedis } from "../../lib/redis";
import { redisNamespace } from "../../lib/redis-namespace";
import { writeAudit } from "../audit.service";
import { serviceVisits } from "./service-visits.service";
import { OutboxService } from "../outbox.service";
import { deliverOwnerAlert, type PushService } from "../push/push.service";
import { publicAppOrigin } from "../report/theft-share.service";
import { getHealthReports } from "../telemetry/device-health.store";
import { evaluateDiagnostics } from "../admin/diagnostics";
import { AdminError } from "../admin/admin.service";
import { ANOMALY_RULES, detectAnomalies, isAnomalyCode, type AnomalyCode } from "./device-anomaly";

const HOUR = 3_600_000;
// Uma anomalia que fecha e volta a abrir no mesmo dia não manda outro email (só volta a aparecer na app).
const REMAIL_AFTER_MS = 24 * HOUR;
const SEEN_TTL_SEC = 3 * 24 * 3600;
const MAX_DEVICES = 2000;


const seenKey = (vehicleId: number, code: AnomalyCode) => `${redisNamespace()}:anomaly_seen:${vehicleId}:${code}`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function buildAnomalyEmail(b: { name: string; plate: string; code: AnomalyCode }) {
  const rule = ANOMALY_RULES[b.code];
  return {
    subject: `SentriX: anomalia no dispositivo do ${b.plate}`,
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;color:#111827">
  <h2 style="margin:0 0 8px">Anomalia no dispositivo</h2>
  <p>Olá ${esc(b.name.split(" ")[0] || b.name)}. O SentriX detetou um problema no dispositivo do veículo <strong>${esc(b.plate)}</strong> que não consegue resolver sozinho.</p>
  <p><strong>${esc(rule.title)}.</strong> ${esc(rule.text)}</p>
  <p>Na app pode pedir a visita de um técnico. O resto do serviço continua a funcionar com o que o dispositivo ainda consegue enviar.</p>
  <p><a href="${esc(publicAppOrigin())}">Abrir a app SentriX</a></p>
</div>`,
  };
}

interface OpenAnomaly { code: AnomalyCode; openedAt: Date; auditId: number }

type OpenByVehicle = Map<number, Map<AnomalyCode, OpenAnomaly>>;

/**
 * Anomalias abertas de cada veículo (o último registo de cada código é OPENED) e a hora do último OPENED de cada
 * "veículo:código", mesmo já fechado (para não repetir o email no mesmo dia).
 */
async function anomalyState(vehicleIds: number[]): Promise<{ open: OpenByVehicle; lastOpened: Map<string, Date> }> {
  const out: OpenByVehicle = new Map();
  const lastOpened = new Map<string, Date>();
  if (vehicleIds.length === 0) return { open: out, lastOpened };
  const logs = await prisma.auditLog.findMany({
    where: { vehicleId: { in: vehicleIds }, action: { in: ["DEVICE_ANOMALY_OPENED", "DEVICE_ANOMALY_RESOLVED"] } },
    orderBy: { id: "asc" },
    select: { id: true, action: true, vehicleId: true, metadata: true, createdAt: true },
  });
  for (const log of logs) {
    const code = (log.metadata as { code?: unknown } | null)?.code;
    if (!log.vehicleId || !isAnomalyCode(code)) continue;
    const byCode = out.get(log.vehicleId) ?? new Map<AnomalyCode, OpenAnomaly>();
    if (log.action === "DEVICE_ANOMALY_OPENED") {
      lastOpened.set(`${log.vehicleId}:${code}`, log.createdAt);
      byCode.set(code, { code, openedAt: log.createdAt, auditId: log.id });
    } else {
      byCode.delete(code);
    }
    out.set(log.vehicleId, byCode);
  }
  return { open: out, lastOpened };
}

async function openAnomalies(vehicleIds: number[]): Promise<OpenByVehicle> {
  return (await anomalyState(vehicleIds)).open;
}

export const deviceAnomalies = {
  /**
   * Tarefa periódica (no temporizador do watchdog). Devolve quantas anomalias abriu e fechou.
   * Nunca lança: uma falha num veículo não impede os outros.
   */
  async scan(
    now = new Date(),
    outbox: Pick<OutboxService, "enqueue"> = new OutboxService(),
    // Só para os testes: limita a estes veículos (o servidor vê todos).
    only?: { vehicleIds: number[] },
    push?: Pick<PushService, "sendToUser">,
  ) {
    const devices = await prisma.device.findMany({
      where: only ? { vehicleId: { in: only.vehicleIds } } : { vehicleId: { not: null } },
      orderBy: { id: "asc" },
      take: MAX_DEVICES,
      select: {
        id: true, tokenHash: true, lastContactAt: true, lastGnssAt: true,
        session: { select: { cloneSuspected: true, lastAdvanceUncertain: true } },
        vehicle: { select: { id: true, plate: true, trustState: true, user: { select: { id: true, name: true, email: true } } } },
      },
    });
    const withVehicle = devices.filter((d) => d.vehicle !== null);
    const [reports, { open, lastOpened }] = await Promise.all([
      getHealthReports(withVehicle.map((d) => d.id)).catch(() => new Map()),
      anomalyState(withVehicle.map((d) => d.vehicle!.id)),
    ]);
    const redis = getRedis();
    let opened = 0;
    let resolved = 0;

    for (const d of withVehicle) {
      const v = d.vehicle!;
      // Nunca comunicou (ainda na caixa ou por instalar): não há nada a avisar.
      if (!d.lastContactAt) continue;
      if (v.trustState !== "NORMAL") continue;
      try {
        const health = reports.get(d.id) ?? null;
        const { checks } = evaluateDiagnostics({
          now, lastContactAt: d.lastContactAt, lastGnssAt: d.lastGnssAt, provisioned: d.tokenHash !== null,
          health, session: d.session, sensorEvents: { motion: null, tamper: null, obd: null },
        });
        const present = new Set(detectAnomalies(checks, health?.health ?? null));
        const current = open.get(v.id) ?? new Map<AnomalyCode, OpenAnomaly>();

        for (const code of Object.keys(ANOMALY_RULES) as AnomalyCode[]) {
          const key = seenKey(v.id, code);
          if (!present.has(code)) {
            await redis.del(key);
            if (current.has(code)) {
              await writeAudit({ action: "DEVICE_ANOMALY_RESOLVED", outcome: "OK", vehicleId: v.id, deviceId: d.id, userId: v.user.id, metadata: { code } });
              resolved += 1;
            }
            continue;
          }
          if (current.has(code)) continue;
          // Desde quando a condição dura (o primeiro scan que a viu).
          await redis.set(key, String(now.getTime()), "EX", SEEN_TTL_SEC, "NX");
          const since = Number(await redis.get(key));
          await redis.expire(key, SEEN_TTL_SEC);
          if (!Number.isFinite(since) || now.getTime() - since < ANOMALY_RULES[code].persistMs) continue;

          const last = lastOpened.get(`${v.id}:${code}`);
          const email = !last || now.getTime() - last.getTime() >= REMAIL_AFTER_MS;
          const mail = email ? buildAnomalyEmail({ name: v.user.name, plate: v.plate, code }) : null;
          // Aviso informativo: só notificação; o email só se nenhuma chegou (regras em push.service.ts).
          // A decisão é tomada antes; o email, se for preciso, entra na mesma transação que o registo.
          let sendEmail = false;
          let pushed = 0;
          if (mail) {
            const r = await deliverOwnerAlert({
              userId: v.user.id, email: v.user.email, subject: mail.subject, html: mail.html,
              vehicleId: v.id, kind: `ANOMALY_${code}`, level: "INFO",
            }, { outbox: { enqueue: async () => { sendEmail = true; } }, push, db: prisma });
            pushed = r.pushed;
          }
          await prisma.$transaction(async (tx) => {
            await writeAudit({
              action: "DEVICE_ANOMALY_OPENED", outcome: "OK", vehicleId: v.id, deviceId: d.id, userId: v.user.id,
              metadata: { code, since: new Date(since).toISOString(), emailed: sendEmail, pushed },
            }, tx);
            if (mail && sendEmail) {
              await outbox.enqueue(v.user.id, null, v.user.email, mail.subject, mail.html);
            }
          });
          opened += 1;
        }
      } catch (error) {
        console.error(`[SentriX Anomalias] veículo ${v.id}:`, error instanceof Error ? error.message : "desconhecido");
      }
    }
    return { opened, resolved };
  },

  /** O que o dono vê na app: anomalias abertas e a visita do técnico em curso (se houver). */
  async forOwner(userId: number, vehicleId: number) {
    const vehicle = await prisma.vehicle.findFirst({ where: { id: vehicleId, userId }, select: { id: true } });
    if (!vehicle) throw new AdminError(404, "VEHICLE_NOT_FOUND", "Veículo não encontrado.");
    const open = (await openAnomalies([vehicleId])).get(vehicleId) ?? new Map<AnomalyCode, OpenAnomaly>();
    const anomalies = [...open.values()]
      .sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime())
      .map((a) => ({ code: a.code, title: ANOMALY_RULES[a.code].title, text: ANOMALY_RULES[a.code].text, openedAt: a.openedAt.toISOString() }));
    return { anomalies, visit: await serviceVisits.activeFor(vehicleId) };
  },

  /** Códigos das anomalias abertas de um veículo (para o pedido de visita). */
  async openCodes(vehicleId: number): Promise<AnomalyCode[]> {
    return [...((await openAnomalies([vehicleId])).get(vehicleId)?.keys() ?? [])];
  },
};
