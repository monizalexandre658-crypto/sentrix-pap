// Integration test helpers — sets up sentrix_test DB and Express app
import { config as dotenvConfig } from "dotenv";
import { resolve } from "path";
// Load .env.test (contains DATABASE_URL→sentrix_test, REDIS_URL, JWT_SECRET)
dotenvConfig({ path: resolve(process.cwd(), ".env.test"), override: true });
import { createHash, randomBytes } from "crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { getRedis } from "../../src/lib/redis.js";

// ── Build sentrix_test URL from current DATABASE_URL ─────────────────────────
// DATABASE_URL from .env may point to sentrix (prod) or sentrix_test.
// We ALWAYS redirect to sentrix_test for integration tests.
const rawUrl = process.env.DATABASE_URL;
if (!rawUrl) {
  console.error("ABORT: DATABASE_URL is not set.");
  process.exit(1);
}

let TEST_DB_URL: string;
try {
  const dbUrl = new URL(rawUrl);
  dbUrl.pathname = "/sentrix_test";
  TEST_DB_URL = dbUrl.toString();
  // Final safety check
  const testName = new URL(TEST_DB_URL).pathname.replace(/^\//, "");
  if (testName !== "sentrix_test") {
    console.error(`ABORT: Could not construct sentrix_test URL (got "${testName}").`);
    process.exit(1);
  }
} catch (e) {
  console.error("ABORT: Cannot parse DATABASE_URL:", e instanceof Error ? e.message : String(e));
  process.exit(1);
}

// Override so that all subsequent imports (prisma.ts etc.) use sentrix_test
process.env.DATABASE_URL = TEST_DB_URL;

export { TEST_DB_URL };

// ── Prisma client for sentrix_test ───────────────────────────────────────────
const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
export const testPrisma = new PrismaClient({ adapter });

// ── App server ────────────────────────────────────────────────────────────────
// Import app after setting DATABASE_URL so prisma.ts picks up the test URL
process.env.DATABASE_URL = TEST_DB_URL;

// We also need JWT_SECRET and REDIS_URL for app to load
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = "test-jwt-secret-for-integration-tests";

let _app: Express.Application | null = null;
let _server: Server | null = null;
let _baseUrl: string = "";

export async function getApp() {
  if (_app) return _app;
  const { default: app } = await import("../../src/app.js");
  _app = app;
  return app;
}

export async function startServer(): Promise<string> {
  if (_baseUrl) return _baseUrl;

  // Connect Redis (same pattern as server.ts) so rate limiters work
  const redis = getRedis();
  if (redis.status === "wait") {
    await redis.connect();
  }
  // Wait up to 3 s for Redis ready
  if (redis.status !== "ready") {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Redis not ready after 3s")), 3000);
      redis.once("ready", () => { clearTimeout(t); resolve(); });
      redis.once("error", (e) => { clearTimeout(t); reject(e); });
    });
  }

  const app = await getApp();
  return new Promise((resolve, reject) => {
    _server = createServer(app as any);
    _server.listen(0, "127.0.0.1", () => {
      const addr = _server!.address() as AddressInfo;
      _baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve(_baseUrl);
    });
    _server.once("error", reject);
  });
}

export async function stopServer(): Promise<void> {
  await new Promise<void>((resolve) => {
    if (!_server) { resolve(); return; }
    _server.close(() => resolve());
    _server = null;
    _baseUrl = "";
    _app = null;
  });
  // Disconnect Prisma and Redis so node:test process can exit cleanly
  await testPrisma.$disconnect().catch(() => {});
  try {
    const redis = getRedis();
    if (redis.status === "ready" || redis.status === "connect") {
      await redis.quit();
    }
  } catch { /* already disconnected */ }
}

// ── Test data helpers ──────────────────────────────────────────────────────────

export async function createTestUser(suffix: string) {
  return testPrisma.user.create({
    data: {
      name: `TestUser-${suffix}`,
      email: `test-${suffix}@sentrix-test.local`,
      passwordHash: "irrelevant-hash",
    },
  });
}

export async function createTestVehicle(userId: number, suffix: string) {
  // Build a unique plate ≤10 chars — remove non-alphanumeric chars and take
  // the LAST 8 chars so that suffixes like "…-b" differ from the base suffix.
  const key = suffix.replace(/\W/g, "").slice(-8).toUpperCase();
  return testPrisma.vehicle.create({
    data: {
      brand: "TestBrand",
      model: "TestModel",
      plate: `T${key}`.substring(0, 10),
      userId,
    },
  });
}

export async function createTestDevice(vehicleId: number, serial: string) {
  return testPrisma.device.create({
    data: { serial, vehicleId },
  });
}

export async function provisionDevice(deviceId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await testPrisma.device.update({
    where: { id: deviceId },
    data: { tokenHash },
  });
  return token;
}

export function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

// ── Cleanup helpers ───────────────────────────────────────────────────────────
// Delete only records created by tests (identified by suffix/serial patterns)

export async function cleanupTestDevice(serial: string) {
  const device = await testPrisma.device.findUnique({ where: { serial } });
  if (device) {
    await testPrisma.vehicleLocation.deleteMany({ where: { deviceId: device.id } });
    await testPrisma.device.delete({ where: { id: device.id } });
  }
}

export async function cleanupTestVehicle(vehicleId: number) {
  await testPrisma.vehicleEvent.deleteMany({ where: { vehicleId } });
  await testPrisma.vehicleLocation.deleteMany({ where: { vehicleId } });
  await testPrisma.vehicle.delete({ where: { id: vehicleId } });
}

export async function cleanupTestUser(email: string) {
  const user = await testPrisma.user.findUnique({ where: { email } });
  if (user) {
    const vehicles = await testPrisma.vehicle.findMany({ where: { userId: user.id } });
    for (const v of vehicles) {
      const device = await testPrisma.device.findUnique({ where: { vehicleId: v.id } });
      if (device) {
        await testPrisma.vehicleLocation.deleteMany({ where: { deviceId: device.id } });
        await testPrisma.device.delete({ where: { id: device.id } });
      }
      await testPrisma.vehicleEvent.deleteMany({ where: { vehicleId: v.id } });
      await testPrisma.vehicleLocation.deleteMany({ where: { vehicleId: v.id } });
      await testPrisma.vehicle.delete({ where: { id: v.id } });
    }
    await testPrisma.user.delete({ where: { id: user.id } });
  }
}

// ── HTTP helper ───────────────────────────────────────────────────────────────
export async function httpRequest(opts: {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  baseUrl?: string;
}): Promise<{ status: number; body: unknown; headers: Record<string, string> }> {
  const base = opts.baseUrl ?? _baseUrl;
  const url = base + opts.path;

  const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...opts.headers,
  };

  const response = await fetch(url, {
    method: opts.method,
    headers,
    body: bodyStr,
  });

  let responseBody: unknown;
  const ct = response.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    responseBody = await response.json();
  } else {
    responseBody = await response.text();
  }

  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((v, k) => { responseHeaders[k] = v; });

  return { status: response.status, body: responseBody, headers: responseHeaders };
}
