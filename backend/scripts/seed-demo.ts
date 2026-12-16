#!/usr/bin/env node
// Dados de demonstração em sentrix_test: conta, veículos simulados e um dispositivo livre.
// Uso: npx tsx scripts/seed-demo.ts   (repetir apaga e recria a conta de demonstração)
import { config as dotenvConfig } from "dotenv";
import { resolve } from "path";
import bcrypt from "bcrypt";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import {
  buildClaimPayload,
  generateClaimCode,
  hashClaimCode,
  normalizeClaimCode,
} from "../src/lib/claim-code";

dotenvConfig({ path: resolve(process.cwd(), ".env.test"), override: true });

const rawUrl = process.env.DATABASE_URL;
const dbName = rawUrl ? new URL(rawUrl).pathname.replace(/^\//, "") : "";
if (dbName !== "sentrix_test") {
  console.error(`ERRO: este script só corre em "sentrix_test" (recebido: "${dbName}").`);
  process.exit(1);
}

// Valores fictícios, válidos apenas na base de dados de teste.
const DEMO_EMAIL = "demo@sentrix-test.local";
const DEMO_PASSWORD = "SentrixDemo-2026";
const DEMO_PIN = "482910";
const FREE_SERIAL = "SIM-DEMO-LIVRE";
const LISBON = { latitude: 38.7223, longitude: -9.1393 };
const HOUR = 3_600_000;

async function main() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: rawUrl! }) });

  try {
    const existing = await prisma.user.findUnique({ where: { email: DEMO_EMAIL }, include: { vehicles: true } });
    if (existing) {
      const vehicleIds = existing.vehicles.map((vehicle) => vehicle.id);
      await prisma.device.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
      await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
      await prisma.auditLog.deleteMany({ where: { userId: existing.id } });
      await prisma.user.delete({ where: { id: existing.id } });
    }
    await prisma.device.deleteMany({ where: { serial: FREE_SERIAL } });

    const user = await prisma.user.create({
      data: {
        name: "Demonstração SentriX",
        email: DEMO_EMAIL,
        passwordHash: await bcrypt.hash(DEMO_PASSWORD, 10),
        emailVerified: true,
        pinHash: await bcrypt.hash(DEMO_PIN, 10),
      },
    });

    const now = Date.now();

    const recent = await prisma.vehicle.create({
      data: { brand: "Peugeot", model: "208", plate: "SIM-01-AA", color: "Azul", nickname: "Carro da família", year: 2021, userId: user.id },
    });
    const recentDevice = await prisma.device.create({
      data: { serial: "SIM-DEMO-001", vehicleId: recent.id, lastContactAt: new Date(now), lastGnssAt: new Date(now - 20_000) },
    });
    await prisma.vehicleLocation.create({
      data: {
        vehicleId: recent.id,
        deviceId: recentDevice.id,
        positionId: "demo-recent",
        deviceTimestamp: new Date(now - 20_000),
        receivedAt: new Date(now - 19_000),
        accuracy: 12,
        speed: 42,
        heading: 90,
        ...LISBON,
      },
    });

    const delayed = await prisma.vehicle.create({
      data: { brand: "Volvo", model: "FH16", plate: "SIM-02-BB", color: "Vermelho", userId: user.id },
    });
    const delayedDevice = await prisma.device.create({
      data: {
        serial: "SIM-DEMO-002",
        vehicleId: delayed.id,
        lastContactAt: new Date(now),
        lastGnssAt: new Date(now - 3 * HOUR),
        lastSyncAt: new Date(now),
      },
    });
    await prisma.vehicleLocation.create({
      data: {
        vehicleId: delayed.id,
        deviceId: delayedDevice.id,
        positionId: "demo-delayed",
        deviceTimestamp: new Date(now - 3 * HOUR),
        receivedAt: new Date(now - 30_000),
        latitude: 41.1579,
        longitude: -8.6291,
      },
    });

    const code = generateClaimCode();
    await prisma.device.create({
      data: {
        serial: FREE_SERIAL,
        claimCodeHash: hashClaimCode(normalizeClaimCode(code)!),
        claimCodeIssuedAt: new Date(now),
      },
    });

    console.log(`Base de dados: ${dbName}`);
    console.log(`Dispositivo livre: ${FREE_SERIAL}`);
    console.log(`Código: ${code}`);
    console.log(`Conteúdo QR: ${buildClaimPayload(FREE_SERIAL, code)}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("ERRO:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
