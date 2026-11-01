import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";

const SUFFIX = "hb-" + Date.now();
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;

let baseUrl: string;
let deviceSerial: string;
let token: string;
let deviceId: number;

before(async () => {
  baseUrl = await startServer();
  const user = await createTestUser(SUFFIX);
  const vehicle = await createTestVehicle(user.id, SUFFIX);
  deviceSerial = `SX-HB-${SUFFIX}`.substring(0, 30);
  const device = await createTestDevice(vehicle.id, deviceSerial);
  deviceId = device.id;
  token = await provisionDevice(deviceId);
});

after(async () => {
  await cleanupTestUser(EMAIL);
  await stopServer();
});

describe("Heartbeat Endpoint", () => {
  test("TH1: valid heartbeat → 204", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date(Date.now() - 1000).toISOString() },
      headers: authHeader(token),
    });
    assert.equal(r.status, 204, `Expected 204, got ${r.status}: ${JSON.stringify(r.body)}`);
  });

  test("TH2: valid heartbeat updates lastContactAt", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date(Date.now() - 1000).toISOString() },
      headers: authHeader(token),
    });
    assert.equal(r.status, 204);
    const dev = await testPrisma.device.findUniqueOrThrow({ where: { id: deviceId } });
    assert.ok(dev.lastContactAt !== null, "lastContactAt must be set after heartbeat");
  });

  test("TH3: timestamp too old (>15min) → 422", async () => {
    const old = new Date(Date.now() - 16 * 60 * 1000).toISOString();
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: old },
      headers: authHeader(token),
    });
    assert.equal(r.status, 422, `Expected 422, got ${r.status}`);
    const rb = r.body as Record<string, unknown>;
    assert.equal(rb.code, "TIMESTAMP_TOO_OLD");
  });

  test("TH4: missing timestamp → 422", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial },
      headers: authHeader(token),
    });
    assert.equal(r.status, 422);
  });

  test("TH5: no auth → 401", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() },
    });
    assert.equal(r.status, 401);
  });

  test("TH6: discardedPositions accepted", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: {
        deviceSerial,
        deviceTimestamp: new Date(Date.now() - 1000).toISOString(),
        discardedPositions: 5,
      },
      headers: authHeader(token),
    });
    assert.equal(r.status, 204);
  });

  test("TH7: discardedPositions out of range → 422", async () => {
    const r = await httpRequest({
      method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: {
        deviceSerial,
        deviceTimestamp: new Date(Date.now() - 1000).toISOString(),
        discardedPositions: 1_000_001,
      },
      headers: authHeader(token),
    });
    assert.equal(r.status, 422);
  });
});
