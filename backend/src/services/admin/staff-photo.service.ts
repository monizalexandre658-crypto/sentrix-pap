// F6.2 — foto de perfil do instalador.
// O painel reduz a imagem (512 px) antes de enviar; aqui confirma-se o tamanho e o formato real pelos primeiros bytes
// (não se confia no Content-Type). A foto só se mostra com sessão: ao próprio, à administração e ao dono do veículo
// de uma instalação desse técnico.
import { prisma } from "../../lib/prisma";
import { writeAudit } from "../audit.service";
import { AdminError } from "./admin.service";

export const MAX_PHOTO_BYTES = 400 * 1024;

/** Formato pelos "magic bytes": JPEG, PNG ou WebP. Null se não for nenhum. */
export function detectImageMime(data: Buffer): "image/jpeg" | "image/png" | "image/webp" | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.length >= 12 && data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

export const staffPhotos = {
  async set(userId: number, body: unknown) {
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AdminError(400, "PHOTO_REQUIRED", "Envie uma imagem (JPEG, PNG ou WebP).");
    if (body.length > MAX_PHOTO_BYTES) throw new AdminError(413, "PHOTO_TOO_LARGE", "A foto é demasiado grande (máximo 400 KB).");
    const mime = detectImageMime(body);
    if (!mime) throw new AdminError(400, "PHOTO_INVALID", "O ficheiro não é uma imagem JPEG, PNG ou WebP.");
    await prisma.staffPhoto.upsert({
      where: { userId },
      create: { userId, data: new Uint8Array(body), mime },
      update: { data: new Uint8Array(body), mime },
    });
    await writeAudit({ action: "INSTALLER_PHOTO_UPDATED", outcome: "OK", userId, metadata: { bytes: body.length, mime } });
  },

  async remove(userId: number) {
    await prisma.staffPhoto.deleteMany({ where: { userId } });
    await writeAudit({ action: "INSTALLER_PHOTO_UPDATED", outcome: "OK", userId, metadata: { removed: true } });
  },

  async get(userId: number) {
    const photo = await prisma.staffPhoto.findUnique({ where: { userId } });
    return photo ? { data: Buffer.from(photo.data), mime: photo.mime, updatedAt: photo.updatedAt } : null;
  },

  async has(userId: number | null | undefined): Promise<boolean> {
    if (!userId) return false;
    return (await prisma.staffPhoto.count({ where: { userId } })) > 0;
  },
};
