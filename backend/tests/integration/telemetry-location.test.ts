import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";

const SUFFIX = "loc-" + Date.now();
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
  deviceSerial = `SX-LOC-${SUFFIX}`.substring(0, 30);
  const device = await createTestDevice(vehicleId, deviceSerial);
  deviceId = device.id;
  token = await provisionDevice(deviceId);
});

after(async () => {
  await cleanupTestUser(EMAIL);
  await stopServer();
});

function validLocationBody(overrides: object = {}) {
  return {
    deviceSerial,
    positionId: `POS-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    deviceTimestamp: new Date(Date.now() - 5000).toISOString(),
    latitude: 38.7169,
    longitude: -9.1399,
    accuracy: 5.0,
    speed: 30.5,
    heading: 90.0,
    ...overrides,
  };
}

describe("Location Endpoint", () => {
  test("TL1: valid location → 201 with inserted record", async () => {
    const body = validLocationBody();
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body, headers: authHeader(token),
    });
    assert.equal(r.status, 201, `Expected 201, got ${r.status}: ${JSON.stringify(r.body)}`);
    const rb = r.body as Record<string, unknown>;
    assert.ok(rb.success, "success must be true");
    assert.ok(typeof rb.locationId === "number", "locationId must be a number");

    // Verify DB record
    const loc = await testPrisma.vehicleLocation.findFirst({
      where: { vehicleId, positionId: body.positionId },
    });
    assert.ok(loc, "Location should be in DB");
    assert.equal(loc.deviceId, deviceId);
    assert.equal(loc.latitude, 38.7169);
  });

  test("TL2: duplicate positionId → 409", async () => {
    const body = validLocationBody({ positionId: `DEDUP-${SUFFIX}` });
    // First insert
    const r1 = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body, headers: authHeader(token),
    });
    assert.equal(r1.status, 201);

    // Same positionId again → 409
    const r2 = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body, headers: authHeader(token),
    });
    assert.equal(r2.status, 409, `Expected 409, got ${r2.status}`);
    const rb = r2.body as Record<string, unknown>;
    assert.equal(rb.code, "DUPLICATE_POSITION");
  });

  test("TL3: missing required field (latitude) → 422", async () => {
    const body = validLocationBody({ latitude: undefined });
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body, headers: authHeader(token),
    });
    assert.equal(r.status, 422, `Expected 422, got ${r.status}`);
  });

  test("TL4: latitude out of range (91) → 422", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body: validLocationBody({ latitude: 91 }),
      headers: authHeader(token),
    });
    assert.equal(r.status, 422);
  });

  test("TL5: timestamp older than 72h → 422 TIMESTAMP_TOO_OLD", async () => {
    const old = new Date(Date.now() - 73 * 3600 * 1000).toISOString();
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body: validLocationBody({ deviceTimestamp: old }),
      headers: authHeader(token),
    });
    assert.equal(r.status, 422);
    const rb = r.body as Record<string, unknown>;
    assert.equal(rb.code, "TIMESTAMP_TOO_OLD");
  });

  test("TL6: no auth → 401", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body: validLocationBody(),
    });
    assert.equal(r.status, 401);
  });

  test("TL7: location updates lastContactAt on device", async () => {
    const before = await testPrisma.device.findUniqueOrThrow({ where: { id: deviceId } });
    const body = validLocationBody();
    await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body, headers: authHeader(token),
    });
    const after = await testPrisma.device.findUniqueOrThrow({ where: { id: deviceId } });
    assert.ok(
      after.lastContactAt !== null,
      "lastContactAt should be set after location",
    );
    if (before.lastContactAt) {
      assert.ok(
        after.lastContactAt! >= before.lastContactAt,
        "lastContactAt should not recede",
      );
    }
  });

  test("TL8: location updates lastGnssAt on device", async () => {
    const body = validLocationBody();
    await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body, headers: authHeader(token),
    });
    const dev = await testPrisma.device.findUniqueOrThrow({ where: { id: deviceId } });
    assert.ok(dev.lastGnssAt !== null, "lastGnssAt should be set after location");
  });

  test("TL9: optional fields stored correctly", async () => {
    const body = validLocationBody({ hdop: 1.2, satellites: 9 });
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body, headers: authHeader(token),
    });
    assert.equal(r.status, 201);
    const rb = r.body as Record<string, unknown>;
    const loc = await testPrisma.vehicleLocation.findFirst({
      where: { id: rb.locationId as number },
    });
    assert.ok(loc);
    assert.equal(loc!.hdop, 1.2);
    assert.equal(loc!.satellites, 9);
  });
});
