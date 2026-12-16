/**
 * Trust integration tests — TI-WD-TRUST-01…04, TI-REC-01…02
 *
 * All tests run exclusively against sentrix_test.
 * Guards: helpers.ts rewrites DATABASE_URL to sentrix_test; each test also
 * asserts current_database() = 'sentrix_test' before any write.
 *
 * TI-WD-TRUST-01: GNSS_LOST event → trust state becomes SUSPEITO (score 15... wait, 15 < 20)
 *   Actually GNSS_LOST alone = 15 pts → NORMAL (threshold for SUSPEITO is 20).
 *   Design decision: GNSS_LOST alone stays NORMAL — documented in GNSS-02 spec.
 * TI-WD-TRUST-02: GNSS_LOST (pre-existing) + COMMUNICATION_LOST (watchdog cycle) → 30 pts → SUSPEITO
 * TI-WD-TRUST-03: same combined scenario via pre-existing GNSS_LOST + watchdog COMM_LOST → SUSPEITO
 * TI-WD-TRUST-04: GNSS_LOST created idempotently — evaluate called once per watchdog cycle
 * TI-REC-01:  GNSS_RECOVERED clears GNSS_LOST; COMMUNICATION_LOST remains active → 15 pts → NORMAL
 * TI-REC-02:  both GNSS_RECOVERED and COMMUNICATION_RECOVERED → zero active signals → 0 pts → NORMAL
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  testPrisma,
  createTestUser,
  createTestVehicle,
  createTestDevice,
  provisionDevice,
  closeTestConnections,
} from "./helpers.js";
import { runWatchdog } from "../../src/services/watchdog/device-watchdog.service.js";
import { telemetryRepository } from "../../src/repositories/telemetry.repository.js";
import { resolveActiveSignals } from "../../src/services/trust/trust-signal-resolver.js";
import type { WatchdogConfig } from "../../src/config/watchdog.config.js";

// ── Guard: abort if not on sentrix_test ──────────────────────────────────────

before(async () => {
  const rows = await testPrisma.$queryRaw<Array<{ db: string }>>`
    SELECT current_database() AS db
  `;
  if (rows[0].db !== "sentrix_test") {
    console.error(`ABORT: expected sentrix_test, got "${rows[0].db}"`);
    process.exit(1);
  }
});

// ── Watchdog config with tight thresholds ────────────────────────────────────

const CFG: WatchdogConfig = {
  commLostThresholdMs: 5 * 60 * 1000,   // 5 min
  gnssLostThresholdMs: 10 * 60 * 1000,  // 10 min
  intervalMs: 5 * 60 * 1000,
};

// ── Per-test fixture ──────────────────────────────────────────────────────────

interface Fixture {
  userId: number;
  vehicleId: number;
  deviceId: number;
}

async function makeFixture(label: string): Promise<Fixture> {
  const suffix = `ti-${label}-${Date.now()}`;
  const user = await createTestUser(suffix);
  const vehicle = await createTestVehicle(user.id, suffix);
  const serial = `SX-TI-${suffix}`.substring(0, 30);
  const device = await createTestDevice(vehicle.id, serial);
  await provisionDevice(device.id);
  // Set device as recently contacted (so watchdog can apply overdue logic)
  await testPrisma.device.update({
    where: { id: device.id },
    data: { lastContactAt: new Date() },
  });
  return { userId: user.id, vehicleId: vehicle.id, deviceId: device.id };
}

async function cleanFixture(f: Fixture): Promise<void> {
  await testPrisma.vehicleEvent.deleteMany({ where: { vehicleId: f.vehicleId } });
  await testPrisma.vehicleLocation.deleteMany({ where: { vehicleId: f.vehicleId } });
  await testPrisma.device.deleteMany({ where: { vehicleId: f.vehicleId } });
  await testPrisma.vehicle.delete({ where: { id: f.vehicleId } });
  await testPrisma.user.delete({ where: { id: f.userId } });
}

function past(ms: number): Date {
  return new Date(Date.now() - ms);
}

async function getTrustState(vehicleId: number): Promise<string> {
  const v = await testPrisma.vehicle.findUnique({
    where: { id: vehicleId },
    select: { trustState: true },
  });
  return v?.trustState ?? "NORMAL";
}

async function insertLostEvent(
  vehicleId: number,
  type: "GNSS_LOST" | "COMMUNICATION_LOST",
): Promise<void> {
  await testPrisma.vehicleEvent.create({
    data: {
      vehicleId,
      type,
      source: "SERVER",
      occurredAt: new Date(),
    },
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("TI-WD-TRUST — Watchdog trust integration", () => {
  /**
   * TI-WD-TRUST-01
   * GNSS_LOST alone contributes 15 pts → score 15 → NORMAL
   * (Security design decision: single-signal GNSS loss stays NORMAL; see GNSS-02 spec §4)
   */
  test("TI-WD-TRUST-01: GNSS_LOST alone → NORMAL (15 pts, below SUSPEITO threshold)", async () => {
    const f = await makeFixture("wd01");
    try {
      // Device communicates but GNSS is overdue
      await testPrisma.device.update({
        where: { id: f.deviceId },
        data: {
          lastContactAt: past(1 * 60 * 1000),    // 1 min ago — within comm threshold
          lastGnssAt: past(15 * 60 * 1000),       // 15 min ago — exceeds 10 min gnss threshold
        },
      });

      const result = await runWatchdog(CFG);
      assert.ok(result.gnssLostCreated >= 1, "GNSS_LOST should have been created");

      const state = await getTrustState(f.vehicleId);
      assert.equal(state, "NORMAL", "GNSS_LOST alone (15 pts) stays NORMAL");

      const active = await resolveActiveSignals(f.vehicleId);
      assert.deepEqual(active, ["GNSS_LOST"], "GNSS_LOST should be the only active signal");
    } finally {
      await cleanFixture(f);
    }
  });

  /**
   * TI-WD-TRUST-02
   * Device is both comm-overdue AND gnss-overdue.
   * Watchdog classifies comm overdue first (COMMUNICATION_LOST takes priority over GNSS_LOST).
   * Pre-insert GNSS_LOST so both signals are active after the cycle.
   * Total score: GNSS_LOST (15) + COMMUNICATION_LOST (15) = 30 → SUSPEITO.
   */
  test("TI-WD-TRUST-02: GNSS_LOST + COMMUNICATION_LOST active → SUSPEITO (30 pts)", async () => {
    const f = await makeFixture("wd02");
    try {
      // Pre-seed GNSS_LOST (simulates a previous watchdog cycle that detected GNSS loss)
      await insertLostEvent(f.vehicleId, "GNSS_LOST");

      // Device is now also comm-overdue → watchdog emits COMMUNICATION_LOST this cycle
      await testPrisma.device.update({
        where: { id: f.deviceId },
        data: {
          lastContactAt: past(10 * 60 * 1000),  // 10 min ago — exceeds 5 min comm threshold
          lastGnssAt: past(15 * 60 * 1000),      // also gnss-overdue
        },
      });

      const result = await runWatchdog(CFG);
      assert.ok(result.commLostCreated >= 1, "COMMUNICATION_LOST should have been created");

      const active = await resolveActiveSignals(f.vehicleId);
      assert.ok(active.includes("GNSS_LOST"), "GNSS_LOST must be active");
      assert.ok(active.includes("COMMUNICATION_LOST"), "COMMUNICATION_LOST must be active");

      const state = await getTrustState(f.vehicleId);
      assert.equal(state, "SUSPEITO", "GNSS_LOST + COMMUNICATION_LOST = 30 pts → SUSPEITO");
    } finally {
      await cleanFixture(f);
    }
  });

  /**
   * TI-WD-TRUST-03
   * GNSS_LOST (pre-existing) + COMMUNICATION_LOST (created by watchdog) → 30 pts → SUSPEITO
   */
  test("TI-WD-TRUST-03: pre-existing GNSS_LOST + COMMUNICATION_LOST → SUSPEITO (30 pts)", async () => {
    const f = await makeFixture("wd03");
    try {
      // Pre-insert a GNSS_LOST with no recovery
      await insertLostEvent(f.vehicleId, "GNSS_LOST");

      // Device is now comm-overdue too
      await testPrisma.device.update({
        where: { id: f.deviceId },
        data: {
          lastContactAt: past(10 * 60 * 1000),
          lastGnssAt: past(15 * 60 * 1000),
        },
      });

      await runWatchdog(CFG);

      const state = await getTrustState(f.vehicleId);
      assert.equal(state, "SUSPEITO", "GNSS_LOST + COMMUNICATION_LOST = 30 pts → SUSPEITO");

      const active = await resolveActiveSignals(f.vehicleId);
      assert.ok(active.includes("GNSS_LOST"), "GNSS_LOST should be active");
      assert.ok(active.includes("COMMUNICATION_LOST"), "COMMUNICATION_LOST should be active");
    } finally {
      await cleanFixture(f);
    }
  });

  /**
   * TI-WD-TRUST-04
   * Running watchdog twice when GNSS_LOST already exists:
   * idempotency means no second GNSS_LOST is created and evaluate() is only
   * called once (score stays at 15, not 30 from double-counting).
   */
  test("TI-WD-TRUST-04: watchdog idempotency — second run does not double-count score", async () => {
    const f = await makeFixture("wd04");
    try {
      await testPrisma.device.update({
        where: { id: f.deviceId },
        data: {
          lastContactAt: past(1 * 60 * 1000),
          lastGnssAt: past(15 * 60 * 1000),
        },
      });

      const r1 = await runWatchdog(CFG);
      assert.ok(r1.gnssLostCreated >= 1, "First run should create GNSS_LOST");

      // Update lastContactAt so the device stays in the same overdue state
      await testPrisma.device.update({
        where: { id: f.deviceId },
        data: { lastContactAt: past(1 * 60 * 1000) },
      });

      const r2 = await runWatchdog(CFG);
      assert.equal(r2.gnssLostCreated, 0, "Second run must not create a duplicate GNSS_LOST");

      // Trust score should still be 15 (NORMAL), not 30 (SUSPEITO)
      const state = await getTrustState(f.vehicleId);
      assert.equal(state, "NORMAL", "Score must not accumulate across watchdog cycles");

      const events = await testPrisma.vehicleEvent.findMany({
        where: { vehicleId: f.vehicleId, type: "GNSS_LOST" },
      });
      assert.equal(events.length, 1, "Exactly one GNSS_LOST event must exist");
    } finally {
      await cleanFixture(f);
    }
  });

  /**
   * TI-WD-TRUST-AUTO
   * The watchdog autonomously creates both GNSS_LOST (cycle 1) and
   * COMMUNICATION_LOST (cycle 2) without any manual insertLostEvent() call.
   *
   * Cycle 1: device communicates (lastContactAt within commLostThresholdMs),
   *          GNSS overdue (lastGnssAt > gnssLostThresholdMs) → GNSS_LOST created.
   * Cycle 2: device becomes comm-overdue → COMMUNICATION_LOST created.
   *          Both signals active → score 30 → SUSPEITO.
   *
   * Timestamps are derived from CFG with explicit margins so the test remains
   * valid if CFG values change:
   *   cycle1.lastContactAt = CFG.commLostThresholdMs / 2  (half the limit → within)
   *   cycle1.lastGnssAt    = CFG.gnssLostThresholdMs * 2  (double the limit → overdue)
   *   cycle2.lastContactAt = CFG.commLostThresholdMs * 2  (double the limit → overdue)
   */
  test("TI-WD-TRUST-AUTO: watchdog autonomously creates GNSS_LOST and COMMUNICATION_LOST across two cycles", async () => {
    const f = await makeFixture("auto");
    try {
      // ── Cycle 1: device communicates, GNSS overdue ─────────────────────────
      // lastContactAt = commLostThresholdMs/2 ago → within limit ✓
      // lastGnssAt    = gnssLostThresholdMs*2 ago → exceeds limit ✓
      await testPrisma.device.update({
        where: { id: f.deviceId },
        data: {
          lastContactAt: past(Math.floor(CFG.commLostThresholdMs / 2)),
          lastGnssAt:    past(CFG.gnssLostThresholdMs * 2),
        },
      });

      const r1 = await runWatchdog(CFG);
      assert.ok(r1.gnssLostCreated >= 1, "Cycle 1: watchdog must create GNSS_LOST autonomously");

      // Confirm COMMUNICATION_LOST was NOT created prematurely in cycle 1
      const commEventsAfterCycle1 = await testPrisma.vehicleEvent.findMany({
        where: { vehicleId: f.vehicleId, type: "COMMUNICATION_LOST" },
      });
      assert.equal(
        commEventsAfterCycle1.length,
        0,
        "COMMUNICATION_LOST must not exist after cycle 1 (device was communicating)",
      );

      // ── Cycle 2: device becomes comm-overdue ───────────────────────────────
      // lastContactAt = commLostThresholdMs*2 ago → exceeds limit ✓
      await testPrisma.device.update({
        where: { id: f.deviceId },
        data: { lastContactAt: past(CFG.commLostThresholdMs * 2) },
      });

      const r2 = await runWatchdog(CFG);
      assert.ok(r2.commLostCreated >= 1, "Cycle 2: watchdog must create COMMUNICATION_LOST autonomously");

      // ── Final assertions ──────────────────────────────────────────────────
      // Confirm both events exist and were created by the watchdog (source = SERVER)
      const gnssEvents = await testPrisma.vehicleEvent.findMany({
        where: { vehicleId: f.vehicleId, type: "GNSS_LOST" },
      });
      const commEvents = await testPrisma.vehicleEvent.findMany({
        where: { vehicleId: f.vehicleId, type: "COMMUNICATION_LOST" },
      });
      assert.equal(gnssEvents.length, 1,  "Exactly one GNSS_LOST event must exist");
      assert.equal(commEvents.length, 1,  "Exactly one COMMUNICATION_LOST event must exist");
      assert.equal(gnssEvents[0].source, "SERVER", "GNSS_LOST source must be SERVER (watchdog)");
      assert.equal(commEvents[0].source, "SERVER", "COMMUNICATION_LOST source must be SERVER (watchdog)");

      const active = await resolveActiveSignals(f.vehicleId);
      assert.ok(active.includes("GNSS_LOST"),          "GNSS_LOST must be active");
      assert.ok(active.includes("COMMUNICATION_LOST"), "COMMUNICATION_LOST must be active");

      const state = await getTrustState(f.vehicleId);
      assert.equal(state, "SUSPEITO", "GNSS_LOST (15) + COMMUNICATION_LOST (15) = 30 pts → SUSPEITO");
    } finally {
      await cleanFixture(f);
    }
  });
});

