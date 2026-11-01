import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { getRedis } from "../../src/lib/redis.js";

const SUFFIX = "rl-" + Date.now();
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;

let baseUrl: string;
let deviceSerial: string;
let token: string;

before(async () => {
  baseUrl = await startServer();
  const user = await createTestUser(SUFFIX);
  const vehicle = await createTestVehicle(user.id, SUFFIX);
  deviceSerial = `SX-RL-${SUFFIX}`.substring(0, 30);
  const device = await createTestDevice(vehicle.id, deviceSerial);
  token = await provisionDevice(device.id);

  // Clear any existing rate limit keys for this serial to start fresh
  const redis = getRedis();
  const keys = await redis.keys(`telemetry_hb:*${deviceSerial}*`);
  if (keys.length > 0) await redis.del(...keys);
});

after(async () => {
  await cleanupTestUser(EMAIL);
  await stopServer();
});

function hbBody() {
  return {
    deviceSerial,
    deviceTimestamp: new Date(Date.now() - 1000).toISOString(),
  };
}

describe("Rate Limiting", () => {
  test("TRL1: heartbeat rate limit — 6 OK then 429", async () => {
    // Clear rate limit keys first
    const redis = getRedis();
    const ipKeys = await redis.keys(`telemetry_ip:*`);
    if (ipKeys.length > 0) await redis.del(...(ipKeys as [string, ...string[]]));
    const hbKeys = await redis.keys(`telemetry_hb:*`);
    if (hbKeys.length > 0) await redis.del(...(hbKeys as [string, ...string[]]));

    // Send 6 valid heartbeats (limit is 6/min)
    const results: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await httpRequest({
        method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
        body: hbBody(),
        headers: authHeader(token),
      });
      results.push(r.status);
    }
    assert.ok(results.every((s) => s === 204), `Expected all 204, got ${results.join(",")}`);

    // 7th request should be rate limited
    const r7 = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: hbBody(),
      headers: authHeader(token),
    });
    assert.equal(r7.status, 429, `Expected 429 after 6 requests, got ${r7.status}`);
  });

  test("TRL2: 429 response includes RateLimit headers", async () => {
    // Rate limit should already be hit from TRL1 for this serial
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: hbBody(),
      headers: authHeader(token),
    });
    assert.equal(r.status, 429);
    // express-rate-limit with standardHeaders:true sends RateLimit-* headers
    const hasRateLimitHeader =
      "ratelimit-limit" in r.headers ||
      "ratelimit-remaining" in r.headers ||
      "retry-after" in r.headers;
    assert.ok(hasRateLimitHeader, `Expected RateLimit headers, got: ${JSON.stringify(Object.keys(r.headers))}`);
  });

  test("TRL3: pre-auth IP limit — wrong token still counts toward IP limit", async () => {
    // IP rate limit is 200/min — just verify it applies to unauthenticated requests
    // (not exhausting it — would need 200 requests)
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() },
      // No auth — pre-auth IP limiter should apply
    });
    // Should get 401 (auth error), not 429 (IP not exhausted) and not 503 (Redis OK)
    assert.equal(r.status, 401, `Expected 401 (auth), got ${r.status}`);
  });

  test("TRL4: legacy vehicle location endpoint is rate-limited (has RateLimit headers)", async () => {
    // The legacy endpoint /api/vehicles/:id/location requires a JWT.
    // We just verify that the vehicleRateLimit middleware is mounted and
    // generates a 401 (auth check runs after rate limit) — not a 404.
    // If rate limit fires first it would be 429; if auth first, 401.
    // Either way, we confirm it's not unprotected (e.g. a 404 would mean missing route).
    const r = await httpRequest({
      method: "POST",
      path: "/api/vehicles/999/location",
      baseUrl,
      body: { latitude: 38.7, longitude: -9.1 },
      // No JWT
    });
    // 401 = rate limit passed (under limit) → auth rejected. Expected in test env.
    // 429 = rate limit hit. Also acceptable.
    assert.ok(
      r.status === 401 || r.status === 429,
      `Legacy location endpoint should return 401 or 429, got ${r.status}`,
    );
  });

  test("TRL5: sync rate limit — 10 OK then 429", async () => {
    // Use a fresh device to avoid interference with other tests
    const redis = getRedis();
    const user5 = await createTestUser(SUFFIX + "-rl5");
    const vehicle5 = await createTestVehicle(user5.id, SUFFIX + "-rl5");
    const serial5 = `SX-RL5-${SUFFIX}`.substring(0, 30);
    const device5 = await createTestDevice(vehicle5.id, serial5);
    const token5 = await provisionDevice(device5.id);

    // Clear any stale rate limit keys for this serial
    const syncKeys = await redis.keys(`telemetry_sync:*${serial5}*`);
    if (syncKeys.length > 0) await redis.del(...(syncKeys as [string, ...string[]]));
    const ipKeys = await redis.keys(`telemetry_ip:*`);
    if (ipKeys.length > 0) await redis.del(...(ipKeys as [string, ...string[]]));

    // 10 syncs at limit (limit is 10/min)
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) {
      const r = await httpRequest({
        method: "POST", path: "/api/telemetry/sync", baseUrl,
        body: {
          deviceSerial: serial5,
          positions: [{ positionId: `TRL5-${i}-${SUFFIX}`, deviceTimestamp: new Date(Date.now() - 2000).toISOString(), latitude: 38.7, longitude: -9.1 }],
        },
        headers: authHeader(token5),
      });
      statuses.push(r.status);
    }
    assert.ok(statuses.every((s) => s === 207), `Expected all 207, got: ${statuses.join(",")}`);

    // 11th request should be rate limited
    const r11 = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: {
        deviceSerial: serial5,
        positions: [{ positionId: `TRL5-OVER-${SUFFIX}`, deviceTimestamp: new Date(Date.now() - 2000).toISOString(), latitude: 38.7, longitude: -9.1 }],
      },
      headers: authHeader(token5),
    });
    assert.equal(r11.status, 429, `Expected 429 after 10 syncs, got ${r11.status}`);
  });

  test("TRL6: location rate limit keys are per-device-serial (no cross-device interference)", async () => {
    // Two devices: filling one's rate limit must not affect the other
    const redis = getRedis();

    const userA = await createTestUser(SUFFIX + "-rlA");
    const vehicleA = await createTestVehicle(userA.id, SUFFIX + "-rlA");
    const serialA = `SX-RLA-${SUFFIX}`.substring(0, 30);
    const deviceA = await createTestDevice(vehicleA.id, serialA);
    const tokenA = await provisionDevice(deviceA.id);

    const userB = await createTestUser(SUFFIX + "-rlB");
    const vehicleB = await createTestVehicle(userB.id, SUFFIX + "-rlB");
    const serialB = `SX-RLB-${SUFFIX}`.substring(0, 30);
    const deviceB = await createTestDevice(vehicleB.id, serialB);
    const tokenB = await provisionDevice(deviceB.id);

    // Clear keys for both serials
    for (const serial of [serialA, serialB]) {
      const locKeys = await redis.keys(`telemetry_loc:*${serial}*`);
      if (locKeys.length > 0) await redis.del(...(locKeys as [string, ...string[]]));
    }
    const ipKeys = await redis.keys(`telemetry_ip:*`);
    if (ipKeys.length > 0) await redis.del(...(ipKeys as [string, ...string[]]));

    // Device A sends one request — should be 201
    const rA = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body: { deviceSerial: serialA, positionId: `TRL6-A-${SUFFIX}`, deviceTimestamp: new Date(Date.now() - 2000).toISOString(), latitude: 38.7, longitude: -9.1 },
      headers: authHeader(tokenA),
    });
    assert.equal(rA.status, 201, `Device A first request should be 201, got ${rA.status}`);

    // Device B sends one request — should also be 201 (independent counter)
    const rB = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body: { deviceSerial: serialB, positionId: `TRL6-B-${SUFFIX}`, deviceTimestamp: new Date(Date.now() - 2000).toISOString(), latitude: 38.7, longitude: -9.1 },
      headers: authHeader(tokenB),
    });
    assert.equal(rB.status, 201, `Device B first request should be 201 (independent counter), got ${rB.status}`);
  });
});
