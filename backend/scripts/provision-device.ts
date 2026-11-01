#!/usr/bin/env node
// Device provisioning script — run with: npx tsx scripts/provision-device.ts --serial SX-0001 --vehicleId 1
// ONLY runs against sentrix_test. For production, a separate authorisation is required.
import "dotenv/config";
import { createHash, randomBytes } from "crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import * as readline from "readline";

// ── Guard: only runs against sentrix_test ─────────────────────────────────────
const rawUrl = process.env.DATABASE_URL;
if (!rawUrl) {
  console.error("ERROR: DATABASE_URL is not set.");
  process.exit(1);
}

let dbName: string;
let dbHost: string;
try {
  const u = new URL(rawUrl);
  dbName = u.pathname.replace(/^\//, "");
  dbHost = u.hostname;
} catch {
  console.error("ERROR: Cannot parse DATABASE_URL.");
  process.exit(1);
}

if (dbName !== "sentrix_test") {
  console.error(`ERROR: This script only runs against "sentrix_test".`);
  console.error(`       DATABASE_URL points to "${dbName}" on "${dbHost}".`);
  console.error(`       Switch to the test database before continuing.`);
  process.exit(1);
}

// ── Arguments ─────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);

function getArg(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

const serial = getArg("--serial");
const vehicleIdStr = getArg("--vehicleId");
const rotate = args.includes("--rotate");

if (!serial || !vehicleIdStr) {
  console.error("Usage: npx tsx scripts/provision-device.ts --serial <serial> --vehicleId <id> [--rotate]");
  process.exit(1);
}

const vehicleId = parseInt(vehicleIdStr, 10);
if (!Number.isInteger(vehicleId) || vehicleId <= 0) {
  console.error("ERROR: --vehicleId must be a positive integer.");
  process.exit(1);
}

// ── Interactive confirmation ───────────────────────────────────────────────────
async function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question + " (yes/no): ", (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === "yes");
    });
  });
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n[SentriX Provisioning] Database: "${dbName}" on "${dbHost}"`);
  console.log(`Action: ${rotate ? "ROTATE token for" : "PROVISION"} device "${serial}" → vehicle ${vehicleId}`);

  const adapter = new PrismaPg({ connectionString: rawUrl! });
  const prisma = new PrismaClient({ adapter });

  try {
    // Verify device exists
    const device = await prisma.device.findUnique({
      where: { serial },
      select: { id: true, serial: true, vehicleId: true, tokenHash: true },
    });

    if (!device) {
      console.error(`ERROR: Device with serial "${serial}" not found.`);
      process.exit(1);
    }

    if (device.vehicleId !== vehicleId) {
      console.error(`ERROR: Device "${serial}" is associated with vehicle ${device.vehicleId}, not ${vehicleId}.`);
      process.exit(1);
    }

    if (device.tokenHash && !rotate) {
      console.error(`ERROR: Device "${serial}" already has a token. Use --rotate to replace it.`);
      process.exit(1);
    }

    const action = device.tokenHash ? "ROTATE token" : "PROVISION (set initial token)";
    console.log(`\nDevice found: id=${device.id}, serial=${device.serial}, vehicleId=${device.vehicleId}`);
    console.log(`Operation: ${action}`);

    const ok = await confirm(`\nProceed with ${action} for device "${serial}"?`);
    if (!ok) {
      console.log("Aborted.");
      process.exit(0);
    }

    // Generate token: 32 random bytes, base64url encoded
    const tokenBytes = randomBytes(32);
    const token = tokenBytes.toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");

    await prisma.device.update({
      where: { id: device.id },
      data: { tokenHash },
    });

    console.log("\n╔══════════════════════════════════════════════════════════════╗");
    console.log("║  DEVICE TOKEN — COPY NOW, WILL NOT BE SHOWN AGAIN           ║");
    console.log("╠══════════════════════════════════════════════════════════════╣");
    console.log("║  Device:", device.serial.padEnd(53), "║");
    console.log("║  Token:", token.substring(0, 55).padEnd(54), "║");
    if (token.length > 55) {
      console.log("║        ", token.substring(55).padEnd(54), "║");
    }
    console.log("╚══════════════════════════════════════════════════════════════╝");
    console.log("\nWARNING: Clear your terminal history after copying the token.");
    console.log("         The token is not stored in plain text anywhere.\n");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
