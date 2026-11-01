/**
 * Concurrency audit test — Phase 2
 * C1: Same positionId sent in parallel — only one 201, others 409
 * C2: lastGnssAt never recedes (old timestamp after newer one)
 * C3: Recovery events not duplicated under concurrent requests
 */
import { config as dotenvConfig } from "dotenv";
import { resolve } from "path";
dotenvConfig({ path: resolve(__dirname, "../.env.test"), override: true });

const rawUrl = process.env.DATABASE_URL!;
const u = new URL(rawUrl);
if (u.pathname.replace("/", "") !== "sentrix_test") {
  throw new Error(`GUARD: DATABASE_URL points to '${u.pathname}', not sentrix_test!`);
}
process.env.DATABASE_URL = u.toString();
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { Pool } from "pg";
import { randomBytes, createHash } from "crypto";
import { getRedis } from "../src/lib/redis";
import { createServer } from "http";
import type { AddressInfo } from "net";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter } as any);

async function httpPost(url: string, body: object, token?: string): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  let parsed: any;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

let port: number;
let token: string;
let vehicleId: number;
let deviceId: number;
let deviceSerial: string;
let server: ReturnType<typeof createServer>;
const redis = getRedis();

async function setup() {
  if (redis.status === "wait") await redis.connect();
  await new Promise<void>(res => redis.status === "ready" ? res() : redis.once("ready", res));
  const { default: app } = await import("../src/app");
  server = createServer(app as any);
  await new Promise<void>(res => server.listen(0, "127.0.0.1", res));
  port = (server.address() as AddressInfo).port;

  const suffix = "concur-" + Date.now();
  const user = await prisma.user.create({
    data: { name: "Concur Test", email: `concur-${suffix}@test.local`, passwordHash: "x" },
  });
  const vehicle = await prisma.vehicle.create({
    data: { userId: user.id, brand: "TestBrand", model: "TestModel", plate: `CC${suffix.replace(/\W/g,"").slice(-6)}` },
  });
  vehicleId = vehicle.id;
  deviceSerial = `SX-CC-${suffix}`.substring(0, 30);
  const device = await prisma.device.create({
    data: { vehicleId: vehicle.id, serial: deviceSerial },
  });
  deviceId = device.id;

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  await prisma.device.update({ where: { id: device.id }, data: { tokenHash } });
  token = rawToken;
}

async function cleanup() {
  await prisma.vehicleEvent.deleteMany({ where: { vehicleId } });
  await prisma.vehicleLocation.deleteMany({ where: { deviceId } });
  await prisma.device.deleteMany({ where: { vehicleId } });
  await prisma.vehicle.delete({ where: { id: vehicleId } });
  server.close();
  await redis.quit();
  await prisma.$disconnect();
  await pool.end();
}

