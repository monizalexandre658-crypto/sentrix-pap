// Cenário: veículo parado, ignição desligada.
// Envia apenas heartbeats periódicos. Nenhuma posição nem eventos de movimento.

export async function run(client, { durationMs = 60_000, intervalMs = 30_000 } = {}) {
  console.log(`[parked] Início — duração ${durationMs / 1000}s, heartbeat cada ${intervalMs / 1000}s`);
  const end = Date.now() + durationMs;

  while (Date.now() < end) {
    const res = await client.heartbeat();
    console.log(`[parked] heartbeat → ${res.status}`);
    if (res.status !== 204) console.log("         body:", res.body);
    await sleep(intervalMs);
  }

  console.log("[parked] Concluído.");
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
