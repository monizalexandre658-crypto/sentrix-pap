// Cenário: "Ninguém fica para trás" — alguém ficou no carro estacionado e o habitáculo aquece.
// Faz o que o firmware faz (lib/sxsense/sxs_occupant): OCCUPANT_LEFT_BEHIND ao detetar, repetições (repeat=true) com
// a temperatura e, no fim, OCCUPANT_CLEARED com reason OWNER_RETURNED. Os minutos da escada (2 min guardiões,
// 5 min emergência) contam no servidor; com --duration=360000 vê-se a escada completa.
// Opções: --start-temp=27 --heat=0.6 (°C por repetição) --repeat=30000 (ms) --no-clear

import { nextEventId, nextSequenceNumber } from "../identity.js";

export async function run(client, serial, { durationMs = 150_000, repeatMs = 30_000, startTemp = 27, heatPerStep = 0.6, clear = true } = {}) {
  console.log(`[occupant] Início — ${durationMs / 1000}s, temperatura inicial ${startTemp} °C, +${heatPerStep} °C a cada ${repeatMs / 1000}s`);
  let temp = startTemp;
  const send = async (type, metadata) => {
    const id = nextEventId(serial);
    const res = await client.syncEvents([{
      eventId: id, type, deviceTimestamp: new Date().toISOString(), sequenceNumber: nextSequenceNumber(), metadata,
    }]);
    console.log(`[occupant] ${type} ${JSON.stringify(metadata)} → ${res.status}`);
  };

  await send("OCCUPANT_LEFT_BEHIND", { source: "SIM", trigger: "PHONE_AWAY", presenceSec: 15, tempC: round(temp) });
  const end = Date.now() + durationMs;
  while (Date.now() + repeatMs < end) {
    await sleep(repeatMs);
    temp += heatPerStep;
    await send("OCCUPANT_LEFT_BEHIND", { source: "SIM", trigger: "PHONE_AWAY", tempC: round(temp), repeat: true });
  }
  if (clear) {
    await sleep(Math.max(0, end - Date.now()));
    await send("OCCUPANT_CLEARED", { source: "SIM", reason: "OWNER_RETURNED" });
  }
  console.log("[occupant] Concluído.");
}

const round = (t) => Math.round(t * 10) / 10;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
