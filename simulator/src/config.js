// Lê e valida as variáveis de ambiente do simulador.
// Falha imediatamente se alguma obrigatória estiver ausente.

export function loadConfig() {
  const token = process.env.SIMULATOR_TOKEN;
  const backendUrl = process.env.BACKEND_URL ?? "http://localhost:3000";
  const vehicleId = Number(process.env.VEHICLE_ID);
  const serial = process.env.SIMULATOR_SERIAL ?? "SIM-001";

  if (!token || token.trim() === "") {
    console.error("[config] SIMULATOR_TOKEN não definido. Execute primeiro o provisioning.");
    process.exit(1);
  }

  if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
    console.error("[config] VEHICLE_ID inválido ou não definido.");
    process.exit(1);
  }

  return { token, backendUrl, vehicleId, serial };
}
