// Outra instância da API, num processo separado, para testar o Redis partilhado entre instâncias e o reinício.
// Usa sentrix_test e o mesmo Redis (helpers.ts), sem workers de email nem watchdog, e sem limpar chaves.
// Escreve "READY <url>" quando está pronta e corre até ser terminada.
import { startServer } from "../helpers.js";

void (async () => {
  const url = await startServer({ clearRedis: false });
  console.log(`READY ${url}`);
  setInterval(() => {}, 1 << 30);
})().catch((error) => {
  console.error("ERRO na instância de teste:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
