// Processo auxiliar do teste T-I6-01 (device-session.test.ts). Não é um ficheiro de teste.
//
// Simula um processo do servidor que fica bloqueado com uma transação aberta: abre um pedido
// normal (processEnvelope), e no momento em que já tem os bloqueios bloqueia o próprio event loop.
// Assim nem o limite do Prisma (um temporizador JavaScript) consegue terminar a transação;
// só o PostgreSQL a pode terminar, com idle_in_transaction_session_timeout.
//
// O URL da base de dados chega por variável de ambiente e nunca é impresso.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../src/generated/prisma/client.js";
import { openConnection, processEnvelope } from "../../../src/services/device-session/device-session.service.js";

async function main() {
  const url = process.env.SX_STUCK_DB_URL;
  if (!url || new URL(url).pathname !== "/sentrix_test") throw new Error("só corre contra a sentrix_test");
  const deviceId = Number(process.env.SX_STUCK_DEVICE);
  const signedBytes = Buffer.from(process.env.SX_STUCK_BYTES ?? "", "base64");
  const signature = Buffer.from(process.env.SX_STUCK_SIG ?? "", "base64");
  const freezeMs = Number(process.env.SX_STUCK_FREEZE_MS ?? "30000");

  const withName = new URL(url);
  withName.searchParams.set("application_name", "sx_stuck_request");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: withName.toString() }) });
  const conn = await openConnection(db, deviceId);
  const r = await processEnvelope(db, {
    deviceId, keyId: 1, signedBytes, signature, conn,
    hooks: {
      beforeCommit: async () => {
        const end = Date.now() + freezeMs;
        while (Date.now() < end) { /* processo bloqueado */ }
      },
    },
  });
  console.log(`RESULT ${JSON.stringify(r)}`);
  await db.$disconnect().catch(() => {});
}

main().then(() => process.exit(0), (e) => { console.log(`ERROR ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
