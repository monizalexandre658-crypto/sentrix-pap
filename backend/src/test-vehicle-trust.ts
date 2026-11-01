import {
  VehicleTrustService,
  type TrustEvaluation,
  type TrustState,
} from "./services/trust/vehicle-trust.service";
import { VehicleRepository } from "./repositories/vehicle.repository";

// Subclass that disables DB persistence for demo/demonstration use.
// evaluate() computes and returns results without touching any database.
class NoOpVehicleRepository extends VehicleRepository {
  override async findAndUpdateTrustState(
    _vehicleId: number,
    _newTrustState: TrustState,
  ): Promise<{
    previousTrustState: TrustState | null;
    stateChanged: boolean;
  }> {
    return { previousTrustState: null, stateChanged: false };
  }
}

function printResult(
  title: string,
  result: TrustEvaluation,
) {
  console.log();
  console.log("---------------------------------");
  console.log(title);
  console.log("---------------------------------");

  console.log(
    `Pontuação: ${result.score}`,
  );

  console.log(
    `Estado: ${result.state}`,
  );

  console.log(
    "Sinais:",
    result.signals,
  );

  console.log(
    "Explicações:",
  );

  for (
    const explanation of result.explanations
  ) {
    console.log(
      `- ${explanation}`,
    );
  }
}

async function main() {
  console.log("=================================");
  console.log("SentriX Trust Engine");
  console.log("=================================");

  const trustService =
    new VehicleTrustService(
      undefined,
      new NoOpVehicleRepository(),
    );

  const vehicleId = 31;

  const normal =
    await trustService.evaluate(
      vehicleId,
      [],
    );

  printResult(
    "TESTE 1 — NORMAL",
    normal,
  );

  const suspicious =
    await trustService.evaluate(
      vehicleId,
      [
        "MOVEMENT_DETECTED",
      ],
    );

  printResult(
    "TESTE 2 — SUSPEITO",
    suspicious,
  );

  const critical =
    await trustService.evaluate(
      vehicleId,
      [
        "MOVEMENT_DETECTED",
        "IGNITION_ON",
        "GEOFENCE_EXIT",
      ],
    );

  printResult(
    "TESTE 3 — CRÍTICO",
    critical,
  );

  const probableTheft =
    await trustService.evaluate(
      vehicleId,
      [
        "MOVEMENT_DETECTED",
        "IGNITION_ON",
        "GEOFENCE_EXIT",
        "TAMPER_DETECTED",
      ],
    );

  printResult(
    "TESTE 4 — ROUBO PROVÁVEL",
    probableTheft,
  );

  console.log();
  console.log("=================================");
  console.log("TESTES CONCLUÍDOS");
  console.log("=================================");
}

main().catch((err) => {
  console.error("ERRO:", err);
  process.exit(1);
});