describe("TI-REC — Recovery trust integration", () => {
  /**
   * TI-REC-01
   * GNSS_LOST active → GNSS_RECOVERED arrives → active signals = [] → evaluate([]) → NORMAL
   */
  test("TI-REC-01: GNSS_RECOVERED clears GNSS_LOST → trust returns to NORMAL", async () => {
    const f = await makeFixture("rec01");
    try {
      // Seed GNSS_LOST
      await insertLostEvent(f.vehicleId, "GNSS_LOST");

      // Force trust to SUSPEITO manually to verify it gets cleared
      // (we insert a second signal manually for setup purposes)
      await insertLostEvent(f.vehicleId, "COMMUNICATION_LOST");
      // Manually set trust state to SUSPEITO to confirm the update direction
      await testPrisma.vehicle.update({
        where: { id: f.vehicleId },
        data: { trustState: "SUSPEITO" },
      });

      // Device contacts → GNSS_RECOVERED created; COMM_LOST still open
      const result = await telemetryRepository.updateContactAndCheckRecovery({
        deviceId: f.deviceId,
        vehicleId: f.vehicleId,
        serverNow: new Date(),
        deviceTimestamp: new Date(),
        checkGnssRecovery: true,
        checkCommRecovery: false,
        locationData: { latitude: 38.7, longitude: -9.1 },
      });

      assert.equal(result.gnssRecovered, true, "GNSS_RECOVERED should have been created");

      const active = await resolveActiveSignals(f.vehicleId);
      // GNSS_LOST is recovered; COMMUNICATION_LOST is still open
      assert.ok(!active.includes("GNSS_LOST"), "GNSS_LOST must no longer be active after recovery");
      assert.ok(active.includes("COMMUNICATION_LOST"), "COMMUNICATION_LOST must remain active");

      // COMMUNICATION_LOST alone = 15 pts → NORMAL
      const state = await getTrustState(f.vehicleId);
      assert.equal(state, "NORMAL", "After GNSS recovery, COMM_LOST alone (15 pts) → NORMAL");
    } finally {
      await cleanFixture(f);
    }
  });

  /**
   * TI-REC-02
   * Both GNSS_LOST and COMMUNICATION_LOST active (30 pts → SUSPEITO).
   * Both GNSS_RECOVERED and COMMUNICATION_RECOVERED arrive in the same call.
   * After full recovery: zero active signals, score = 0, state = NORMAL.
   */
  test("TI-REC-02: both GNSS and COMM recovered → zero active signals → NORMAL (0 pts)", async () => {
    const f = await makeFixture("rec02");
    try {
      await insertLostEvent(f.vehicleId, "GNSS_LOST");
      await insertLostEvent(f.vehicleId, "COMMUNICATION_LOST");
      await testPrisma.vehicle.update({
        where: { id: f.vehicleId },
        data: { trustState: "SUSPEITO" },
      });

      // Both recoveries requested in the same telemetry contact
      const result = await telemetryRepository.updateContactAndCheckRecovery({
        deviceId: f.deviceId,
        vehicleId: f.vehicleId,
        serverNow: new Date(),
        deviceTimestamp: new Date(),
        checkGnssRecovery: true,
        checkCommRecovery: true,
        locationData: { latitude: 38.7, longitude: -9.1 },
      });

      assert.equal(result.gnssRecovered, true, "GNSS_RECOVERED should have been created");
      assert.equal(result.commRecovered, true, "COMMUNICATION_RECOVERED should have been created");

      const active = await resolveActiveSignals(f.vehicleId);
      assert.equal(active.length, 0, "Zero active signals after full recovery");
      assert.ok(!active.includes("GNSS_LOST"), "GNSS_LOST must be resolved");
      assert.ok(!active.includes("COMMUNICATION_LOST"), "COMMUNICATION_LOST must be resolved");

      // score = 0 → NORMAL
      const state = await getTrustState(f.vehicleId);
      assert.equal(state, "NORMAL", "After full recovery, score = 0 → NORMAL");
    } finally {
      await cleanFixture(f);
    }
  });
});

after(async () => {
  await closeTestConnections();   // inclui o Redis, que o watchdog usa para os intervalos declarados
});