async function runTests() {
  let passed = 0;
  let failed = 0;

  function result(name: string, ok: boolean, detail?: string) {
    const label = ok ? "PASS ✓" : "FAIL ✗";
    console.log(`  ${label}  ${name}${detail ? ` — ${detail}` : ""}`);
    ok ? passed++ : failed++;
  }

  const baseUrl = `http://127.0.0.1:${port}`;

  // ─── C1: Same positionId sent in parallel ──────────────────────────────────
  console.log("\nC1: Same positionId sent in parallel (10 simultaneous)");
  const posId = `CONC-${Date.now()}`;
  const ts = new Date(Date.now() - 2000).toISOString();
  const body = { deviceSerial, positionId: posId, deviceTimestamp: ts, latitude: 38.7, longitude: -9.1 };

  const promises = Array.from({ length: 10 }, () =>
    httpPost(`${baseUrl}/api/telemetry/location`, body, token)
  );
  const responses = await Promise.all(promises);
  const statuses = responses.map(r => r.status);
  const count201 = statuses.filter(s => s === 201).length;
  const count409 = statuses.filter(s => s === 409).length;

  console.log(`  Statuses: ${statuses.sort().join(", ")}`);
  result("C1a: exactly one 201 (inserted)", count201 === 1, `got ${count201}`);
  result("C1b: all others 409 (duplicate)", count409 === 9, `got ${count409}`);

  const locationCount = await prisma.vehicleLocation.count({ where: { deviceId, positionId: posId } });
  result("C1c: exactly one DB row for positionId", locationCount === 1, `got ${locationCount}`);

  // ─── C2: lastGnssAt never recedes ──────────────────────────────────────────
  console.log("\nC2: lastGnssAt never recedes with old timestamps");
  const newerTs = new Date(Date.now() - 1000).toISOString();
  const olderTs = new Date(Date.now() - 60000).toISOString();

  await httpPost(`${baseUrl}/api/telemetry/location`, {
    deviceSerial, positionId: `TS-NEWER-${Date.now()}`, deviceTimestamp: newerTs, latitude: 38.7, longitude: -9.1,
  }, token);

  const deviceAfterNewer = await prisma.device.findUnique({ where: { id: deviceId } });
  const gnssAfterNewer = deviceAfterNewer?.lastGnssAt;

  await httpPost(`${baseUrl}/api/telemetry/location`, {
    deviceSerial, positionId: `TS-OLDER-${Date.now()}`, deviceTimestamp: olderTs, latitude: 38.7, longitude: -9.1,
  }, token);

  const deviceAfterOlder = await prisma.device.findUnique({ where: { id: deviceId } });
  const gnssAfterOlder = deviceAfterOlder?.lastGnssAt;

  result(
    "C2: lastGnssAt did not recede after old-timestamp position",
    gnssAfterNewer != null && gnssAfterOlder != null &&
    gnssAfterOlder!.getTime() >= gnssAfterNewer!.getTime(),
    `newer=${gnssAfterNewer?.toISOString()}, after_old=${gnssAfterOlder?.toISOString()}`
  );

  // ─── C3: Recovery events under concurrent requests ─────────────────────────
  console.log("\nC3: Recovery events not duplicated under concurrent requests");

  const suffix2 = "concur2-" + Date.now();
  const user2 = await prisma.user.create({
    data: { name: "Concur2", email: `concur2-${suffix2}@test.local`, passwordHash: "x" },
  });
  const vehicle2 = await prisma.vehicle.create({
    data: { userId: user2.id, brand: "TestBrand", model: "TestModel", plate: `C2${suffix2.replace(/\W/g,"").slice(-6)}` },
  });
  const serial2 = `SX-C2-${suffix2}`.substring(0, 30);
  const device2 = await prisma.device.create({
    data: { vehicleId: vehicle2.id, serial: serial2 },
  });
  const rawToken2 = randomBytes(32).toString("base64url");
  const tokenHash2 = createHash("sha256").update(rawToken2).digest("hex");
  await prisma.device.update({ where: { id: device2.id }, data: { tokenHash: tokenHash2 } });
  const token2 = rawToken2;

  // Insert a GNSS_LOST event before concurrent requests
  await prisma.vehicleEvent.create({ data: { vehicleId: vehicle2.id, type: "GNSS_LOST", source: "DEVICE" } });

  // Send 5 concurrent locations with different positionIds
  const concPromises = Array.from({ length: 5 }, (_, i) =>
    httpPost(`${baseUrl}/api/telemetry/location`, {
      deviceSerial: serial2,
      positionId: `CONC2-${i}-${Date.now()}`,
      deviceTimestamp: new Date(Date.now() - 2000 - i).toISOString(),
      latitude: 38.7, longitude: -9.1,
    }, token2)
  );
  const concResults = await Promise.all(concPromises);
  console.log(`  Location statuses: ${concResults.map(r => r.status).join(", ")}`);

  const recoveredCount = await prisma.vehicleEvent.count({
    where: { vehicleId: vehicle2.id, type: "GNSS_RECOVERED" },
  });

  console.log(`  GNSS_RECOVERED events created: ${recoveredCount}`);

  if (recoveredCount > 1) {
    console.log(`  ⚠  RACE CONDITION CONFIRMED: ${recoveredCount} duplicate GNSS_RECOVERED events`);
    result("C3: at most one GNSS_RECOVERED event", false, `got ${recoveredCount}`);
  } else {
    result("C3: at most one GNSS_RECOVERED event", true, `got ${recoveredCount}`);
  }

  // Cleanup
  await prisma.vehicleEvent.deleteMany({ where: { vehicleId: vehicle2.id } });
  await prisma.vehicleLocation.deleteMany({ where: { deviceId: device2.id } });
  await prisma.device.delete({ where: { id: device2.id } });
  await prisma.vehicle.delete({ where: { id: vehicle2.id } });
  await prisma.user.delete({ where: { id: user2.id } });

  console.log(`\n────────────────────────────────────`);
  console.log(`Concurrency audit: ${passed} passed, ${failed} failed`);
  return { passed, failed };
}

(async () => {
  try {
    await setup();
    const { failed } = await runTests();
    await cleanup();
    process.exit(failed > 0 ? 1 : 0);
  } catch (err) {
    console.error("Fatal error:", err);
    try { server?.close(); await redis.quit(); await prisma.$disconnect(); await pool.end(); } catch {}
    process.exit(1);
  }
})();
