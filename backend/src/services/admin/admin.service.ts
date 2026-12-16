import { isInstallerEmail } from "../../lib/installer-email";
import { randomBytes } from "crypto";
import { prisma } from "../../lib/prisma";
import { getRedis } from "../../lib/redis";
import { Prisma } from "../../generated/prisma/client";
import { renderDeviceLabel } from "../../lib/device-label-pdf";
import { diagnosticsService } from "./diagnostics.service";
import {
  SERIAL_REGEX,
  buildClaimPayload,
  claimCodeMatches,
  generateClaimCode,
  hashClaimCode,
  normalizeClaimCode,
} from "../../lib/claim-code";
import { writeAudit } from "../audit.service";

// Um dispositivo conta como "ligado" se falou com o servidor nos últimos 10 minutos.
export const ONLINE_WINDOW_MS = 10 * 60 * 1000;
export const PAGE_SIZE = 25;
const MAX_CODE_DAYS = 365;
const DEFAULT_CODE_DAYS = 30;

export class AdminError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "AdminError";
  }
}

export type ClaimState = "NONE" | "ACTIVE" | "EXPIRED" | "USED";
// Antes do dono: em stock ou enviado. Com veículo: associado.
export type DeviceStage = "STOCK" | "SHIPPED" | "ASSOCIATED";

function deviceStage(d: { vehicleId?: number | null; vehicle?: unknown; shippedAt: Date | null }): DeviceStage {
  if (d.vehicleId != null || d.vehicle) return "ASSOCIATED";
  return d.shippedAt ? "SHIPPED" : "STOCK";
}

function claimState(
  d: { claimCodeHash: string | null; claimCodeUsedAt: Date | null; claimCodeExpiresAt: Date | null; vehicle: unknown },
  now: Date,
): ClaimState {
  // Com veículo já está associado, mesmo que tenha sido ligado sem código (dispositivos antigos ou de teste).
  if (d.claimCodeUsedAt || d.vehicle) return "USED";
  if (!d.claimCodeHash) return "NONE";
  if (d.claimCodeExpiresAt && d.claimCodeExpiresAt <= now) return "EXPIRED";
  return "ACTIVE";
}

// Ordenação da lista de dispositivos: só colunas conhecidas (nada vem do cliente sem validação).
function deviceOrder(sort: unknown, dir: unknown): Prisma.DeviceOrderByWithRelationInput[] {
  const d: Prisma.SortOrder = dir === "asc" ? "asc" : "desc";
  switch (sort) {
    case "serial": return [{ serial: d }];
    case "lastContactAt": return [{ lastContactAt: { sort: d, nulls: "last" } }, { id: "desc" }];
    case "plate": return [{ vehicle: { plate: d } }, { id: "desc" }];
    default: return [{ createdAt: d }, { id: d }];
  }
}

function pageOf(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
}

function searchOf(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().slice(0, 80) : "";
}

function expiryDays(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_CODE_DAYS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_CODE_DAYS) {
    throw new AdminError(400, "INVALID_EXPIRY", `A validade tem de ser entre 1 e ${MAX_CODE_DAYS} dias.`);
  }
  return n;
}

function newSerial(): string {
  return `SX-${randomBytes(5).toString("hex").toUpperCase()}`;
}

export interface IssuedCode {
  deviceId: number;
  serial: string;
  code: string;
  qrPayload: string;
  expiresAt: string;
}

