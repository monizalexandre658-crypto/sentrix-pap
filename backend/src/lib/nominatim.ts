// Nominatim (pesquisa do OpenStreetMap), partilhado por todo o backend: relatórios (locais de socorro mais
// próximos) e RouteGuard (moradas). A política de utilização exige identificação, no máximo 1 pedido por
// segundo no total, cache dos resultados e nenhuma pesquisa letra a letra.
// https://operations.osmfoundation.org/policies/nominatim/
export const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
export const NOMINATIM_USER_AGENT = "SentriX/1.0 (plataforma de seguranca automovel)";
const MIN_GAP_MS = 1_100;

let queue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

// Os pedidos saem um de cada vez, com o intervalo exigido, venham de onde vierem.
export function nominatimThrottled<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastRequestAt = Date.now();
    return work();
  });
  queue = run.catch(() => undefined);
  return run;
}
