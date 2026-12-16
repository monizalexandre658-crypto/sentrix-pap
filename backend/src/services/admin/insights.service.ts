import { prisma } from "../../lib/prisma";

// Painel da administração: "Atenção" (o que precisa de alguém agora) e "Atividade da plataforma"
// (o que aconteceu: contas, veículos, dispositivos, alertas). Tudo calculado a partir de dados reais.

export type Tone = "alert" | "warn" | "ok" | "info";

export interface AttentionItem {
  id: string;
  tone: Tone;
  kind: string;
  title: string;
  detail: string;
  at: string | null;
  link: { section: "devices" | "users" | "audit" | "incidents"; id?: number } | null;
}

export interface ActivityItem {
  id: string;
  tone: Tone;
  kind: string;
  title: string;
  subject: string;
  at: string;
}

// Os dispositivos reportam a cada poucos minutos: 1 h sem nada já merece atenção.
const SILENT_AFTER_MS = 3600_000;
const MAX_ATTENTION = 30;

const TRUST_TEXT: Record<string, string> = { SUSPEITO: "Suspeito", CRITICO: "Crítico", ROUBO_PROVAVEL: "Roubo provável" };

// Ações da auditoria que contam como atividade da plataforma, com título e tom.
const AUDIT_ACTIVITY: Record<string, { ok?: [string, Tone]; other?: [string, Tone] }> = {
  ADMIN_USER_SUSPENDED: { ok: ["Conta suspensa", "alert"] },
  ADMIN_USER_REACTIVATED: { ok: ["Conta reativada", "ok"] },
  ADMIN_USER_EMAIL_VERIFIED: { ok: ["Email verificado manualmente", "ok"] },
  ADMIN_USER_ROLE_CHANGED: { ok: ["Perfil alterado", "info"] },
  STAFF_ACCOUNT_CREATED: { ok: ["Conta da equipa criada", "info"] },
  DEVICE_CLAIM: { ok: ["Dispositivo associado", "ok"], other: ["Associação recusada", "warn"] },
  ADMIN_DEVICE_CREATED: { ok: ["Dispositivo criado", "info"] },
  ADMIN_DEVICE_SHIPPED: { ok: ["Dispositivo enviado", "info"] },
  ADMIN_DEVICE_DELETED: { ok: ["Dispositivo eliminado", "warn"] },
  INCIDENT_OPENED: { ok: ["Ocorrência aberta", "alert"] },
  INCIDENT_ESCALATED: { ok: ["Ocorrência agravada", "alert"] },
  ADMIN_INCIDENT_RESOLVED: { ok: ["Ocorrência resolvida", "ok"] },
  VEHICLE_DELETED: { ok: ["Veículo removido", "warn"] },
  THEFT_DECLARED: { ok: ["Roubo declarado", "alert"] },
  THEFT_CLEARED: { ok: ["Roubo terminado", "ok"] },
  DURESS_TRIGGERED: { ok: ["PIN de coação usado", "alert"] },
  DEVICE_SILENCE_ALERT: { ok: ["Alerta: dispositivo em silêncio", "warn"], other: ["Alerta: dispositivo em silêncio", "warn"] },
  DEVICE_JAMMING_ALERT: { ok: ["Alerta: possível bloqueio de sinal", "alert"], other: ["Alerta: possível bloqueio de sinal", "alert"] },
  DEVICE_SENSOR_ALERT: { ok: ["Alerta de sensor", "warn"], other: ["Alerta de sensor", "warn"] },
  ADMIN_LOGIN: { other: ["Entrada recusada na administração", "warn"] },
};