export class AdminService {
  // ── Visão geral ─────────────────────────────────────────────────────────────
  async overview(now = new Date()) {
    const onlineSince = new Date(now.getTime() - ONLINE_WINDOW_MS);
    const daySince = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [
      users, verifiedUsers, suspendedUsers, admins, installers, newUsers24h,
      vehicles, verifiedVehicles, trust,
      devices, claimedDevices, onlineDevices, neverSeen, inStock, shipped,
      outbox, alerts24h, events24h,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { emailVerified: true } }),
      prisma.user.count({ where: { suspendedAt: { not: null } } }),
      prisma.user.count({ where: { role: "ADMIN" } }),
      prisma.user.count({ where: { role: "INSTALLER" } }),
      prisma.user.count({ where: { createdAt: { gte: daySince } } }),
      prisma.vehicle.count(),
      prisma.vehicle.count({ where: { verificationStatus: "VERIFIED" } }),
      prisma.vehicle.groupBy({ by: ["trustState"], _count: { _all: true } }),
      prisma.device.count(),
      prisma.device.count({ where: { vehicleId: { not: null } } }),
      prisma.device.count({ where: { lastContactAt: { gte: onlineSince } } }),
      prisma.device.count({ where: { lastContactAt: null } }),
      prisma.device.count({ where: { vehicleId: null, shippedAt: null } }),
      prisma.device.count({ where: { vehicleId: null, shippedAt: { not: null } } }),
      prisma.outboxEmail.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.auditLog.count({ where: { createdAt: { gte: daySince }, action: { endsWith: "_ALERT" } } }),
      prisma.vehicleEvent.count({ where: { createdAt: { gte: daySince } } }),
    ]);

    return {
      generatedAt: now.toISOString(),
      users: { total: users, verified: verifiedUsers, suspended: suspendedUsers, admins, installers, new24h: newUsers24h },
      vehicles: {
        total: vehicles,
        verified: verifiedVehicles,
        byTrust: Object.fromEntries(trust.map((t) => [t.trustState, t._count._all])),
      },
      devices: {
        total: devices,
        claimed: claimedDevices,
        unclaimed: devices - claimedDevices,
        online: onlineDevices,
        neverSeen,
        inStock,
        shipped,
        onlineWindowMinutes: ONLINE_WINDOW_MS / 60_000,
      },
      emails: Object.fromEntries(outbox.map((o) => [o.status, o._count._all])),
      activity: { alerts24h, events24h },
      system: await this.systemStatus(),
    };
  }

  private async systemStatus() {
    const [db, redis] = await Promise.all([
      prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false),
      getRedis().ping().then((r) => r === "PONG").catch(() => false),
    ]);
    return { database: db, redis, uptimeSeconds: Math.round(process.uptime()), node: process.version };
  }

  // ── Dispositivos ────────────────────────────────────────────────────────────
  async listDevices(query: { q?: unknown; page?: unknown; status?: unknown; sort?: unknown; dir?: unknown }, now = new Date()) {
    const page = pageOf(query.page);
    const q = searchOf(query.q);
    const onlineSince = new Date(now.getTime() - ONLINE_WINDOW_MS);

    const filters: Prisma.DeviceWhereInput[] = [];
    if (q) {
      filters.push({
        OR: [
          { serial: { contains: q, mode: "insensitive" } },
          { vehicle: { plate: { contains: q, mode: "insensitive" } } },
          { vehicle: { user: { email: { contains: q, mode: "insensitive" } } } },
        ],
      });
    }
    switch (query.status) {
      case "online": filters.push({ lastContactAt: { gte: onlineSince } }); break;
      case "offline": filters.push({ OR: [{ lastContactAt: null }, { lastContactAt: { lt: onlineSince } }] }); break;
      case "unclaimed": filters.push({ vehicleId: null }); break;
      case "claimed": filters.push({ vehicleId: { not: null } }); break;
      case "stock": filters.push({ vehicleId: null, shippedAt: null }); break;
      case "shipped": filters.push({ vehicleId: null, shippedAt: { not: null } }); break;
    }
    const where: Prisma.DeviceWhereInput = filters.length ? { AND: filters } : {};

    const [total, rows] = await Promise.all([
      prisma.device.count({ where }),
      prisma.device.findMany({
        where,
        orderBy: deviceOrder(query.sort, query.dir),
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true, serial: true, createdAt: true, lastContactAt: true, lastGnssAt: true, lastSyncAt: true,
          tokenHash: true, claimCodeHash: true, claimCodeIssuedAt: true, claimCodeExpiresAt: true, claimCodeUsedAt: true,
          shippedAt: true, shippedReference: true,
          vehicle: { select: { id: true, plate: true, brand: true, model: true, trustState: true, user: { select: { id: true, name: true, email: true } } } },
        },
      }),
    ]);

    return {
      page, pageSize: PAGE_SIZE, total,
      items: rows.map((d) => ({
        id: d.id,
        serial: d.serial,
        createdAt: d.createdAt,
        lastContactAt: d.lastContactAt,
        lastGnssAt: d.lastGnssAt,
        lastSyncAt: d.lastSyncAt,
        online: Boolean(d.lastContactAt && d.lastContactAt >= onlineSince),
        provisioned: d.tokenHash !== null,
        claim: { state: claimState(d, now), issuedAt: d.claimCodeIssuedAt, expiresAt: d.claimCodeExpiresAt, usedAt: d.claimCodeUsedAt },
        stage: deviceStage(d),
        shipping: { shippedAt: d.shippedAt, reference: d.shippedReference },
        vehicle: d.vehicle
          ? { id: d.vehicle.id, plate: d.vehicle.plate, brand: d.vehicle.brand, model: d.vehicle.model, trustState: d.vehicle.trustState, owner: d.vehicle.user }
          : null,
      })),
    };
  }

  // Cria um dispositivo novo com o primeiro código de associação. O código só sai nesta resposta.
  async createDevice(adminId: number, input: { serial?: unknown; expiresDays?: unknown }): Promise<IssuedCode> {
    const days = expiryDays(input.expiresDays);
    let serial: string;
    if (input.serial === undefined || input.serial === null || input.serial === "") {
      serial = newSerial();
    } else if (typeof input.serial === "string" && SERIAL_REGEX.test(input.serial.trim().toUpperCase())) {
      serial = input.serial.trim().toUpperCase();
    } else {
      throw new AdminError(400, "INVALID_SERIAL", "O número de série só pode ter letras, números e hífenes (4 a 32 caracteres).");
    }

    const code = generateClaimCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + days * 86_400_000);

    try {
      const device = await prisma.$transaction(async (tx) => {
        const created = await tx.device.create({
          data: {
            serial,
            claimCodeHash: hashClaimCode(normalizeClaimCode(code)!),
            claimCodeIssuedAt: now,
            claimCodeExpiresAt: expiresAt,
          },
        });
        await writeAudit({ action: "ADMIN_DEVICE_CREATED", outcome: "OK", userId: adminId, deviceId: created.id, metadata: { serial, days } }, tx);
        return created;
      });
      return { deviceId: device.id, serial, code, qrPayload: buildClaimPayload(serial, code), expiresAt: expiresAt.toISOString() };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new AdminError(409, "SERIAL_EXISTS", "Já existe um dispositivo com esse número de série.");
      }
      throw error;
    }
  }

  // Gera um código novo para um dispositivo ainda sem veículo. Invalida qualquer código anterior.
  async issueClaimCode(adminId: number, deviceId: number, input: { expiresDays?: unknown }): Promise<IssuedCode> {
    const days = expiryDays(input.expiresDays);
    const code = generateClaimCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + days * 86_400_000);

    const device = await prisma.$transaction(async (tx) => {
      const found = await tx.device.findUnique({ where: { id: deviceId }, select: { id: true, serial: true, vehicleId: true } });
      if (!found) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");
      if (found.vehicleId !== null) {
        throw new AdminError(409, "DEVICE_CLAIMED", "Este dispositivo já está associado a um veículo.");
      }
      // A condição vehicleId = null repete-se na escrita: uma associação concorrente não fica com um código novo.
      const updated = await tx.device.updateMany({
        where: { id: deviceId, vehicleId: null },
        data: {
          claimCodeHash: hashClaimCode(normalizeClaimCode(code)!),
          claimCodeIssuedAt: now,
          claimCodeExpiresAt: expiresAt,
          claimCodeUsedAt: null,
        },
      });
      if (updated.count !== 1) throw new AdminError(409, "DEVICE_CLAIMED", "Este dispositivo já está associado a um veículo.");
      await writeAudit({ action: "ADMIN_CLAIM_CODE_ISSUED", outcome: "OK", userId: adminId, deviceId, metadata: { days } }, tx);
      return found;
    });

    return { deviceId, serial: device.serial, code, qrPayload: buildClaimPayload(device.serial, code), expiresAt: expiresAt.toISOString() };
  }

  async revokeClaimCode(adminId: number, deviceId: number): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const found = await tx.device.findUnique({ where: { id: deviceId }, select: { vehicleId: true, claimCodeHash: true } });
      if (!found) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");
      if (found.vehicleId !== null) throw new AdminError(409, "DEVICE_CLAIMED", "Este dispositivo já está associado a um veículo.");
      if (!found.claimCodeHash) throw new AdminError(409, "NO_ACTIVE_CODE", "Este dispositivo não tem código de associação.");
      await tx.device.update({
        where: { id: deviceId },
        data: { claimCodeHash: null, claimCodeIssuedAt: null, claimCodeExpiresAt: null, claimCodeUsedAt: null },
      });
      await writeAudit({ action: "ADMIN_CLAIM_CODE_REVOKED", outcome: "OK", userId: adminId, deviceId }, tx);
    });
  }

  // Etiqueta em PDF. O servidor não tem o código: só o gera se o código recebido corresponder ao ativo.
  async deviceLabel(adminId: number, deviceId: number, rawCode: unknown, now = new Date()): Promise<{ serial: string; pdf: Buffer }> {
    const code = typeof rawCode === "string" ? normalizeClaimCode(rawCode) : null;
    const device = await prisma.device.findUnique({
      where: { id: deviceId },
      select: { id: true, serial: true, vehicleId: true, claimCodeHash: true, claimCodeExpiresAt: true, claimCodeUsedAt: true },
    });
    if (!device) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");
    if (device.vehicleId !== null || device.claimCodeUsedAt) throw new AdminError(409, "DEVICE_CLAIMED", "Este dispositivo já está associado a um veículo.");
    const active = device.claimCodeHash && device.claimCodeExpiresAt && device.claimCodeExpiresAt > now;
    if (!code || !active || !claimCodeMatches(code, device.claimCodeHash!)) {
      await writeAudit({ action: "ADMIN_LABEL_PRINTED", outcome: "CODE_MISMATCH", userId: adminId, deviceId });
      throw new AdminError(409, "CODE_MISMATCH", "O código não corresponde ao código ativo deste dispositivo. Gere um código novo para imprimir a etiqueta.");
    }
    const display = code.match(/.{4}/g)!.join("-");
    const pdf = await renderDeviceLabel({
      serial: device.serial, code: display, qrPayload: buildClaimPayload(device.serial, display), expiresAt: device.claimCodeExpiresAt!,
    });
    await writeAudit({ action: "ADMIN_LABEL_PRINTED", outcome: "OK", userId: adminId, deviceId });
    return { serial: device.serial, pdf };
  }

  // Enviado ao cliente: só dispositivos sem veículo. A referência é da encomenda (nada de dados pessoais).
  async shipDevice(adminId: number, deviceId: number, rawReference: unknown): Promise<void> {
    const reference = typeof rawReference === "string" ? rawReference.trim().slice(0, 60) : "";
    if (reference && !/^[\p{L}\p{N} .\/#_-]+$/u.test(reference)) {
      throw new AdminError(400, "INVALID_REFERENCE", "A referência só pode ter letras, números, espaços e . / # _ -");
    }
    await prisma.$transaction(async (tx) => {
      const found = await tx.device.findUnique({ where: { id: deviceId }, select: { vehicleId: true, shippedAt: true } });
      if (!found) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");
      if (found.vehicleId !== null) throw new AdminError(409, "DEVICE_CLAIMED", "Este dispositivo já está associado a um veículo.");
      if (found.shippedAt) throw new AdminError(409, "ALREADY_SHIPPED", "Este dispositivo já está marcado como enviado.");
      const updated = await tx.device.updateMany({
        where: { id: deviceId, vehicleId: null, shippedAt: null },
        data: { shippedAt: new Date(), shippedReference: reference || null },
      });
      if (updated.count !== 1) throw new AdminError(409, "DEVICE_CLAIMED", "O dispositivo mudou entretanto. Atualize a lista.");
      await writeAudit({ action: "ADMIN_DEVICE_SHIPPED", outcome: "OK", userId: adminId, deviceId, metadata: reference ? { reference } : undefined }, tx);
    });
  }

  // Eliminar um dispositivo (ex.: criado por engano, avariado, abatido). Só sem veículo e sem histórico
  // criptográfico: chaves, sessão, epochs, envelopes e marcas de arranque são prova e nunca se apagam
  // (onDelete: Restrict no esquema). A auditoria não tem chave estrangeira e guarda a série.
  async deleteDevice(adminId: number, deviceId: number): Promise<{ serial: string }> {
    return prisma.$transaction(async (tx) => {
      // Consultas simples e uma de cada vez: dentro de uma transação, leituras com relações fazem o Prisma
      // enviar consultas em paralelo pela mesma ligação.
      const d = await tx.device.findUnique({ where: { id: deviceId }, select: { id: true, serial: true, vehicleId: true, tokenHash: true } });
      if (!d) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");
      if (d.vehicleId !== null) {
        const v = await tx.vehicle.findUnique({ where: { id: d.vehicleId }, select: { plate: true } });
        throw new AdminError(409, "DEVICE_CLAIMED", `Está associado ao veículo ${v?.plate ?? ""}. O dono tem de o remover primeiro.`);
      }
      const keys = await tx.deviceKey.count({ where: { deviceId } });
      const epochs = await tx.deviceSessionEpoch.count({ where: { deviceId } });
      const envelopes = await tx.deviceEnvelope.count({ where: { deviceId } });
      const session = await tx.deviceSession.count({ where: { deviceId } });
      const floor = await tx.deviceBootSessionFloor.count({ where: { deviceId } });
      // Uma instalação registada também é prova (o esquema não deixa apagar o dispositivo).
      const installs = await tx.installation.count({ where: { deviceId } });
      if (installs > 0) throw new AdminError(409, "HAS_INSTALLATIONS", "Este dispositivo tem instalações registadas (são prova): não se elimina.");
      const evidence = keys + epochs + envelopes + session + floor;
      if (evidence > 0) {
        throw new AdminError(409, "HAS_EVIDENCE", "Este dispositivo já comunicou de forma cifrada: o histórico é prova e não se apaga. Pode deixá-lo em stock ou revogar o código.");
      }
      await tx.device.delete({ where: { id: deviceId } });
      await writeAudit({ action: "ADMIN_DEVICE_DELETED", outcome: "OK", userId: adminId, deviceId, metadata: { serial: d.serial, provisioned: d.tokenHash !== null } }, tx);
      return { serial: d.serial };
    });
  }

  // Volta a stock (ex.: devolução antes de ser associado).
  async restockDevice(adminId: number, deviceId: number): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const found = await tx.device.findUnique({ where: { id: deviceId }, select: { vehicleId: true, shippedAt: true } });
      if (!found) throw new AdminError(404, "DEVICE_NOT_FOUND", "Dispositivo não encontrado.");
      if (found.vehicleId !== null) throw new AdminError(409, "DEVICE_CLAIMED", "Este dispositivo já está associado a um veículo.");
      if (!found.shippedAt) throw new AdminError(409, "NOT_SHIPPED", "Este dispositivo já está em stock.");
      await tx.device.update({ where: { id: deviceId }, data: { shippedAt: null, shippedReference: null } });
      await writeAudit({ action: "ADMIN_DEVICE_RESTOCKED", outcome: "OK", userId: adminId, deviceId }, tx);
    });
  }

  // ── Utilizadores ────────────────────────────────────────────────────────────
  async listUsers(query: { q?: unknown; page?: unknown; status?: unknown }) {
    const page = pageOf(query.page);
    const q = searchOf(query.q);
    const filters: Prisma.UserWhereInput[] = [];
    if (q) {
      filters.push({ OR: [{ email: { contains: q, mode: "insensitive" } }, { name: { contains: q, mode: "insensitive" } }] });
    }
    switch (query.status) {
      case "suspended": filters.push({ suspendedAt: { not: null } }); break;
      case "unverified": filters.push({ emailVerified: false }); break;
      case "admin": filters.push({ role: "ADMIN" }); break;
      case "installer": filters.push({ role: "INSTALLER" }); break;
    }
    const where: Prisma.UserWhereInput = filters.length ? { AND: filters } : {};

    const [total, rows] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        // Nunca: hashes, telefones, email de emergência, Google ID.
        select: {
          id: true, name: true, email: true, createdAt: true, emailVerified: true, authProvider: true,
          role: true, suspendedAt: true, pinHash: true,
          _count: { select: { vehicles: true, guardians: true } },
        },
      }),
    ]);

    return {
      page, pageSize: PAGE_SIZE, total,
      items: rows.map(({ pinHash, _count, ...u }) => ({
        ...u,
        hasPin: pinHash !== null,
        vehicles: _count.vehicles,
        guardians: _count.guardians,
      })),
    };
  }

  private async targetUser(tx: Prisma.TransactionClient, adminId: number, userId: number) {
    if (userId === adminId) throw new AdminError(409, "SELF_ACTION", "Não pode aplicar esta ação à sua própria conta.");
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, role: true, suspendedAt: true, emailVerified: true } });
    if (!user) throw new AdminError(404, "USER_NOT_FOUND", "Utilizador não encontrado.");
    if (user.role === "ADMIN") throw new AdminError(409, "TARGET_IS_ADMIN", "As contas de administrador só se alteram no servidor.");
    return user;
  }

  async suspendUser(adminId: number, userId: number, reason: unknown): Promise<void> {
    const note = typeof reason === "string" ? reason.trim().slice(0, 200) : "";
    await prisma.$transaction(async (tx) => {
      const user = await this.targetUser(tx, adminId, userId);
      if (user.suspendedAt) throw new AdminError(409, "ALREADY_SUSPENDED", "A conta já está suspensa.");
      await tx.user.update({ where: { id: userId }, data: { suspendedAt: new Date() } });
      await writeAudit({ action: "ADMIN_USER_SUSPENDED", outcome: "OK", userId: adminId, metadata: { targetUserId: userId, ...(note ? { reason: note } : {}) } }, tx);
    });
  }

  async reactivateUser(adminId: number, userId: number): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const user = await this.targetUser(tx, adminId, userId);
      if (!user.suspendedAt) throw new AdminError(409, "NOT_SUSPENDED", "A conta não está suspensa.");
      await tx.user.update({ where: { id: userId }, data: { suspendedAt: null } });
      await writeAudit({ action: "ADMIN_USER_REACTIVATED", outcome: "OK", userId: adminId, metadata: { targetUserId: userId } }, tx);
    });
  }

  async verifyUserEmail(adminId: number, userId: number): Promise<void> {
    await prisma.$transaction(async (tx) => {
      const user = await this.targetUser(tx, adminId, userId);
      if (user.emailVerified) throw new AdminError(409, "ALREADY_VERIFIED", "O email já está verificado.");
      await tx.user.update({ where: { id: userId }, data: { emailVerified: true } });
      await writeAudit({ action: "ADMIN_USER_EMAIL_VERIFIED", outcome: "OK", userId: adminId, metadata: { targetUserId: userId } }, tx);
    });
  }

  // Instaladores criam-se em /admin -> Instaladores (conta própria do domínio dos instaladores); uma conta de
  // cliente já não passa a instalador. Aqui só se retira o perfil de instalador (volta a Utilizador).
  // Administradores só se criam ou retiram no servidor.
  async setUserRole(adminId: number, userId: number, rawRole: unknown): Promise<{ role: "USER" | "INSTALLER" }> {
    if (rawRole === "INSTALLER") {
      throw new AdminError(409, "USE_INSTALLERS", "Os instaladores criam-se em Instaladores -> Novo instalador, com conta própria.");
    }
    if (rawRole !== "USER") {
      throw new AdminError(400, "INVALID_ROLE", "Perfil inválido.");
    }
    const role = rawRole;
    await prisma.$transaction(async (tx) => {
      const user = await this.targetUser(tx, adminId, userId);
      if (user.role === role) throw new AdminError(409, "ROLE_UNCHANGED", "A conta já tem esse perfil.");
      // Contas do domínio dos instaladores não servem como cliente: suspendem-se, não passam a Utilizador.
      const target = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
      if (target && isInstallerEmail(target.email)) {
        throw new AdminError(409, "INSTALLER_ACCOUNT", "Esta conta é de instalador (criada em Instaladores). Para tirar o acesso, suspenda-a.");
      }
      await tx.user.update({ where: { id: userId }, data: { role } });
      await writeAudit({ action: "ADMIN_USER_ROLE_CHANGED", outcome: "OK", userId: adminId, metadata: { targetUserId: userId, from: user.role, to: role } }, tx);
    });
    return { role };
  }

  // ── Instalador: pesquisa de um dispositivo pela série ─────────────────────────
  // Só estado técnico: nada sobre o dono, a matrícula ou a localização. A série tem de ser exata.
  async lookupDevice(staffId: number, rawSerial: unknown, now = new Date()) {
    const serial = typeof rawSerial === "string" ? rawSerial.trim().toUpperCase() : "";
    if (!SERIAL_REGEX.test(serial)) {
      throw new AdminError(400, "INVALID_SERIAL", "Número de série inválido.");
    }
    const device = await prisma.device.findUnique({
      where: { serial },
      select: {
        id: true, serial: true, createdAt: true, lastContactAt: true, lastGnssAt: true, lastSyncAt: true,
        tokenHash: true, vehicleId: true, claimCodeHash: true, claimCodeUsedAt: true, claimCodeExpiresAt: true,
      },
    });
    await writeAudit({ action: "ADMIN_DEVICE_LOOKUP", outcome: device ? "FOUND" : "NOT_FOUND", userId: staffId, deviceId: device?.id, metadata: { serial } });
    if (!device) throw new AdminError(404, "DEVICE_NOT_FOUND", "Não existe nenhum dispositivo com essa série.");

    const onlineSince = now.getTime() - ONLINE_WINDOW_MS;
    return {
      id: device.id,
      serial: device.serial,
      createdAt: device.createdAt,
      lastContactAt: device.lastContactAt,
      lastGnssAt: device.lastGnssAt,
      lastSyncAt: device.lastSyncAt,
      online: device.lastContactAt !== null && device.lastContactAt.getTime() >= onlineSince,
      provisioned: device.tokenHash !== null,
      associated: device.vehicleId !== null,
      claim: claimState({ ...device, vehicle: device.vehicleId }, now),
      onlineWindowMinutes: ONLINE_WINDOW_MS / 60_000,
      diagnostics: await diagnosticsService.forDevice(device.id, now).then(({ overall, checks }) => ({ overall, checks })).catch(() => null),
    };
  }

  // ── Auditoria ───────────────────────────────────────────────────────────────
  async listAudit(query: { action?: unknown; userId?: unknown; deviceId?: unknown; vehicleId?: unknown; from?: unknown; to?: unknown; page?: unknown }) {
    const page = pageOf(query.page);
    const where: Prisma.AuditLogWhereInput = {};
    if (typeof query.action === "string" && /^[A-Z_]{2,60}$/.test(query.action)) where.action = query.action;
    for (const key of ["userId", "deviceId", "vehicleId"] as const) {
      const n = Number(query[key]);
      if (query[key] !== undefined && query[key] !== "" && Number.isInteger(n) && n > 0) where[key] = n;
    }
    const createdAt: Prisma.DateTimeFilter = {};
    const from = typeof query.from === "string" ? new Date(query.from) : null;
    const to = typeof query.to === "string" ? new Date(query.to) : null;
    if (from && !Number.isNaN(from.getTime())) createdAt.gte = from;
    if (to && !Number.isNaN(to.getTime())) createdAt.lte = to;
    if (createdAt.gte || createdAt.lte) where.createdAt = createdAt;

    const [total, rows, actions] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({ where, orderBy: { id: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
      prisma.auditLog.findMany({ distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
    ]);

    // Emails dos utilizadores referidos, para a lista ser legível sem abrir cada registo.
    const ids = [...new Set(rows.map((r) => r.userId).filter((v): v is number => v !== null))];
    const users = ids.length
      ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })
      : [];
    const emailOf = new Map(users.map((u) => [u.id, u.email]));

    return {
      page, pageSize: PAGE_SIZE, total,
      actions: actions.map((a) => a.action),
      items: rows.map((r) => ({ ...r, userEmail: r.userId !== null ? emailOf.get(r.userId) ?? null : null })),
    };
  }
}

export const adminService = new AdminService();
