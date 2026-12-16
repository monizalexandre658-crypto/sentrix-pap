#!/usr/bin/env node
// Emite o código secreto de associação de um dispositivo. Por omissão só escreve em sentrix_test;
// escrever na base principal exige --target sentrix.
// Uso: npx tsx scripts/issue-claim-code.ts --serial SX-0001 [--target sentrix] [--create] [--expires-days 30] [--revoke]
import { config as dotenvConfig } from "dotenv";
import { resolve } from "path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import {
  SERIAL_REGEX,
  buildClaimPayload,
  generateClaimCode,
  hashClaimCode,
  normalizeClaimCode,
} from "../src/lib/claim-code";

const args = process.argv.slice(2);
const getArg = (flag: string) => {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
};

const TARGETS: Record<string, { envFile: string; database: string }> = {
  test: { envFile: ".env.test", database: "sentrix_test" },
  sentrix: { envFile: ".env", database: "sentrix" },
};

const target = TARGETS[getArg("--target") ?? "test"];
if (!target) {
  console.error('ERRO: --target só aceita "test" ou "sentrix".');
  process.exit(1);
}

dotenvConfig({ path: resolve(process.cwd(), target.envFile), override: true, quiet: true });

const rawUrl = process.env.DATABASE_URL;
if (!rawUrl) {
  console.error(`ERRO: DATABASE_URL não definida em ${target.envFile}.`);
  process.exit(1);
}

const dbName = new URL(rawUrl).pathname.replace(/^\//, "");
if (dbName !== target.database) {
  console.error(`ERRO: esperada a base "${target.database}", mas ${target.envFile} aponta para "${dbName}".`);
  process.exit(1);
}

const serial = getArg("--serial")?.trim().toUpperCase();
const expiresDays = getArg("--expires-days");
const create = args.includes("--create");
const revoke = args.includes("--revoke");

if (!serial || !SERIAL_REGEX.test(serial)) {
  console.error("Uso: npx tsx scripts/issue-claim-code.ts --serial <serial> [--create] [--expires-days N] [--revoke]");
  process.exit(1);
}

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: rawUrl! }) });

  try {
    let device = await prisma.device.findUnique({ where: { serial: serial! } });

    if (!device && create) {
      device = await prisma.device.create({ data: { serial: serial! } });
    }
    if (!device) {
      console.error(`ERRO: dispositivo "${serial}" não encontrado. Use --create para o criar.`);
      process.exit(1);
    }

    if (revoke) {
      await prisma.device.update({
        where: { id: device.id },
        data: { claimCodeHash: null, claimCodeIssuedAt: null, claimCodeExpiresAt: null, claimCodeUsedAt: null },
      });
      console.log(`Código de associação de "${serial}" revogado em ${dbName}.`);
      return;
    }

    if (device.vehicleId !== null) {
      console.error(`ERRO: "${serial}" já está associado ao veículo ${device.vehicleId}.`);
      process.exit(1);
    }

    const code = generateClaimCode();
    const now = new Date();
    const days = expiresDays === undefined ? null : Number(expiresDays);
    if (days !== null && (!Number.isInteger(days) || days <= 0)) {
      console.error("ERRO: --expires-days tem de ser um inteiro positivo.");
      process.exit(1);
    }

    // Substituir o código invalida qualquer código anterior deste dispositivo.
    await prisma.device.update({
      where: { id: device.id },
      data: {
        claimCodeHash: hashClaimCode(normalizeClaimCode(code)!),
        claimCodeIssuedAt: now,
        claimCodeExpiresAt: days === null ? null : new Date(now.getTime() + days * 86_400_000),
        claimCodeUsedAt: null,
      },
    });

    console.log(`\nBase de dados: ${dbName}`);
    console.log(`Dispositivo:   ${serial}`);
    console.log(`Código:        ${code}`);
    console.log(`Conteúdo QR:   ${buildClaimPayload(serial!, code)}`);
    console.log("\nGuarde agora: só o hash fica na base de dados e o código não volta a ser mostrado.\n");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("ERRO:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
