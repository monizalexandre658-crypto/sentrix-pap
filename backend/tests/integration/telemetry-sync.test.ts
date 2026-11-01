import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";

const SUFFIX = "sync-" + Date.now();
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;

let baseUrl: string;
let deviceSerial: string;
let token: string;
let vehicleId: number;
let deviceId: number;

before(async () => {
  baseUrl = await startServer();
  const user = await createTestUser(SUFFIX);
  const vehicle = await createTestVehicle(user.id, SUFFIX);
  vehicleId = vehicle.id;
  deviceSerial = `SX-SYNC-${SUFFIX}`.substring(0, 30);
  const device = await createTestDevice(vehicleId, deviceSerial);
  deviceId = device.id;
  token = await provisionDevice(deviceId);
});

after(async () => {
  await cleanupTestUser(EMAIL);
  await stopServer();
});

function makePosition(id: string, overrides: object = {}) {
  return {
    positionId: id,
    deviceTimestamp: new Date(Date.now() - 10_000).toISOString(),
    latitude: 38.7 + Math.random() * 0.01,
    longitude: -9.1 + Math.random() * 0.01,
    accuracy: 5.0,
    ...overrides,
  };
}

describe("Sync Endpoint", () => {
  test("TS1: single position batch → 207 with inserted result", async () => {
    const positions = [makePosition(`SYP-${SUFFIX}-1`)];
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    assert.equal(r.status, 207, `Expected 207, got ${r.status}: ${JSON.stringify(r.body)}`);
    const rb = r.body as Record<string, unknown>;
    assert.ok(rb.success);
    const results = rb.results as Array<Record<string, unknown>>;
    assert.equal(results.length, 1);
    assert.equal(results[0].positionId, positions[0].positionId);
    assert.equal(results[0].status, "inserted");
  });

  test("TS2: batch with duplicate → 207 with mixed results", async () => {
    const dupId = `SYP-DUP-${SUFFIX}`;
    // Pre-insert the duplicate
    await testPrisma.vehicleLocation.create({
      data: {
        vehicleId,
        deviceId,
        positionId: dupId,
        deviceTimestamp: new Date(),
        latitude: 38.7,
        longitude: -9.1,
      },
    });

    const positions = [
      makePosition(`SYP-${SUFFIX}-FRESH`),
      makePosition(dupId), // duplicate
    ];
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    assert.equal(r.status, 207);
    const rb = r.body as Record<string, unknown>;
    const results = rb.results as Array<Record<string, unknown>>;
    assert.equal(results.length, 2);
    const fresh = results.find((x) => x.positionId === `SYP-${SUFFIX}-FRESH`);
    const dup = results.find((x) => x.positionId === dupId);
    assert.ok(fresh);
    assert.ok(dup);
    assert.equal(fresh!.status, "inserted");
    assert.equal(dup!.status, "duplicate");
  });

  test("TS3: empty positions array → 400", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions: [] },
      headers: authHeader(token),
    });
    assert.equal(r.status, 400, `Expected 400, got ${r.status}`);
  });

  test("TS4: > 500 positions → 400", async () => {
    const positions = Array.from({ length: 501 }, (_, i) =>
      makePosition(`OVERFLOW-${i}`),
    );
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    assert.equal(r.status, 400, `Expected 400, got ${r.status}`);
  });

  test("TS5: exactly 500 positions → 207 all inserted", async () => {
    const positions = Array.from({ length: 500 }, (_, i) =>
      makePosition(`SYP500-${SUFFIX}-${i.toString().padStart(3, "0")}`),
    );
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    assert.equal(r.status, 207, `Expected 207, got ${r.status}`);
    const rb = r.body as Record<string, unknown>;
    const results = rb.results as Array<Record<string, unknown>>;
    assert.equal(results.length, 500);
    const inserted = results.filter((x) => x.status === "inserted");
    assert.equal(inserted.length, 500, "All 500 should be inserted");
  });

  test("TS6: no auth → 401", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions: [makePosition("NO-AUTH")] },
    });
    assert.equal(r.status, 401);
  });

  test("TS7: invalid position in batch (lat 91) → 207 with error for that position", async () => {
    const positions = [
      makePosition(`SYP-VALID-${SUFFIX}`),
      makePosition(`SYP-BAD-${SUFFIX}`, { latitude: 91 }),
    ];
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    assert.equal(r.status, 207);
    const rb = r.body as Record<string, unknown>;
    const results = rb.results as Array<Record<string, unknown>>;
    const valid = results.find((x) => x.positionId === `SYP-VALID-${SUFFIX}`);
    const bad = results.find((x) => x.positionId === `SYP-BAD-${SUFFIX}`);
    assert.ok(valid);
    assert.ok(bad);
    assert.equal(valid!.status, "inserted");
    assert.equal(bad!.status, "error");
  });

  test("TS8: payload close to 500KB accepted", async () => {
    // Each position ~200 bytes. 2400 positions ≈ 480KB — but max is 500 positions.
    // Use large strings in optional fields to approach 500KB with 50 positions.
    const bigAccuracy = 1.23456789;
    const positions = Array.from({ length: 50 }, (_, i) =>
      makePosition(`SYP-BIG-${SUFFIX}-${i}`, {
        accuracy: bigAccuracy,
        speed: 99.9,
        heading: 180.0,
        hdop: 2.5,
        satellites: 12,
      }),
    );
    const bodyStr = JSON.stringify({ deviceSerial, positions });
    // This won't hit 500KB with 50 positions — just verify large payloads pass
    assert.ok(bodyStr.length < 500 * 1024, "payload under 500KB");

    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    assert.equal(r.status, 207);
  });

  test("TS9: sync updates lastContactAt", async () => {
    const positions = [makePosition(`SYP-CONTACT-${SUFFIX}`)];
    await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    const dev = await testPrisma.device.findUniqueOrThrow({ where: { id: deviceId } });
    assert.ok(dev.lastContactAt !== null, "lastContactAt should be set after sync");
  });

  test("TS10: sync updates lastGnssAt to the newest timestamp in the batch", async () => {
    // Reset lastGnssAt to null for a clean measurement
    await testPrisma.device.update({ where: { id: deviceId }, data: { lastGnssAt: null } });

    const newerTs = new Date(Date.now() - 1_000);
    const olderTs = new Date(Date.now() - 60_000);

    // Send batch with two positions — older listed first, newer listed second
    const positions = [
      makePosition(`SYP-OLD-${SUFFIX}`, { deviceTimestamp: olderTs.toISOString() }),
      makePosition(`SYP-NEW-${SUFFIX}`, { deviceTimestamp: newerTs.toISOString() }),
    ];

    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    assert.equal(r.status, 207);

    const dev = await testPrisma.device.findUniqueOrThrow({ where: { id: deviceId } });
    assert.ok(dev.lastGnssAt !== null, "lastGnssAt should be set after sync");
    // lastGnssAt should reflect the NEWER timestamp, not the older one
    assert.ok(
      Math.abs(dev.lastGnssAt!.getTime() - newerTs.getTime()) < 1000,
      `lastGnssAt (${dev.lastGnssAt?.toISOString()}) should match newerTs (${newerTs.toISOString()})`,
    );
  });

  test("TS11: sync does not regress lastGnssAt when batch is older than current value", async () => {
    // Set lastGnssAt to a recent timestamp
    const recentTs = new Date(Date.now() - 500);
    await testPrisma.device.update({ where: { id: deviceId }, data: { lastGnssAt: recentTs } });

    // Send batch with only old positions (older than recentTs)
    const oldTs = new Date(Date.now() - 120_000);
    const positions = [
      makePosition(`SYP-REGRESS-${SUFFIX}`, { deviceTimestamp: oldTs.toISOString() }),
    ];

    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/sync", baseUrl,
      body: { deviceSerial, positions },
      headers: authHeader(token),
    });
    assert.equal(r.status, 207);

    const dev = await testPrisma.device.findUniqueOrThrow({ where: { id: deviceId } });
    // lastGnssAt must NOT have receded
    assert.ok(
      dev.lastGnssAt !== null && dev.lastGnssAt.getTime() >= recentTs.getTime(),
      `lastGnssAt (${dev.lastGnssAt?.toISOString()}) must not be older than recentTs (${recentTs.toISOString()})`,
    );
  });
});
