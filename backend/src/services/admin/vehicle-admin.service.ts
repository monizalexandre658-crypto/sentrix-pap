import { prisma } from "../../lib/prisma";
import { getRedis } from "../../lib/redis";
import { redisNamespace } from "../../lib/redis-namespace";
import { queryLocations } from "../../repositories/vehicle-location.repository";
import { toLocationView } from "../location/location-view";
import { writeAuditSafely } from "../audit.service";
import { AdminError, ONLINE_WINDOW_MS } from "./admin.service";

// Ficha de um veículo para a administração (secção Frota): características do carro e contactos do dono.
// Os contactos são dados pessoais: abrir a ficha fica na auditoria (no máximo uma vez a cada 10 min por veículo).
const VIEW_AUDIT_EVERY_S = 10 * 60;

async function auditView(adminId: number, vehicleId: number) {
  try {
    const first = await getRedis().set(`${redisNamespace()}:admin_vehicle_view:${adminId}:${vehicleId}`, "1", "EX", VIEW_AUDIT_EVERY_S, "NX");
    if (first !== "OK") return;
  } catch {
    // Sem Redis regista sempre.
  }
  await writeAuditSafely({ action: "ADMIN_VEHICLE_VIEWED", outcome: "OK", userId: adminId, vehicleId });
}

export const vehicleAdminService = {
  async detail(adminId: number, vehicleId: number, now = new Date()) {
    const v = await prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: {
        id: true, plate: true, brand: true, model: true, color: true, year: true, nickname: true, country: true,
        createdAt: true, verificationStatus: true, verificationDate: true, trustState: true, immobilizerState: true,
        modeState: { select: { mode: true } },
        // Nunca: hashes, Google ID, PIN.
        user: {
          select: {
            id: true, name: true, email: true, phone: true, phoneEmergency: true, emergencyEmail: true,
            emailVerified: true, authProvider: true, suspendedAt: true, createdAt: true,
            _count: { select: { vehicles: true, guardians: true } },
          },
        },
        device: { select: { id: true, serial: true, lastContactAt: true, lastGnssAt: true } },
        incidents: { where: { status: { in: ["OPEN", "IN_PROGRESS"] } }, select: { id: true, severity: true, status: true }, take: 1 },
      },
    });
    if (!v) throw new AdminError(404, "VEHICLE_NOT_FOUND", "Veículo não encontrado.");

    const latest = (await queryLocations(prisma, v.id, 1))[0] ?? null;
    await auditView(adminId, v.id);

    const { _count, ...owner } = v.user;
    return {
      serverTime: now.toISOString(),
      vehicle: {
        id: v.id, plate: v.plate, brand: v.brand, model: v.model, color: v.color, year: v.year, nickname: v.nickname,
        country: v.country, createdAt: v.createdAt, verificationStatus: v.verificationStatus, verificationDate: v.verificationDate,
        trustState: v.trustState, immobilizerState: v.immobilizerState, mode: v.modeState?.mode ?? null,
      },
      owner: { ...owner, vehicles: _count.vehicles, guardians: _count.guardians },
      device: v.device
        ? { ...v.device, online: Boolean(v.device.lastContactAt && v.device.lastContactAt.getTime() >= now.getTime() - ONLINE_WINDOW_MS) }
        : null,
      location: latest ? toLocationView(latest, now) : null,
      incident: v.incidents[0] ?? null,
    };
  },
};
