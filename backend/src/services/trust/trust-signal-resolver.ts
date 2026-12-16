import { prisma } from "../../lib/prisma";
import type { TrustSignal } from "./vehicle-trust.service";

/**
 * Returns the set of trust signals that are currently active for a vehicle,
 * reconstructed from persisted VehicleEvent records.
 *
 * A signal is active when its most recent LOST event has no subsequent
 * RECOVERED event (ordered by autoincrement id, which is unambiguous
 * within the device lock that serialises all writes for a given device).
 *
 * Only GNSS_LOST and COMMUNICATION_LOST are managed here because they are
 * the only signals with a LOST/RECOVERED lifecycle tracked by the server.
 * Point-in-time signals (MOVEMENT_DETECTED, TAMPER_DETECTED, etc.) are
 * intentionally excluded: they have no server-side resolution event.
 */
export async function resolveActiveSignals(vehicleId: number): Promise<TrustSignal[]> {
  const active: TrustSignal[] = [];

  const pairs: Array<{
    lostType: "GNSS_LOST" | "COMMUNICATION_LOST";
    recoveredType: "GNSS_RECOVERED" | "COMMUNICATION_RECOVERED";
    signal: TrustSignal;
  }> = [
    {
      lostType: "GNSS_LOST",
      recoveredType: "GNSS_RECOVERED",
      signal: "GNSS_LOST",
    },
    {
      lostType: "COMMUNICATION_LOST",
      recoveredType: "COMMUNICATION_RECOVERED",
      signal: "COMMUNICATION_LOST",
    },
  ];

  for (const { lostType, recoveredType, signal } of pairs) {
    const lastLost = await prisma.vehicleEvent.findFirst({
      where: { vehicleId, type: lostType },
      orderBy: { id: "desc" },
      select: { id: true },
    });

    if (!lastLost) continue;

    const subsequentRecovered = await prisma.vehicleEvent.findFirst({
      where: {
        vehicleId,
        type: recoveredType,
        id: { gt: lastLost.id },
      },
      select: { id: true },
    });

    if (!subsequentRecovered) {
      active.push(signal);
    }
  }

  // Uma declaração do utilizador mantém-se ativa até ser terminada: sem isto, o watchdog
  // recalculava a confiança sem o sinal e baixava o estado por engano. Um THEFT_BUTTON
  // do dispositivo fica de fora porque o avaliador de GNSS já o conta na sua janela temporal.
  const lastTheft = await prisma.vehicleEvent.findFirst({
    where: { vehicleId, type: "THEFT_BUTTON", source: "USER" },
    orderBy: { id: "desc" },
    select: { id: true },
  });

  if (lastTheft) {
    const cleared = await prisma.vehicleEvent.findFirst({
      where: { vehicleId, type: "THEFT_CLEARED", id: { gt: lastTheft.id } },
      select: { id: true },
    });
    if (!cleared) active.push("THEFT_BUTTON");
  }

  return active;
}
