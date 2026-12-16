// Gerador de IDs compatível com o firmware ESP32.
// Formato: {serial}-{bootHex:08X}-{seqHex:08X}
// Regex aceite pelo backend: /^[^\s]{1,128}$/

let bootCounter = Date.now() & 0xFFFFFFFF; // simula boot counter único por arranque
let globalSeq = 0;

export function nextPositionId(serial) {
  const bootHex = bootCounter.toString(16).padStart(8, "0").toUpperCase();
  const seqHex  = (globalSeq++).toString(16).padStart(8, "0").toUpperCase();
  return `${serial}-${bootHex}-${seqHex}`;
}

export function nextEventId(serial) {
  const bootHex = bootCounter.toString(16).padStart(8, "0").toUpperCase();
  const seqHex  = (globalSeq++).toString(16).padStart(8, "0").toUpperCase();
  return `${serial}-${bootHex}-${seqHex}`;
}

export function nextSequenceNumber() {
  return globalSeq;
}