export const insightsService = {
  async attention(now = new Date()): Promise<AttentionItem[]> {
    const silentBefore = new Date(now.getTime() - SILENT_AFTER_MS);
    const [risky, silent, clones, suspended, pendingDocs, failedEmails] = await Promise.all([
      prisma.vehicle.findMany({
        where: { trustState: { not: "NORMAL" } },
        orderBy: { updatedAt: "desc" },
        take: MAX_ATTENTION,
        select: {
          id: true, plate: true, brand: true, model: true, trustState: true, updatedAt: true,
          device: { select: { id: true } }, user: { select: { name: true } },
          incidents: { where: { status: { in: ["OPEN", "IN_PROGRESS"] } }, select: { id: true }, take: 1 },
        },
      }),
      prisma.device.findMany({
        where: { vehicleId: { not: null }, OR: [{ lastContactAt: null }, { lastContactAt: { lt: silentBefore } }] },
        orderBy: { lastContactAt: { sort: "asc", nulls: "first" } },
        take: MAX_ATTENTION,
        select: { id: true, serial: true, lastContactAt: true, vehicle: { select: { plate: true } } },
      }),
      prisma.deviceSession.findMany({ where: { cloneSuspected: true }, select: { deviceId: true, updatedAt: true, device: { select: { serial: true } } } }),
      prisma.user.count({ where: { suspendedAt: { not: null } } }),
      prisma.vehicle.count({ where: { verificationStatus: "PENDING" } }),
      prisma.outboxEmail.count({ where: { status: { in: ["DELIVERY_FAILED", "BOUNCED", "COMPLAINT"] } } }),
    ]);

    const items: AttentionItem[] = [];
    for (const v of risky) {
      items.push({
        id: `trust-${v.id}`,
        tone: v.trustState === "SUSPEITO" ? "warn" : "alert",
        kind: "VEHICLE_AT_RISK",
        title: `${v.plate} · ${TRUST_TEXT[v.trustState] ?? v.trustState}`,
        detail: `${v.brand} ${v.model} · ${v.user.name}`,
        at: v.updatedAt.toISOString(),
        link: v.incidents[0] ? { section: "incidents", id: v.incidents[0].id } : v.device ? { section: "devices", id: v.device.id } : null,
      });
    }
    for (const c of clones) {
      items.push({
        id: `clone-${c.deviceId}`, tone: "alert", kind: "CLONE_SUSPECTED",
        title: `${c.device.serial} · possível clonagem`,
        detail: "Sessão do dispositivo usada em paralelo. Verificar o equipamento.",
        at: c.updatedAt.toISOString(), link: { section: "devices", id: c.deviceId },
      });
    }
    for (const d of silent) {
      items.push({
        id: `silent-${d.id}`, tone: "warn", kind: "DEVICE_SILENT",
        title: `${d.serial} · ${d.lastContactAt ? "sem comunicação" : "nunca comunicou"}`,
        detail: `${d.vehicle?.plate ?? ""}${d.lastContactAt ? ` · último contacto ${d.lastContactAt.toISOString().slice(0, 16).replace("T", " ")}` : " · associado mas sem nenhum contacto"}`,
        at: d.lastContactAt?.toISOString() ?? null, link: { section: "devices", id: d.id },
      });
    }
    if (failedEmails > 0) {
      items.push({ id: "emails", tone: "warn", kind: "EMAIL_FAILED", title: `${failedEmails} email(s) não entregues`, detail: "Verificar o remetente e o fornecedor (Brevo).", at: null, link: null });
    }
    if (pendingDocs > 0) {
      items.push({ id: "docs", tone: "info", kind: "VEHICLE_PENDING", title: `${pendingDocs} veículo(s) por verificar`, detail: "Documento do veículo ainda não confirmado.", at: null, link: null });
    }
    if (suspended > 0) {
      items.push({ id: "suspended", tone: "info", kind: "ACCOUNTS_SUSPENDED", title: `${suspended} conta(s) suspensa(s)`, detail: "Sem acesso à app até serem reativadas.", at: null, link: { section: "users" } });
    }
    const order: Record<Tone, number> = { alert: 0, warn: 1, info: 2, ok: 3 };
    return items.sort((a, b) => order[a.tone] - order[b.tone]).slice(0, MAX_ATTENTION);
  },

  async activity(rawLimit: unknown): Promise<ActivityItem[]> {
    const n = Number(rawLimit);
    const limit = Number.isInteger(n) && n >= 1 && n <= 50 ? n : 20;
    const [audits, users, vehicles, verified] = await Promise.all([
      prisma.auditLog.findMany({
        where: { OR: [{ action: { in: Object.keys(AUDIT_ACTIVITY) } }, { action: { endsWith: "_ALERT" } }] },
        orderBy: { id: "desc" },
        take: limit * 2,
        select: { id: true, action: true, outcome: true, userId: true, vehicleId: true, deviceId: true, metadata: true, createdAt: true },
      }),
      prisma.user.findMany({ orderBy: { createdAt: "desc" }, take: limit, select: { id: true, name: true, email: true, role: true, createdAt: true } }),
      prisma.vehicle.findMany({ orderBy: { createdAt: "desc" }, take: limit, select: { id: true, plate: true, brand: true, model: true, createdAt: true, user: { select: { name: true } } } }),
      prisma.vehicle.findMany({ where: { verificationStatus: "VERIFIED", verificationDate: { not: null } }, orderBy: { verificationDate: "desc" }, take: limit, select: { id: true, plate: true, verificationDate: true } }),
    ]);

    // Nomes de quem é referido na auditoria (o alvo, quando a ação é sobre outra conta).
    const userIds = new Set<number>();
    const vehicleIds = new Set<number>();
    const deviceIds = new Set<number>();
    for (const a of audits) {
      const target = (a.metadata as { targetUserId?: unknown } | null)?.targetUserId;
      if (typeof target === "number") userIds.add(target);
      else if (a.userId) userIds.add(a.userId);
      if (a.vehicleId) vehicleIds.add(a.vehicleId);
      if (a.deviceId) deviceIds.add(a.deviceId);
    }
    const [people, cars, devices] = await Promise.all([
      userIds.size ? prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, email: true } }) : [],
      vehicleIds.size ? prisma.vehicle.findMany({ where: { id: { in: [...vehicleIds] } }, select: { id: true, plate: true } }) : [],
      deviceIds.size ? prisma.device.findMany({ where: { id: { in: [...deviceIds] } }, select: { id: true, serial: true } }) : [],
    ]);
    const emailOf = new Map(people.map((p) => [p.id, p.email]));
    const plateOf = new Map(cars.map((c) => [c.id, c.plate]));
    const serialOf = new Map(devices.map((d) => [d.id, d.serial]));

    const items: ActivityItem[] = [];
    for (const a of audits) {
      const rule = AUDIT_ACTIVITY[a.action];
      const pick = rule ? (a.outcome === "OK" ? rule.ok : rule.other) : (["Alerta enviado", "warn"] as [string, Tone]);
      if (!pick) continue;
      const target = (a.metadata as { targetUserId?: unknown } | null)?.targetUserId;
      const subject = [
        a.vehicleId ? plateOf.get(a.vehicleId) : null,
        a.deviceId ? serialOf.get(a.deviceId) ?? (a.metadata as { serial?: string } | null)?.serial ?? null : null,
        typeof target === "number" ? emailOf.get(target) : a.userId ? emailOf.get(a.userId) : null,
      ].filter(Boolean).join(" · ");
      items.push({ id: `a-${a.id}`, tone: pick[1], kind: a.action, title: pick[0], subject: subject || "—", at: a.createdAt.toISOString() });
    }
    for (const u of users) {
      items.push({ id: `u-${u.id}`, tone: "info", kind: u.role === "USER" ? "ACCOUNT_CREATED" : "STAFF_CREATED", title: u.role === "USER" ? "Nova conta" : "Nova conta da equipa", subject: `${u.name} · ${u.email}`, at: u.createdAt.toISOString() });
    }
    for (const v of vehicles) {
      items.push({ id: `v-${v.id}`, tone: "info", kind: "VEHICLE_ADDED", title: "Veículo adicionado", subject: `${v.plate} · ${v.brand} ${v.model} · ${v.user.name}`, at: v.createdAt.toISOString() });
    }
    for (const v of verified) {
      items.push({ id: `vv-${v.id}`, tone: "ok", kind: "VEHICLE_VERIFIED", title: "Veículo verificado", subject: v.plate, at: v.verificationDate!.toISOString() });
    }
    // Contas da equipa criadas pelo comando já aparecem como "Nova conta da equipa": evita repetir.
    return items
      .filter((i) => i.kind !== "STAFF_ACCOUNT_CREATED")
      .sort((x, y) => y.at.localeCompare(x.at))
      .slice(0, limit);
  },
};
