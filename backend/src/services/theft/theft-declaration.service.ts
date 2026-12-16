import { prisma } from "../../lib/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { queryLocations } from "../../repositories/vehicle-location.repository";
import { toLocationView, type LocationView } from "../location/location-view";
import { writeAudit } from "../audit.service";
import { resolveActiveSignals } from "../trust/trust-signal-resolver";
import { VehicleTrustService } from "../trust/vehicle-trust.service";
import { immobilizerService } from "../immobilizer/immobilizer.service";

export class TheftVehicleNotFoundError extends Error {
  constructor() {
    super("Veículo não encontrado.");
    this.name = "TheftVehicleNotFoundError";
  }
}

export class TheftNotActiveError extends Error {
  constructor() {
    super("Este veículo não tem uma declaração de roubo ativa.");
    this.name = "TheftNotActiveError";
  }
}

type TxClient = Prisma.TransactionClient;

interface TheftEventRow {
  id: number;
  occurredAt: Date;
  source: string;
  latitude: number | null;
  longitude: number | null;
  speed: number | null;
  metadata: Prisma.JsonValue;
}

export interface TheftDeclarationView {
  id: number;
  declaredAt: string;
  source: string;
  lastKnownLocation: {
    latitude: number;
    longitude: number;
    speed: number | null;
    measuredAt: string | null;
    source: string | null;
  } | null;
}

const THEFT_EVENT_SELECT = {
  id: true,
  occurredAt: true,
  source: true,
  latitude: true,
  longitude: true,
  speed: true,
  metadata: true,
} as const;

function toDeclarationView(event: TheftEventRow): TheftDeclarationView {
  const metadata =
    event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata)
      ? (event.metadata as Record<string, unknown>)
      : {};

  return {
    id: event.id,
    declaredAt: event.occurredAt.toISOString(),
    source: event.source,
    lastKnownLocation:
      event.latitude !== null && event.longitude !== null
        ? {
            latitude: event.latitude,
            longitude: event.longitude,
            speed: event.speed,
            measuredAt: typeof metadata.locationMeasuredAt === "string" ? metadata.locationMeasuredAt : null,
            source: typeof metadata.locationSource === "string" ? metadata.locationSource : null,
          }
        : null,
  };
}

// Uma declaração está ativa enquanto não houver um THEFT_CLEARED com id superior.
async function findActiveDeclaration(
  client: Pick<TxClient, "vehicleEvent">,
  vehicleId: number,
): Promise<TheftEventRow | null> {
  const last = await client.vehicleEvent.findFirst({
    where: { vehicleId, type: "THEFT_BUTTON", source: "USER" },
    orderBy: { id: "desc" },
    select: THEFT_EVENT_SELECT,
  });
  if (!last) return null;

  const cleared = await client.vehicleEvent.findFirst({
    where: { vehicleId, type: "THEFT_CLEARED", id: { gt: last.id } },
    select: { id: true },
  });
  return cleared ? null : last;
}

async function lockOwnedVehicle(tx: TxClient, vehicleId: number, userId: number): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: number }>>`
    SELECT id FROM "Vehicle" WHERE id = ${vehicleId} AND "userId" = ${userId} FOR UPDATE
  `;
  if (rows.length === 0) throw new TheftVehicleNotFoundError();
}

async function refreshTrustState(vehicleId: number): Promise<string | null> {
  try {
    const signals = await resolveActiveSignals(vehicleId);
    const evaluation = await new VehicleTrustService().evaluate(vehicleId, signals);
    return evaluation.state;
  } catch (err) {
    // O evento já está guardado: a falha só atrasa a atualização do estado de confiança.
    console.error(
      `[SentriX] Falha ao atualizar a confiança do veículo ${vehicleId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

export class TheftDeclarationService {
  async getStatus(vehicleId: number, userId: number) {
    const vehicle = await prisma.vehicle.findFirst({
      where: { id: vehicleId, userId },
      select: { id: true },
    });
    if (!vehicle) throw new TheftVehicleNotFoundError();

    const active = await findActiveDeclaration(prisma, vehicleId);
    return {
      active: active !== null,
      declaration: active ? toDeclarationView(active) : null,
    };
  }

  async declare(vehicleId: number, userId: number, idempotencyKey: string) {
    const result = await prisma.$transaction(async (tx) => {
      await lockOwnedVehicle(tx, vehicleId, userId);

      // Repetição do mesmo pedido, por exemplo depois de uma falha de rede.
      const repeated = await tx.vehicleEvent.findFirst({
        where: {
          vehicleId,
          type: "THEFT_BUTTON",
          metadata: { path: ["idempotencyKey"], equals: idempotencyKey },
        },
        select: THEFT_EVENT_SELECT,
      });
      if (repeated) return { event: repeated, created: false };

      const active = await findActiveDeclaration(tx, vehicleId);
      if (active) return { event: active, created: false };

      const [latest] = await queryLocations(tx, vehicleId, 1);
      const location: LocationView | null = latest ? toLocationView(latest) : null;

      const event = await tx.vehicleEvent.create({
        data: {
          vehicleId,
          type: "THEFT_BUTTON",
          source: "USER",
          latitude: location?.latitude ?? null,
          longitude: location?.longitude ?? null,
          speed: location?.speed ?? null,
          metadata: {
            idempotencyKey,
            declaredByUserId: userId,
            locationId: location?.id ?? null,
            locationMeasuredAt: location?.measuredAt ?? null,
            locationReceivedAt: location?.receivedAt ?? null,
            locationSource: location?.source ?? null,
          },
        },
        select: THEFT_EVENT_SELECT,
      });

      await writeAudit({ action: "THEFT_DECLARED", outcome: "OK", userId, vehicleId }, tx);

      return { event, created: true };
    });

    const trustState = result.created ? await refreshTrustState(vehicleId) : null;
    // O bloqueio do arranque fica pedido e liga-se na próxima paragem (nunca falha a declaração).
    if (result.created) await immobilizerService.onTheftDeclared(vehicleId);

    return {
      created: result.created,
      declaration: toDeclarationView(result.event),
      trustState,
    };
  }

  // O chamador verifica o PIN antes: terminar uma declaração é a operação mais sensível deste fluxo.
  async clear(vehicleId: number, userId: number) {
    const event = await prisma.$transaction(async (tx) => {
      await lockOwnedVehicle(tx, vehicleId, userId);

      const active = await findActiveDeclaration(tx, vehicleId);
      if (!active) throw new TheftNotActiveError();

      const cleared = await tx.vehicleEvent.create({
        data: {
          vehicleId,
          type: "THEFT_CLEARED",
          source: "USER",
          metadata: { clearedByUserId: userId, declarationEventId: active.id },
        },
        select: { id: true, occurredAt: true },
      });

      await writeAudit({ action: "THEFT_CLEARED", outcome: "OK", userId, vehicleId }, tx);

      return cleared;
    });

    // Retira o pedido de bloqueio feito pela declaração (um pedido do próprio dono mantém-se).
    await immobilizerService.onTheftCleared(vehicleId);
    const trustState = await refreshTrustState(vehicleId);

    return { clearedAt: event.occurredAt.toISOString(), trustState };
  }
}

export const theftDeclarationService = new TheftDeclarationService();
