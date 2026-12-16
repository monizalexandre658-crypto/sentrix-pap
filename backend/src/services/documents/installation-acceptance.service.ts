// Aceitação da instalação pelo cliente (Fase A do circuito sem papel).
//
// Depois de o instalador concluir, o dono do veículo vê na app "O técnico X instalou o dispositivo … Confirma?" e
// confirma com o PIN. Fica gravado com a data, quem confirmou e a última posição GNSS do próprio dispositivo (prova
// de que estava no carro). Nesse momento o SentriX emite, assinados e encadeados no processo digital do dispositivo:
//   - o certificado de instalação (CERT-…);
//   - o certificado de garantia (GAR-…), a contar da aceitação.
// Vale mais do que uma assinatura em papel: sessão autenticada + PIN + hora + posição do dispositivo.
import { prisma } from "../../lib/prisma";
import { writeAudit } from "../audit.service";
import { CHECKLIST_ITEMS, CHECKLIST_LABEL, signatureHash, type ChecklistItem } from "../admin/installations.service";
import { issueDocument } from "./signed-documents.service";
import { subscriptions } from "../subscription/subscription.service";

// Garantia legal dos bens de consumo em Portugal: 3 anos (DL 84/2021). Configurável, para a empresa a ajustar.
export const WARRANTY_YEARS = Number(process.env.WARRANTY_YEARS) > 0 ? Number(process.env.WARRANTY_YEARS) : 3;
// Posição GNSS do dispositivo considerada "do momento" da aceitação.
const POSITION_MAX_AGE_MS = 24 * 3_600_000;

export class AcceptanceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "AcceptanceError";
  }
}

async function ownedVehicle(userId: number, vehicleId: number) {
  const vehicle = await prisma.vehicle.findFirst({
    where: { id: vehicleId, userId },
    select: { id: true, plate: true, brand: true, model: true, device: { select: { id: true, serial: true } } },
  });
  if (!vehicle) throw new AcceptanceError(404, "VEHICLE_NOT_FOUND", "Veículo não encontrado.");
  return vehicle;
}

export function addYears(date: Date, years: number): Date {
  const d = new Date(date);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d;
}

