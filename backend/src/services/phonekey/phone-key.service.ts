// Telemóvel do dono como chave — registo, revogação e lista para o dispositivo.
//
// O protocolo e as regras estão no firmware (lib/sxkey, docs/chave_telemovel_plano.md). Aqui:
//   - o servidor gera dois segredos de 32 bytes por telemóvel (PRESENCE e AUTH), guarda-os cifrados e mostra-os
//     à app UMA vez, no registo (a app importa-os para o Android Keystore e apaga a cópia);
//   - o dispositivo recebe a lista dos telemóveis ativos no pedido de modo que já faz a cada ~5 min;
//   - revogar = deixar de enviar o telemóvel ao dispositivo (vale na sincronização seguinte; sem rede, vale
//     quando a rede voltar). Usado também para "telemóvel roubado", a partir de outro aparelho.
// Registar e revogar pedem o PIN (verificado no controlador).

import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { openSecret, sealSecret } from "../../lib/secret-box";
import { writeAudit } from "../audit.service";

export const MAX_ACTIVE_PHONE_KEYS = 4;          // = MAX_PHONES no firmware
export const MAX_KEY_INDEX = 255;
export const LABEL_MAX = 40;

export class PhoneKeyVehicleNotFoundError extends Error {
  constructor() { super("Veículo não encontrado."); this.name = "PhoneKeyVehicleNotFoundError"; }
}
export class PhoneKeyNotFoundError extends Error {
  constructor() { super("Telemóvel não encontrado."); this.name = "PhoneKeyNotFoundError"; }
}
export class PhoneKeyLimitError extends Error {
  constructor(message: string) { super(message); this.name = "PhoneKeyLimitError"; }
}
export class PhoneKeyValidationError extends Error {
  constructor(message: string) { super(message); this.name = "PhoneKeyValidationError"; }
}

/** Identificador de 16 bytes do dispositivo usado na mensagem assinada (igual no firmware e na app). */
export function deviceKeyId(serial: string): string {
  return createHash("sha256").update(`SXK-DEVICE:${serial}`).digest().subarray(0, 16).toString("hex");
}

export function validateLabel(label: unknown): string {
  if (typeof label !== "string") throw new PhoneKeyValidationError("Indique um nome para o telemóvel.");
  const t = label.trim();
  if (t.length < 1 || t.length > LABEL_MAX) throw new PhoneKeyValidationError(`O nome tem de ter entre 1 e ${LABEL_MAX} caracteres.`);
  if (/[\u0000-\u001f<>]/.test(t)) throw new PhoneKeyValidationError("O nome tem caracteres não permitidos.");
  return t;
}

export interface PhoneKeyView {
  id: number;
  keyIndex: number;
  label: string;
  createdAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface PhoneKeyRegistration extends PhoneKeyView {
  deviceId: string;                 // hex, 16 bytes
  presenceSecret: string;           // base64, 32 bytes — só nesta resposta
  authSecret: string;
}

export interface DevicePhoneKey { index: number; presenceSecret: string; authSecret: string }

type Row = { id: number; keyIndex: number; label: string; createdAt: Date; revokedAt: Date | null; revokedReason: string | null };
const view = (r: Row): PhoneKeyView => ({
  id: r.id, keyIndex: r.keyIndex, label: r.label, createdAt: r.createdAt.toISOString(),
  revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null, revokedReason: r.revokedReason,
});
const ROW_SELECT = { id: true, keyIndex: true, label: true, createdAt: true, revokedAt: true, revokedReason: true } as const;

export class PhoneKeyService {
  constructor(private readonly db: PrismaClient = defaultPrisma) {}

  private async ownedVehicle(vehicleId: number, userId: number) {
    const v = await this.db.vehicle.findFirst({
      where: { id: vehicleId, userId },
      select: { id: true, device: { select: { serial: true } } },
    });
    if (!v) throw new PhoneKeyVehicleNotFoundError();
    return v;
  }

