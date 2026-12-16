// Volta a cifrar os segredos dos telemóveis-chave com a chave atual (PHONE_KEY_ENC_KEY).
//
//   npx tsx scripts/rotate-phone-key-secrets.ts            simulação: só conta
//   npx tsx scripts/rotate-phone-key-secrets.ts --apply    grava
//
// Usa a base do DATABASE_URL do .env. Mostra só o nome da base e contagens, nunca segredos nem a chave.
// Recomendado: backend parado e cópia de segurança feita antes de --apply.
import "dotenv/config";
import { rotatePhoneKeySecrets } from "../src/services/phonekey/rotate-secrets.service";
import { prisma } from "../src/lib/prisma";

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  let db = "?";
  try { db = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "") || "?"; } catch { /* fica "?" */ }
  if (!process.env.PHONE_KEY_ENC_KEY) {
    console.error("PARADO: PHONE_KEY_ENC_KEY não está definida no .env (nada para onde recifrar).");
    process.exitCode = 1;
    return;
  }
  const r = await rotatePhoneKeySecrets({ apply });
  console.log(`Base: ${db}`);
  console.log(`Chave atual: ${r.mode === "env" ? "PHONE_KEY_ENC_KEY" : "derivada do JWT_SECRET"}`);
  console.log(`Telemóveis registados: ${r.total}; a recifrar: ${r.needing}`);
  if (apply) console.log(`Recifrados: ${r.updated}; alterados entretanto (não mexidos): ${r.skippedChanged}`);
  else console.log("Simulação: nada gravado. Para gravar, repita com --apply.");
}

main()
  .catch((err) => { console.error("ERRO:", err instanceof Error ? err.message : String(err)); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });
