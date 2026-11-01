import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { VehicleTrustService } from "../../src/services/trust/vehicle-trust.service.js";

const SUFFIX = "evt-" + Date.now();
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
  deviceSerial = `SX-EVT-${SUFFIX}`.substring(0, 30);
  const device = await createTestDevice(vehicleId, deviceSerial);
  deviceId = device.id;
  token = await provisionDevice(deviceId);
});

after(async () => {
  await cleanupTestUser(EMAIL);
  await stopServer();
});

async function sendLocation(positionId: string) {
  return httpRequest({
    method: "POST", path: "/api/telemetry/location", baseUrl,
    body: {
      deviceSerial,
      positionId,
      deviceTimestamp: new Date(Date.now() - 2000).toISOString(),
      latitude: 38.72,
      longitude: -9.14,
    },
    headers: authHeader(token),
  });
}

async function sendHeartbeat() {
  return httpRequest({
    method: "POST", path: "/api/telemetry/heartbeat", baseUrl,
    body: {
      deviceSerial,
      deviceTimestamp: new Date(Date.now() - 1000).toISOString(),
    },
    headers: authHeader(token),
  });
}

describe("Recovery Events", () => {
  test("TE1: GNSS_RECOVERED generated after GNSS_LOST when location arrives", async () => {
    // Insert a GNSS_LOST event manually (simulates device losing GNSS fix)
    await testPrisma.vehicleEvent.create({
      data: {
        vehicleId,
        type: "GNSS_LOST",
        source: "DEVICE",
      },
    });

    const r = await sendLocation(`TE1-LOC-${SUFFIX}`);
    assert.equal(r.status, 201, `Expected 201: ${JSON.stringify(r.body)}`);

    // Verify GNSS_RECOVERED was generated
    const recovered = await testPrisma.vehicleEvent.findFirst({
      where: { vehicleId, type: "GNSS_RECOVERED" },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(recovered, "GNSS_RECOVERED event should be generated after GNSS_LOST");
  });

  test("TE2: GNSS_RECOVERED not duplicated on subsequent location", async () => {
    // Send another location — no new GNSS_LOST, so no new GNSS_RECOVERED
    const countBefore = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "GNSS_RECOVERED" },
    });

    await sendLocation(`TE2-LOC-${SUFFIX}`);

    const countAfter = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "GNSS_RECOVERED" },
    });
    assert.equal(countAfter, countBefore, "No duplicate GNSS_RECOVERED without a new GNSS_LOST");
  });

  test("TE3: COMMUNICATION_RECOVERED generated after COMMUNICATION_LOST on heartbeat", async () => {
    // Insert a COMMUNICATION_LOST event
    await testPrisma.vehicleEvent.create({
      data: {
        vehicleId,
        type: "COMMUNICATION_LOST",
        source: "SERVER",
      },
    });

    const r = await sendHeartbeat();
    assert.equal(r.status, 204, `Expected 204: ${JSON.stringify(r.body)}`);

    const recovered = await testPrisma.vehicleEvent.findFirst({
      where: { vehicleId, type: "COMMUNICATION_RECOVERED" },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(recovered, "COMMUNICATION_RECOVERED should be generated after COMMUNICATION_LOST");
  });

  test("TE4: COMMUNICATION_RECOVERED generated on location too", async () => {
    // Insert another COMMUNICATION_LOST
    await testPrisma.vehicleEvent.create({
      data: {
        vehicleId,
        type: "COMMUNICATION_LOST",
        source: "SERVER",
      },
    });

    const countBefore = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "COMMUNICATION_RECOVERED" },
    });

    await sendLocation(`TE4-LOC-${SUFFIX}`);

    const countAfter = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "COMMUNICATION_RECOVERED" },
    });
    assert.ok(countAfter > countBefore, "COMMUNICATION_RECOVERED should be added on location after COMMUNICATION_LOST");
  });

  test("TE6: device row lock serialises concurrent recovery checks — no duplicate RECOVERED", async () => {
    // This test confirms the locking mechanism: tx.device.update() acquires a
    // PostgreSQL row-level exclusive lock, forcing concurrent transactions to
    // serialise. The second transaction sees the RECOVERED event created by the
    // first and skips creation.

    // Create a fresh GNSS_LOST and record when it was created
    const lostCreatedAt = new Date();
    await testPrisma.vehicleEvent.create({
      data: { vehicleId, type: "GNSS_LOST", source: "DEVICE" },
    });

    // Send 8 concurrent location requests with distinct positionIds
    const concurrentRequests = Array.from({ length: 8 }, (_, i) =>
      httpRequest({
        method: "POST", path: "/api/telemetry/location", baseUrl,
        body: {
          deviceSerial,
          positionId: `TE6-POS-${SUFFIX}-${i}`,
          deviceTimestamp: new Date(Date.now() - 2000 - i).toISOString(),
          latitude: 38.72, longitude: -9.14,
        },
        headers: authHeader(token),
      }),
    );
    await Promise.all(concurrentRequests);

    // Count only GNSS_RECOVERED events created after our GNSS_LOST (not prior test events)
    const recoveredEvents = await testPrisma.vehicleEvent.count({
      where: {
        vehicleId,
        type: "GNSS_RECOVERED",
        createdAt: { gte: lostCreatedAt },
      },
    });
    assert.ok(recoveredEvents <= 1, `Expected at most 1 GNSS_RECOVERED after TE6 GNSS_LOST, got ${recoveredEvents}`);
  });

  test("TE5: no spurious recovery events with no prior LOST events", async () => {
    // Create a fresh device with no event history
    const user2 = await createTestUser(SUFFIX + "-e5");
    const vehicle2 = await createTestVehicle(user2.id, SUFFIX + "-e5");
    const serial2 = `SX-E5-${SUFFIX}`.substring(0, 30);
    const device2 = await createTestDevice(vehicle2.id, serial2);
    const token2 = await provisionDevice(device2.id);

    const countBefore = await testPrisma.vehicleEvent.count({
      where: { vehicleId: vehicle2.id },
    });

    await httpRequest({
      method: "POST", path: "/api/telemetry/location", baseUrl,
      body: {
        deviceSerial: serial2,
        positionId: `TE5-LOC-${SUFFIX}`,
        deviceTimestamp: new Date(Date.now() - 2000).toISOString(),
        latitude: 38.72, longitude: -9.14,
      },
      headers: authHeader(token2),
    });

    const countAfter = await testPrisma.vehicleEvent.count({
      where: { vehicleId: vehicle2.id },
    });
    assert.equal(countAfter, countBefore, "No recovery events should be created without prior LOST events");

    // Cleanup
    await testPrisma.vehicleLocation.deleteMany({ where: { deviceId: device2.id } });
    await testPrisma.device.delete({ where: { id: device2.id } });
    await testPrisma.vehicle.delete({ where: { id: vehicle2.id } });
    await testPrisma.user.delete({ where: { id: user2.id } });
  });
});

