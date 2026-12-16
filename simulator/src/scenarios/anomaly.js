// Cenário: anomalia — envia coordenadas inválidas e evento TAMPER_DETECTED.
// Testa a validação do backend (deve rejeitar coords fora de [-90,90]/[-180,180]).

import { nextPositionId, nextEventId, nextSequenceNumber } from "../identity.js";

export async function run(client, serial) {
  console.log("[anomaly] Início — envio de dados anómalos");

  // 1. Coordenadas fora de bounds (deve receber 422/400)
  const invalidCases = [
    { latitude: 999,   longitude: -9.1365, label: "lat=999 (inválida)" },
    { latitude: 38.74, longitude: 999,     label: "lng=999 (inválida)" },
    { latitude: 38.74, longitude: -9.1365, speed: 999, label: "speed=999 km/h (inválida)" },
  ];

  for (const c of invalidCases) {
    const posId = nextPositionId(serial);
    const res = await client.location({
      positionId: posId,
      latitude:   c.latitude,
      longitude:  c.longitude,
      speed:      c.speed,
      accuracy:   5,
      heading:    0,
      hdop:       1.2,
      satellites: 8,
    });
    const expected = res.status >= 400 && res.status < 500 ? "✓ rejeitado" : "✗ aceite (inesperado)";
    console.log(`[anomaly] ${c.label} → HTTP ${res.status} ${expected}`);
  }

  // 2. TAMPER_DETECTED
  const tamperId = nextEventId(serial);
  const tamperRes = await client.syncEvents([{
    eventId:         tamperId,
    type:            "TAMPER_DETECTED",
    deviceTimestamp: new Date().toISOString(),
    sequenceNumber:  nextSequenceNumber(),
    metadata:        { source: "SIM-001", trigger: "accelerometer_spike" },
  }]);
  console.log(`[anomaly] TAMPER_DETECTED (${tamperId}) → ${tamperRes.status}`, summarise(tamperRes.body));

  // 3. BATTERY_LOW
  const battId = nextEventId(serial);
  const battRes = await client.syncEvents([{
    eventId:         battId,
    type:            "BATTERY_LOW",
    deviceTimestamp: new Date().toISOString(),
    sequenceNumber:  nextSequenceNumber(),
    metadata:        { source: "SIM-001", voltage: "3.1V" },
  }]);
  console.log(`[anomaly] BATTERY_LOW (${battId}) → ${battRes.status}`, summarise(battRes.body));

  console.log("[anomaly] Concluído.");
}

function summarise(body) {
  if (!body) return "";
  if (body.results) return `inserted=${body.inserted} duplicate=${body.duplicate}`;
  if (body.message) return body.message;
  if (body.error)   return body.error;
  return "";
}
