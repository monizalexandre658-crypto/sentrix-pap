// Ponto de entrada do simulador SentriX.
// Uso: node --env-file=.env.simulator src/index.js --scenario=<nome> [--duration=<ms>]
//
// Cenários disponíveis: parked | driving | gnss-lost | comm-lost | anomaly

import { loadConfig } from "./config.js";
import { SimulatorClient } from "./client.js";

const args = Object.fromEntries(
  process.argv.slice(2).map(a => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  })
);

const scenario  = args.scenario;
const durationMs = args.duration ? Number(args.duration) : undefined;

const VALID_SCENARIOS = ["parked", "driving", "gnss-lost", "comm-lost", "anomaly", "occupant"];

if (!scenario || !VALID_SCENARIOS.includes(scenario)) {
  console.error(`Uso: node src/index.js --scenario=<nome> [--duration=<ms>]`);
  console.error(`Cenários: ${VALID_SCENARIOS.join(" | ")}`);
  process.exit(1);
}

const config = loadConfig();
const client = new SimulatorClient(config);

console.log(`[sim] Backend: ${config.backendUrl}`);
console.log(`[sim] Serial:  ${config.serial}`);
console.log(`[sim] Veículo: ${config.vehicleId}`);
console.log(`[sim] Cenário: ${scenario}`);
console.log("");

const opts = durationMs ? { durationMs } : {};

switch (scenario) {
  case "parked": {
    const { run } = await import("./scenarios/parked.js");
    await run(client, opts);
    break;
  }
  case "driving": {
    const { run } = await import("./scenarios/driving.js");
    await run(client, config.serial, opts);
    break;
  }
  case "gnss-lost": {
    const { run } = await import("./scenarios/gnss-lost.js");
    await run(client, config.serial, opts);
    break;
  }
  case "comm-lost": {
    const { run } = await import("./scenarios/comm-lost.js");
    await run(client, opts);
    break;
  }
  case "anomaly": {
    const { run } = await import("./scenarios/anomaly.js");
    await run(client, config.serial);
    break;
  }
  case "occupant": {
    const { run } = await import("./scenarios/occupant.js");
    await run(client, config.serial, {
      ...opts,
      ...(args["start-temp"] ? { startTemp: Number(args["start-temp"]) } : {}),
      ...(args.heat ? { heatPerStep: Number(args.heat) } : {}),
      ...(args.repeat ? { repeatMs: Number(args.repeat) } : {}),
      ...(args["no-clear"] ? { clear: false } : {}),
    });
    break;
  }
}

console.log("\n[sim] Simulação terminada.");
