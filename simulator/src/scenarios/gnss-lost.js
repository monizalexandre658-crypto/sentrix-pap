// Cenário: sinal GNSS perdido.
// Envia heartbeats sem posição; o watchdog cria GNSS_LOST após 60 min de inatividade.
// Este cenário envia o evento GNSS_LOST manualmente para testar o fluxo.

import { nextEventId, nextSequenceNumber } from "../identity.js";

export async function run(client, serial, { durationMs = 30_000, heartbeatIntervalMs = 10_000 } = {}) {
  console.log(`[gnss-lost] Início — duração ${durationMs / 1000}s, heartbeat cada ${heartbeatIntervalMs / 1000}s`);

  // Sinaliza perda de GNSS
  const lostId = nextEventId(serial);
  const lostRes = await client.syncEvents([{
    eventId:         lostId,
    type:            "GNSS_LOST",
    deviceTimestamp: new Date().toISOString(),
    sequenceNumber:  nextSequenceNumber(),
    metadata:        { source: "SIM-001", reason: "simulated" },
  }]);
  console.log(`[gnss-lost] GNSS_LOST (${lostId}) → ${lostRes.status}`, summarise(lostRes.body));

  // Heartbeats sem posição enquanto dura o cenário
  const end = Date.now() + durationMs;
  while (Date.now() < end) {
    const res = await client.heartbeat({ discardedPositions: 1 });
    console.log(`[gnss-lost] heartbeat → ${res.status}`);
    await sleep(heartbeatIntervalMs);
  }

  console.log("[gnss-lost] Concluído.");
}

function summarise(body) {
  if (!body) return "";
  if (body.results) return `inserted=${body.inserted} duplicate=${body.duplicate}`;
  if (body.message) return body.message;
  return "";
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
