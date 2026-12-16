// SOS ativo neste telemóvel: o botão SOS pulsa desde a confirmação até o dono o terminar.
// O servidor guarda o relatório de SOS, mas não um "estado" de SOS; por isso o estado fica aqui,
// por veículo, e acaba sozinho ao fim de SOS_MAX_MS para o botão não ficar a pulsar para sempre.

export const SOS_MAX_MS = 24 * 60 * 60 * 1000;

function key(vehicleId: number) {
  return `sentrix:sos-active:${vehicleId}`;
}

/** Hora (ms) em que o SOS foi confirmado, ou null se não houver SOS ativo. */
export function readSosActive(vehicleId: number, now = Date.now()): number | null {
  try {
    const raw = window.localStorage.getItem(key(vehicleId));
    const at = raw ? Number(raw) : NaN;
    if (!Number.isFinite(at) || at > now + 60_000 || now - at > SOS_MAX_MS) return null;
    return at;
  } catch {
    return null;
  }
}

export function markSosActive(vehicleId: number, at = Date.now()) {
  try {
    window.localStorage.setItem(key(vehicleId), String(at));
  } catch {
    // Sem armazenamento: o botão pulsa só enquanto a página estiver aberta.
  }
}

export function clearSosActive(vehicleId: number) {
  try {
    window.localStorage.removeItem(key(vehicleId));
  } catch {
    // nada a limpar
  }
}
