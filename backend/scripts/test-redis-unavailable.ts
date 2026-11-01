/**
 * Tests rate limiting behavior when Redis is unavailable.
 * Uses an invalid REDIS_URL in an isolated process — never stops Memurai.
 * Expected: fail-closed → 503 Service Unavailable
 */
import { config as dotenvConfig } from "dotenv";
import { resolve } from "path";
dotenvConfig({ path: resolve(__dirname, "../.env.test"), override: true });

// Override REDIS_URL to point to a non-existent Redis port
process.env.REDIS_URL = "redis://127.0.0.1:6399"; // nothing listening on 6399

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
let server: ReturnType<typeof createServer>;

async function setup() {
  // Import redis AFTER overriding REDIS_URL — it uses lazyConnect so won't throw yet
  const { getRedis } = await import("../src/lib/redis");
  const redis = getRedis();
  // Attempt connect but don't await — it will fail, which is intentional
  // We just need to confirm the app starts and the rate limiter fails closed
  redis.connect().catch(() => {
    // Expected: connection refused to 6399
    console.log("  [Expected] Redis connect failed — running in fail-closed mode");
  });

  const { default: app } = await import("../src/app");
  server = createServer(app as any);
  await new Promise<void>(res => server.listen(0, "127.0.0.1", res));
  port = (server.address() as AddressInfo).port;
  console.log(`Server on port ${port} (Redis pointing to unavailable 6399)`);
}

async function cleanup() {
  server.close();
  await prisma.$disconnect();
  await pool.end();
}

async function runTests() {
  let passed = 0;
  let failed = 0;

  function result(name: string, ok: boolean, detail?: string) {
    console.log(`  ${ok ? "PASS ✓" : "FAIL ✗"}  ${name}${detail ? ` — ${detail}` : ""}`);
    ok ? passed++ : failed++;
  }

  const baseUrl = `http://127.0.0.1:${port}`;

  // Wait briefly for the Redis connection attempt to fail
  await new Promise(res => setTimeout(res, 500));

  // ─── R1: IP rate limiter fails closed → 503 ────────────────────────────────
  console.log("\nR1: Request to /heartbeat with Redis unavailable → fail-closed 503");
  const r1 = await httpPost(`${baseUrl}/api/telemetry/heartbeat`, {
    deviceSerial: "SX-TEST",
    deviceTimestamp: new Date(Date.now() - 1000).toISOString(),
  }, "Bearer sometoken");

  console.log(`  Status: ${r1.status}, body: ${JSON.stringify(r1.body).slice(0, 100)}`);
  result(
    "R1: fails-closed with 503 when Redis unavailable",
    r1.status === 503,
    `got ${r1.status}`
  );

  // ─── R2: 503 body does not reveal internal info ────────────────────────────
  console.log("\nR2: 503 body must not reveal Redis/internal details");
  const bodyStr = JSON.stringify(r1.body);
  const hasLeak = /redis|ioredis|127\.0\.0\.1|6379|6399|ECONNREFUSED|stack/i.test(bodyStr);
  result("R2: 503 body has no internal info leak", !hasLeak, bodyStr.slice(0, 200));

  // ─── R3: /location also fails closed ──────────────────────────────────────
  console.log("\nR3: Request to /location with Redis unavailable → fail-closed 503");
  const r3 = await httpPost(`${baseUrl}/api/telemetry/location`, {
    deviceSerial: "SX-TEST",
    positionId: "POS-1",
    deviceTimestamp: new Date(Date.now() - 1000).toISOString(),
    latitude: 38.7,
    longitude: -9.1,
  }, "Bearer sometoken");

  console.log(`  Status: ${r3.status}`);
  result("R3: /location fails-closed with 503 when Redis unavailable", r3.status === 503, `got ${r3.status}`);

  // ─── R4: /sync also fails closed ──────────────────────────────────────────
  console.log("\nR4: Request to /sync with Redis unavailable → fail-closed 503");
  const r4 = await httpPost(`${baseUrl}/api/telemetry/sync`, {
    deviceSerial: "SX-TEST",
    positions: [{ positionId: "P1", deviceTimestamp: new Date(Date.now() - 1000).toISOString(), latitude: 38.7, longitude: -9.1 }],
  }, "Bearer sometoken");

  console.log(`  Status: ${r4.status}`);
  result("R4: /sync fails-closed with 503 when Redis unavailable", r4.status === 503, `got ${r4.status}`);

  console.log(`\n────────────────────────────────────`);
  console.log(`Redis unavailability audit: ${passed} passed, ${failed} failed`);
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
    try { server?.close(); await prisma.$disconnect(); await pool.end(); } catch {}
    process.exit(1);
  }
})();