  async assertOwned(vehicleId: number, userId: number): Promise<void> { await this.ownedVehicle(vehicleId, userId); }

  async list(vehicleId: number, userId: number): Promise<PhoneKeyView[]> {
    await this.ownedVehicle(vehicleId, userId);
    const rows = await this.db.phoneKey.findMany({ where: { vehicleId }, orderBy: { keyIndex: "asc" }, select: ROW_SELECT });
    return rows.map(view);
  }

  async register(vehicleId: number, userId: number, label: string): Promise<PhoneKeyRegistration> {
    const v = await this.ownedVehicle(vehicleId, userId);
    if (!v.device) throw new PhoneKeyLimitError("Associe primeiro um dispositivo SentriX a este veículo.");
    const presence = randomBytes(32), auth = randomBytes(32);
    const row = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${vehicleId} FOR UPDATE`;
      const active = await tx.phoneKey.count({ where: { vehicleId, revokedAt: null } });
      if (active >= MAX_ACTIVE_PHONE_KEYS) {
        throw new PhoneKeyLimitError(`Já tem ${MAX_ACTIVE_PHONE_KEYS} telemóveis registados. Revogue um antes de registar outro.`);
      }
      const last = await tx.phoneKey.findFirst({ where: { vehicleId }, orderBy: { keyIndex: "desc" }, select: { keyIndex: true } });
      const keyIndex = (last?.keyIndex ?? 0) + 1;
      if (keyIndex > MAX_KEY_INDEX) throw new PhoneKeyLimitError("Limite de registos de telemóveis deste veículo atingido.");
      const created = await tx.phoneKey.create({
        data: { vehicleId, keyIndex, label, presenceSecretEnc: sealSecret(presence), authSecretEnc: sealSecret(auth) },
        select: ROW_SELECT,
      });
      await writeAudit({ action: "PHONE_KEY_REGISTERED", outcome: "OK", userId, vehicleId, metadata: { keyIndex } }, tx);
      return created;
    });
    return {
      ...view(row),
      deviceId: deviceKeyId(v.device.serial),
      presenceSecret: presence.toString("base64"),
      authSecret: auth.toString("base64"),
    };
  }

  /** Revoga (idempotente: um telemóvel já revogado fica como estava). */
  async revoke(vehicleId: number, userId: number, keyId: number, reason: "REVOKED" | "STOLEN"): Promise<PhoneKeyView> {
    await this.ownedVehicle(vehicleId, userId);
    const cur = await this.db.phoneKey.findFirst({ where: { id: keyId, vehicleId }, select: ROW_SELECT });
    if (!cur) throw new PhoneKeyNotFoundError();
    if (cur.revokedAt) return view(cur);
    const row = await this.db.$transaction(async (tx) => {
      const upd = await tx.phoneKey.update({
        where: { id: keyId }, data: { revokedAt: new Date(), revokedReason: reason }, select: ROW_SELECT,
      });
      await writeAudit({ action: "PHONE_KEY_REVOKED", outcome: reason, userId, vehicleId, metadata: { keyIndex: cur.keyIndex } }, tx);
      return upd;
    });
    return view(row);
  }

  /** Para o dispositivo: telemóveis ativos com os segredos (pedido autenticado do próprio dispositivo). */
  async forDevice(vehicleId: number): Promise<DevicePhoneKey[]> {
    const rows = await this.db.phoneKey.findMany({
      where: { vehicleId, revokedAt: null },
      orderBy: { keyIndex: "asc" },
      take: MAX_ACTIVE_PHONE_KEYS,
      select: { keyIndex: true, presenceSecretEnc: true, authSecretEnc: true },
    });
    return rows.map((r) => ({
      index: r.keyIndex,
      presenceSecret: openSecret(r.presenceSecretEnc).toString("base64"),
      authSecret: openSecret(r.authSecretEnc).toString("base64"),
    }));
  }
}

export const phoneKeyService = new PhoneKeyService();
