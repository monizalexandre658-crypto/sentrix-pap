// Eventos arquivados neste aparelho: saem da lista à vista, mas o registo no servidor (a prova) fica intacto.
const MAX_ARCHIVED = 500;
const key = (vehicleId: number) => `sentrix_archived_events_${vehicleId}`;

export function readArchived(vehicleId: number): number[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key(vehicleId)) ?? "[]");
    return Array.isArray(list) ? list.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

/** Arquiva ou repõe um evento e devolve a lista nova. */
export function setArchived(vehicleId: number, eventId: number, archived: boolean): number[] {
  const rest = readArchived(vehicleId).filter((id) => id !== eventId);
  const next = archived ? [...rest, eventId].slice(-MAX_ARCHIVED) : rest;
  try {
    localStorage.setItem(key(vehicleId), JSON.stringify(next));
  } catch {
    // Sem armazenamento: vale só enquanto o painel estiver aberto.
  }
  return next;
}
