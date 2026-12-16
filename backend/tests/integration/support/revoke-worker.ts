// Processo auxiliar do teste T-L8-01 (device-session.test.ts). Não é um ficheiro de teste.
//
// Cada processo tem a sua própria ligação ao PostgreSQL e o seu próprio emissor de eventos:
// duas revogações simultâneas vêm de dois processos Node independentes, como duas instâncias
// do servidor. Imprime o resultado e quantos eventos "revoked" este processo emitiu.
//
// O URL da base de dados chega por variável de ambiente e nunca é impresso.
import { EventEmitter } from "events";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../src/generated/prisma/client.js";
import { revokeDeviceKey } from "../../../src/services/device-session/device-session.service.js";

async function main() {
  const url = process.env.SX_REVOKE_DB_URL;
  if (!url || new URL(url).pathname !== "/sentrix_test") throw new Error("só corre contra a sentrix_test");
  const deviceId = Number(process.env.SX_REVOKE_DEVICE);
  const keyId = Number(process.env.SX_REVOKE_KEY ?? "1");

  const withName = new URL(url);
  withName.searchParams.set("application_name", process.env.SX_REVOKE_APP ?? "sx_revoke_worker");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: withName.toString() }) });
  const events = new EventEmitter();
  let emitted = 0;
  events.on("revoked", () => { emitted++; });
  await db.$queryRaw`SELECT 1`;               // ligação aberta antes do sinal de partida
  console.log("READY");
  await new Promise<void>((r) => process.stdin.once("data", () => r()));
  const r = await revokeDeviceKey(db, deviceId, keyId, { events });
  console.log(`RESULT ${JSON.stringify({ ...r, emitted })}`);
  await db.$disconnect().catch(() => {});
}

main().then(() => process.exit(0), (e) => { console.log(`ERROR ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