describe("Trust State Events", () => {
  // TT1 resets vehicle to NORMAL explicitly — self-contained.
  // TT2 and TT3 each set their own precondition via direct DB update (no TRUST_STATE_CHANGED
  // event is created by that update), then verify the evaluate() outcome independently.

  test("TT1: TRUST_STATE_CHANGED persisted on NORMAL→SUSPEITO transition", async () => {
    const [dbRow] = await testPrisma.$queryRaw<[{ current_database: string }]>`SELECT current_database()`;
    assert.equal(dbRow.current_database, "sentrix_test", "ABORT: test must run on sentrix_test");

    // Establish known initial state via direct update (no event created by this update)
    await testPrisma.vehicle.update({
      where: { id: vehicleId },
      data: { trustState: "NORMAL" },
    });

    const countBefore = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "TRUST_STATE_CHANGED" },
    });

    // MOVEMENT_DETECTED = 20 pts → score 20 → SUSPEITO (threshold ≥20, <50)
    const svc = new VehicleTrustService();
    const result = await svc.evaluate(vehicleId, ["MOVEMENT_DETECTED"]);

    assert.equal(result.state, "SUSPEITO");
    assert.equal(result.score, 20);

    const countAfter = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "TRUST_STATE_CHANGED" },
    });
    assert.equal(countAfter, countBefore + 1, "Exactly one TRUST_STATE_CHANGED event must be created");

    const evt = await testPrisma.vehicleEvent.findFirst({
      where: { vehicleId, type: "TRUST_STATE_CHANGED" },
      orderBy: { id: "desc" },
    });
    assert.ok(evt, "Event must exist in DB");
    assert.equal(evt.source, "SERVER");
    assert.equal(evt.previousTrustState, "NORMAL");
    assert.equal(evt.newTrustState, "SUSPEITO");
    assert.equal(evt.latitude, null, "latitude must be null for trust events");
    assert.equal(evt.longitude, null, "longitude must be null for trust events");
    assert.equal(evt.speed, null, "speed must be null for trust events");
    assert.equal(evt.metadata, null, "metadata must be null for trust events");
  });

  test("TT2: TRUST_STATE_CHANGED not emitted when state is unchanged", async () => {
    const [dbRow] = await testPrisma.$queryRaw<[{ current_database: string }]>`SELECT current_database()`;
    assert.equal(dbRow.current_database, "sentrix_test", "ABORT: test must run on sentrix_test");

    // Set precondition directly — no TRUST_STATE_CHANGED event created by this update
    await testPrisma.vehicle.update({
      where: { id: vehicleId },
      data: { trustState: "SUSPEITO" },
    });

    const countBefore = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "TRUST_STATE_CHANGED" },
    });

    // Same signal → same score → same state → no event expected
    const svc = new VehicleTrustService();
    const result = await svc.evaluate(vehicleId, ["MOVEMENT_DETECTED"]);

    assert.equal(result.state, "SUSPEITO");
    assert.equal(result.score, 20);

    const countAfter = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "TRUST_STATE_CHANGED" },
    });
    assert.equal(countAfter, countBefore, "No new event when trust state is unchanged");
  });

  test("TT3: TRUST_STATE_CHANGED persisted on SUSPEITO→NORMAL transition", async () => {
    const [dbRow] = await testPrisma.$queryRaw<[{ current_database: string }]>`SELECT current_database()`;
    assert.equal(dbRow.current_database, "sentrix_test", "ABORT: test must run on sentrix_test");

    // Set precondition directly — no TRUST_STATE_CHANGED event created by this update
    await testPrisma.vehicle.update({
      where: { id: vehicleId },
      data: { trustState: "SUSPEITO" },
    });

    const countBefore = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "TRUST_STATE_CHANGED" },
    });

    // No signals → score 0 → NORMAL
    const svc = new VehicleTrustService();
    const result = await svc.evaluate(vehicleId, []);

    assert.equal(result.state, "NORMAL");
    assert.equal(result.score, 0);

    const countAfter = await testPrisma.vehicleEvent.count({
      where: { vehicleId, type: "TRUST_STATE_CHANGED" },
    });
    assert.equal(countAfter, countBefore + 1, "Exactly one TRUST_STATE_CHANGED event on SUSPEITO→NORMAL");

    const evt = await testPrisma.vehicleEvent.findFirst({
      where: { vehicleId, type: "TRUST_STATE_CHANGED" },
      orderBy: { id: "desc" },
    });
    assert.ok(evt, "Event must exist");
    assert.equal(evt.source, "SERVER");
    assert.equal(evt.previousTrustState, "SUSPEITO");
    assert.equal(evt.newTrustState, "NORMAL");
    assert.equal(evt.latitude, null);
    assert.equal(evt.longitude, null);
    assert.equal(evt.speed, null);
    assert.equal(evt.metadata, null);
  });
});