export const installationAcceptance = {
  /** Instalação concluída neste veículo, à espera da confirmação do dono (ou null). */
  async pending(userId: number, vehicleId: number) {
    const vehicle = await ownedVehicle(userId, vehicleId);
    if (!vehicle.device) return null;
    const inst = await prisma.installation.findFirst({
      where: { deviceId: vehicle.device.id, status: "COMPLETED", customerAcceptedAt: null },
      orderBy: { completedAt: "desc" },
    });
    if (!inst || !inst.completedAt) return null;
    return {
      id: inst.id, number: inst.number, installerName: inst.installerName, completedAt: inst.completedAt,
      mountLocation: inst.mountLocation, deviceSerial: vehicle.device.serial, plate: vehicle.plate,
      testPassed: inst.testPassed === true,
      installerHasPhoto: inst.installerId ? (await prisma.staffPhoto.count({ where: { userId: inst.installerId } })) > 0 : false,
    };
  },

  /** Técnico de uma instalação no veículo deste dono (para mostrar a sua foto); null se não houver. */
  async installerOf(userId: number, vehicleId: number, installationId: number): Promise<number | null> {
    const vehicle = await ownedVehicle(userId, vehicleId);
    if (!vehicle.device) return null;
    const inst = await prisma.installation.findUnique({ where: { id: installationId }, select: { deviceId: true, installerId: true } });
    return inst && inst.deviceId === vehicle.device.id ? inst.installerId : null;
  },

  async accept(userId: number, vehicleId: number, installationId: number, now = new Date()) {
    const vehicle = await ownedVehicle(userId, vehicleId);
    if (!vehicle.device) throw new AcceptanceError(409, "NO_DEVICE", "Este veículo não tem dispositivo associado.");
    const device = vehicle.device;

    return prisma.$transaction(async (tx) => {
      const inst = await tx.installation.findUnique({ where: { id: installationId } });
      if (!inst || inst.deviceId !== device.id) throw new AcceptanceError(404, "INSTALLATION_NOT_FOUND", "Instalação não encontrada.");
      if (inst.status !== "COMPLETED" || !inst.completedAt || !inst.testAt) {
        throw new AcceptanceError(409, "NOT_COMPLETED", "A instalação ainda não foi concluída pelo técnico.");
      }
      if (inst.customerAcceptedAt) throw new AcceptanceError(409, "ALREADY_ACCEPTED", "Esta instalação já foi confirmada.");

      // Última posição do próprio dispositivo (não uma inserida à mão), se for recente.
      const position = await tx.vehicleLocation.findFirst({
        where: { vehicleId: vehicle.id, deviceId: device.id, receivedAt: { gte: new Date(now.getTime() - POSITION_MAX_AGE_MS) } },
        orderBy: { receivedAt: "desc" },
        select: { latitude: true, longitude: true, receivedAt: true },
      });
      const accepted = await tx.installation.updateMany({
        where: { id: inst.id, customerAcceptedAt: null },
        data: {
          customerAcceptedAt: now, customerAcceptedById: userId, customerUserId: inst.customerUserId ?? userId,
          acceptLatitude: position ? Math.round(position.latitude * 1e5) / 1e5 : null,
          acceptLongitude: position ? Math.round(position.longitude * 1e5) / 1e5 : null,
          acceptPositionAt: position?.receivedAt ?? null,
        },
      });
      if (accepted.count !== 1) throw new AcceptanceError(409, "ALREADY_ACCEPTED", "Esta instalação já foi confirmada.");

      await subscriptions.startWithInstallation(tx, vehicle.id, inst.id, now);
      const checklist = (inst.checklist ?? {}) as Partial<Record<ChecklistItem, boolean>>;
      const common = {
        deviceSerial: device.serial,
        vehicle: { plate: vehicle.plate, brand: vehicle.brand, model: vehicle.model },
        installationNumber: inst.number,
      };
      const acceptance = {
        customerAcceptedAt: now.toISOString(),
        acceptanceMethod: "Confirmado na app SentriX pelo dono do veículo, com sessão iniciada e PIN",
        acceptancePosition: position
          ? { latitude: Math.round(position.latitude * 1e5) / 1e5, longitude: Math.round(position.longitude * 1e5) / 1e5, at: position.receivedAt.toISOString() }
          : null,
      };
      // A assinatura feita no telemóvel do técnico entra no documento assinado pelo hash da imagem.
      const signature = await tx.installationSignature.findUnique({ where: { installationId: inst.id } });
      const certificate = await issueDocument(tx, {
        kind: "INSTALLATION_CERTIFICATE", deviceId: device.id, vehicleId: vehicle.id, userId, installationId: inst.id, now,
        payload: {
          ...common, ...acceptance,
          installerName: inst.installerName, mountLocation: inst.mountLocation,
          installationAddress: [inst.address, inst.postalCode, inst.locality].filter(Boolean).join(", ") || null,
          completedAt: inst.completedAt.toISOString(), testAt: inst.testAt.toISOString(), testPassed: inst.testPassed === true,
          checklist: CHECKLIST_ITEMS.map((k) => ({ item: CHECKLIST_LABEL[k], confirmed: checklist[k] === true })),
          customerSignature: signature
            ? { signerName: signature.signerName, signedAt: signature.signedAt.toISOString(), imageSha256: signatureHash(Buffer.from(signature.data)) }
            : null,
        },
      });
      const warranty = await issueDocument(tx, {
        kind: "WARRANTY", deviceId: device.id, vehicleId: vehicle.id, userId, installationId: inst.id, now,
        payload: {
          ...common,
          warrantyFrom: now.toISOString(),
          warrantyUntil: addYears(now, WARRANTY_YEARS).toISOString(),
          warrantyYears: WARRANTY_YEARS,
          certificateNumber: certificate.number,
          terms: "Garantia do dispositivo SentriX e da sua instalação, nos termos da lei aplicável aos bens de consumo.",
        },
      });
      await writeAudit({
        action: "INSTALLATION_ACCEPTED_BY_CUSTOMER", outcome: "OK", userId, deviceId: device.id, vehicleId: vehicle.id,
        metadata: { installationId: inst.id, certificate: certificate.number, warranty: warranty.number, withPosition: Boolean(position) },
      }, tx);
      return { certificate: { number: certificate.number, token: certificate.token }, warranty: { number: warranty.number, token: warranty.token } };
    });
  },
};
