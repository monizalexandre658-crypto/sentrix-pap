import {
  VehicleEventService,
} from "../events/vehicle-event.service";
import { VehicleRepository } from "../../repositories/vehicle.repository";
import type { TrustState } from "../../generated/prisma/enums";

export type { TrustState };

export type TrustSignal =
  | "MOVEMENT_DETECTED"
  | "IGNITION_ON"
  | "GEOFENCE_EXIT"
  | "GNSS_LOST"
  | "OWNER_NOT_AUTHORIZED"
  | "COMMUNICATION_LOST"
  | "TAMPER_DETECTED"
  | "THEFT_BUTTON";

interface TrustRule {
  points: number;
  description: string;
}

export interface TrustEvaluation {
  vehicleId: number;

  score: number;

  state: TrustState;

  signals: string[];

  explanations: string[];
}

export class VehicleTrustService {
  private readonly eventService: VehicleEventService;
  private readonly vehicleRepository: VehicleRepository;

  private readonly rules: Record<
    TrustSignal,
    TrustRule
  > = {
    MOVEMENT_DETECTED: {
      points: 20,
      description:
        "Movimento inesperado detectado.",
    },

    IGNITION_ON: {
      points: 20,
      description:
        "Ignição ligada inesperadamente.",
    },

    GEOFENCE_EXIT: {
      points: 25,
      description:
        "Veículo saiu da zona autorizada.",
    },

    GNSS_LOST: {
      points: 15,
      description:
        "Sinal GNSS perdido.",
    },

    OWNER_NOT_AUTHORIZED: {
      points: 20,
      description:
        "Proprietário não autorizado.",
    },

    COMMUNICATION_LOST: {
      points: 15,
      description:
        "Comunicação com o dispositivo perdida.",
    },

    TAMPER_DETECTED: {
      points: 30,
      description:
        "Tentativa de manipulação ou remoção detectada.",
    },

    THEFT_BUTTON: {
      points: 50,
      description:
        "Botão anti-roubo acionado.",
    },
  };

  constructor(
    eventService?: VehicleEventService,
    vehicleRepository?: VehicleRepository,
  ) {
    this.eventService =
      eventService ??
      new VehicleEventService();
    this.vehicleRepository =
      vehicleRepository ??
      new VehicleRepository();
  }

  async evaluate(
    vehicleId: number,
    signals: TrustSignal[],
    opts?: { extraPoints?: number; extraExplanations?: string[] },
  ): Promise<TrustEvaluation> {
    if (
      !vehicleId ||
      vehicleId <= 0
    ) {
      throw new Error(
        "ID do veículo inválido.",
      );
    }

    let score = 0;

    const explanations: string[] = [];

    const uniqueSignals =
      [...new Set(signals)];

    for (const signal of uniqueSignals) {
      const rule =
        this.rules[signal];

      if (!rule) {
        continue;
      }

      score += rule.points;

      explanations.push(
        rule.description,
      );
    }

    const extraPoints = opts?.extraPoints ?? 0;
    if (extraPoints > 0) {
      score += extraPoints;
    }
    if (opts?.extraExplanations?.length) {
      explanations.push(...opts.extraExplanations);
    }

    const state =
      this.calculateState(score);

    // Persist state atomically: read previous state, write new state, and record the
    // TRUST_STATE_CHANGED event in one transaction. No write occurs if vehicleId does not exist.
    await this.vehicleRepository.findAndUpdateTrustState(
      vehicleId,
      state,
    );

    return {
      vehicleId,
      score,
      state,
      signals: uniqueSignals,
      explanations,
    };
  }

  private calculateState(
    score: number,
  ): TrustState {
    if (score >= 75) {
      return "ROUBO_PROVAVEL";
    }

    if (score >= 50) {
      return "CRITICO";
    }

   if (score >= 20) {
  return "SUSPEITO";
}

    return "NORMAL";
  }
}