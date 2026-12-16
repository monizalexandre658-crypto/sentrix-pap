// Cenário: perda de comunicação (sem rede / backend inacessível).
// Simula o comportamento do firmware: tenta enviar e recebe erro de rede.
// Não envia nada — apenas aguarda, imprimindo que a comunicação está interrompida.
// O watchdog real cria COMMUNICATION_LOST após 45 min sem contacto.

export async function run(_client, { durationMs = 15_000, checkIntervalMs = 5_000 } = {}) {
  console.log(`[comm-lost] Início — simulação de ${durationMs / 1000}s sem comunicação`);
  console.log("[comm-lost] Nenhum pedido enviado ao backend (dispositivo offline).");

  const end = Date.now() + durationMs;
  while (Date.now() < end) {
    const remaining = Math.ceil((end - Date.now()) / 1000);
    console.log(`[comm-lost] Offline há ${Math.floor((durationMs - (end - Date.now())) / 1000)}s — ${remaining}s restantes`);
    await sleep(checkIntervalMs);
  }

  console.log("[comm-lost] Concluído. Nota: o watchdog cria COMMUNICATION_LOST apenas após 45 min reais sem contacto.");
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
