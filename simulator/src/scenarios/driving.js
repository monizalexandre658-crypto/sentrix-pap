// Cenário: veículo em movimento com GNSS válido.
// Envia IGNITION_ON, posições incrementais e IGNITION_OFF no final.

import { nextPositionId, nextEventId, nextSequenceNumber } from "../identity.js";

// Ponto de partida: Lisboa (Praça do Comércio)
const START_LAT = 38.7072;
const START_LON = -9.1365;

export async function run(client, serial, { positions = 10, intervalMs = 2_000 } = {}) {
  console.log(`[driving] Início — ${positions} posições, intervalo ${intervalMs}ms`);

  // Ignição ligada
  const ignOnId = nextEventId(serial);
  const ignOnRes = await client.syncEvents([{
    eventId:         ignOnId,
    type:            "IGNITION_ON",
    deviceTimestamp: new Date().toISOString(),
    sequenceNumber:  nextSequenceNumber(),
    metadata:        { source: "SIM-001" },
  }]);
  console.log(`[driving] IGNITION_ON (${ignOnId}) → ${ignOnRes.status}`, summarise(ignOnRes.body));

  await sleep(500);

  // Posições incrementais (nordeste, ~10 m/posição)
  for (let i = 0; i < positions; i++) {
    const posId = nextPositionId(serial);
    const lat   = +(START_LAT + i * 0.0001).toFixed(6);
    const lon   = +(START_LON + i * 0.0001).toFixed(6);
    const res   = await client.location({
      positionId:  posId,
      latitude:    lat,
      longitude:   lon,
      accuracy:    4.5,
      speed:       30 + (i % 5),   // 30–34 km/h
      heading:     45,
      hdop:        1.1,
      satellites:  9,
    });
    console.log(`[driving] location [${i + 1}/${positions}] ${lat},${lon} → ${res.status}`, summarise(res.body));
    await sleep(intervalMs);
  }

  // Ignição desligada
  const ignOffId = nextEventId(serial);
  const ignOffRes = await client.syncEvents([{
    eventId:         ignOffId,
    type:            "IGNITION_OFF",
    deviceTimestamp: new Date().toISOString(),
    sequenceNumber:  nextSequenceNumber(),
    metadata:        { source: "SIM-001" },
  }]);
  console.log(`[driving] IGNITION_OFF (${ignOffId}) → ${ignOffRes.status}`, summarise(ignOffRes.body));

  console.log("[driving] Concluído.");
}

function summarise(body) {
  if (!body) return "";
  if (body.locationId) return `locationId=${body.locationId}`;
  if (body.results)    return `inserted=${body.inserted} duplicate=${body.duplicate}`;
  if (body.message)    return body.message;
  return "";
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
