import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "crypto";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest,
} from "./helpers.js";

const SUFFIX = "auth-" + Date.now();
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
  deviceSerial = `SX-AUTH-${SUFFIX}`.substring(0, 30);
  const device = await createTestDevice(vehicleId, deviceSerial);
  deviceId = device.id;
  token = await provisionDevice(deviceId);
});

after(async () => {
  await cleanupTestUser(EMAIL);
  await stopServer();
});

describe("Device Authentication", () => {
  test("TA1: no Authorization header → 401", async () => {
    const r = await httpRequest({ method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() } });
    assert.equal(r.status, 401);
  });

  test("TA2: invalid token → 401", async () => {
    const r = await httpRequest({ method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() },
      headers: { Authorization: "Bearer totally-invalid-token-xyz-123" } });
    assert.equal(r.status, 401);
  });

  test("TA3: deviceSerial in body != serial from token → 401", async () => {
    const r = await httpRequest({ method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial: "WRONG-SERIAL", deviceTimestamp: new Date().toISOString() },
      headers: { Authorization: `Bearer ${token}` } });
    assert.equal(r.status, 401);
  });

  test("TA-valid: valid token + matching serial → 204", async () => {
    const r = await httpRequest({ method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() },
      headers: { Authorization: `Bearer ${token}` } });
    assert.equal(r.status, 204, `Expected 204 but got ${r.status}: ${JSON.stringify(r.body)}`);
  });

  test("TA-REV1: old token rejected after rotation", async () => {
    // Rotate the token
    const newToken = randomBytes(32).toString("base64url");
    const newHash = createHash("sha256").update(newToken).digest("hex");
    await testPrisma.device.update({ where: { id: deviceId }, data: { tokenHash: newHash } });

    // Old token should be rejected
    const r1 = await httpRequest({ method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() },
      headers: { Authorization: `Bearer ${token}` } });
    assert.equal(r1.status, 401, "Old token should be rejected after rotation");

    // New token should work
    const r2 = await httpRequest({ method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() },
      headers: { Authorization: `Bearer ${newToken}` } });
    assert.equal(r2.status, 204, "New token should work after rotation");

    // Restore original token for subsequent tests
    const restoredHash = createHash("sha256").update(token).digest("hex");
    await testPrisma.device.update({ where: { id: deviceId }, data: { tokenHash: restoredHash } });
  });

  test("TA-revoked: revoked token → 401", async () => {
    // Revoke by setting tokenHash to null
    await testPrisma.device.update({ where: { id: deviceId }, data: { tokenHash: null } });

    const r = await httpRequest({ method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() },
      headers: { Authorization: `Bearer ${token}` } });
    assert.equal(r.status, 401, "Revoked token should return 401");

    // Restore
    const hash = createHash("sha256").update(token).digest("hex");
    await testPrisma.device.update({ where: { id: deviceId }, data: { tokenHash: hash } });
  });

  test("TA-isolation: device A cannot use device B serial", async () => {
    const user2 = await createTestUser(SUFFIX + "-b");
    const vehicle2 = await createTestVehicle(user2.id, SUFFIX + "-b");
    const serial2 = `SX-AUTH-B-${SUFFIX}`.substring(0, 30);
    const device2 = await createTestDevice(vehicle2.id, serial2);
    const token2 = await provisionDevice(device2.id);

    // Token of device2, but serial of device1 in body
    const r = await httpRequest({ method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
      body: { deviceSerial, deviceTimestamp: new Date().toISOString() },
      headers: { Authorization: `Bearer ${token2}` } });
    assert.equal(r.status, 401, "Device B cannot claim device A's serial");

    // Cleanup device2
    await testPrisma.device.delete({ where: { id: device2.id } });
    await testPrisma.vehicle.delete({ where: { id: vehicle2.id } });
    await testPrisma.user.delete({ where: { id: user2.id } });
  });
});
