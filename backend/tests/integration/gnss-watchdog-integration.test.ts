/**
 * SENTRIX — Testes de integração GNSS-02
 * Integração assessGnssInterference ↔ device-watchdog.service ↔ VehicleTrustService
 *
 * Missão GNSS-02 — 10 cenários (TWG01–TWG10)
 * Base de dados: sentrix_test (obrigatório).
 *
 * Execução:
 *   npx tsx --env-file=.env.test --test tests/integration/gnss-watchdog-integration.test.ts
 *
 * Cobre:
 *   TWG01: sem co-eventos → NORMAL, trustState = NORMAL
 *   TWG02: MOVEMENT_DETECTED → SUSPICIOUS, trustState = SUSPEITO
 *   TWG03: MOVEMENT + POWER_LOST → HIGH_RISK, trustState = SUSPEITO
 *   TWG04: MOVEMENT + IGNITION_ON + POWER_LOST → CRITICAL, trustState = CRITICO
 *   TWG05: THEFT_BUTTON → CRITICAL, trustState = CRITICO
 *   TWG06: avaliação guardada no metadata do evento GNSS_LOST
 *   TWG07: idempotência — segunda execução não cria segundo GNSS_LOST
 *   TWG08: COMMUNICATION_LOST não executa assessor (sem metadata)
 *   TWG09: evento fora da janela não afecta avaliação (NORMAL)
 *   TWG10: OWNER_NOT_AUTHORIZED + COMMUNICATION_LOST em janela → HIGH_RISK confidence HIGH
 */

import { test, before, after } from "node:test";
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
import type { WatchdogConfig } from "../../src/config/watchdog.config.js";
import { INTERFERENCE_WINDOW_MS } from "../../src/services/gnss/gnss-interference-assessor.js";
import type { GnssInterferenceAssessment } from "../../src/services/gnss/gnss-interference-assessor.js";

// ── Config ────────────────────────────────────────────────────────────────────

const CFG: WatchdogConfig = {
  commLostThresholdMs: 10 * 60 * 1000,  // 10 min
  gnssLostThresholdMs: 20 * 60 * 1000,  // 20 min
  intervalMs: 5 * 60 * 1000,
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function past(ms: number): Date {
  return new Date(Date.now() - ms);
}

interface Fixture {
  userId: number;
  vehicleId: number;
  deviceId: number;
}

async function makeGnssFixture(label: string): Promise<Fixture> {
  const suffix = `gnss-${label}-${Date.now()}`;
  const user = await createTestUser(suffix);
  const vehicle = await createTestVehicle(user.id, suffix);
  const serial = `SX-G-${suffix}`.substring(0, 30);
  const device = await createTestDevice(vehicle.id, serial);
  await provisionDevice(device.id);
  // Set device: communicating (within comm threshold) but GNSS overdue.
  await testPrisma.device.update({
    where: { id: device.id },
    data: {
      lastContactAt: past(CFG.commLostThresholdMs - 60_000), // 9 min ago (within threshold)
      lastGnssAt:    past(CFG.gnssLostThresholdMs + 60_000), // 21 min ago (overdue)
    },
  });
  return { userId: user.id, vehicleId: vehicle.id, deviceId: device.id };
}

async function makeCommFixture(label: string): Promise<Fixture> {
  const suffix = `comm-${label}-${Date.now()}`;
  const user = await createTestUser(suffix);
  const vehicle = await createTestVehicle(user.id, suffix);
  const serial = `SX-C-${suffix}`.substring(0, 30);
  const device = await createTestDevice(vehicle.id, serial);
  await provisionDevice(device.id);
  // Set device: comm overdue (triggers COMMUNICATION_LOST).
  await testPrisma.device.update({
    where: { id: device.id },
    data: {
      lastContactAt: past(CFG.commLostThresholdMs + 60_000), // 11 min ago (overdue)
      lastGnssAt:    past(CFG.gnssLostThresholdMs + 60_000),
    },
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

async function addEvent(
  vehicleId: number,
  type: string,
  occurredAtOffset = 0,
): Promise<void> {
  await testPrisma.vehicleEvent.create({
    data: {
      vehicleId,
      type: type as never,
      source: "DEVICE",
      occurredAt: past(-occurredAtOffset), // default: now; positive offset = in past
    },
  });
}

async function getGnssLostEvent(vehicleId: number) {
  return testPrisma.vehicleEvent.findFirst({
    where: { vehicleId, type: "GNSS_LOST" },
    orderBy: { id: "desc" },
  });
}

async function getVehicleTrustState(vehicleId: number) {
  const v = await testPrisma.vehicle.findUnique({ where: { id: vehicleId }, select: { trustState: true } });
  return v?.trustState;
}

// ── Setup / Teardown ──────────────────────────────────────────────────────────

before(async () => {
  const db = await testPrisma.$queryRaw<[{ current_database: string }]>`SELECT current_database()`;
  assert.equal(db[0]?.current_database, "sentrix_test");
});

after(async () => {
  await closeTestConnections();   // inclui o Redis, que o watchdog usa para os intervalos declarados
});

// ── TWG01: Sem co-eventos → NORMAL, trustState = NORMAL ──────────────────────

test("TWG01: GNSS_LOST sem co-eventos → assessment NORMAL, trustState NORMAL", async () => {
  const f = await makeGnssFixture("tw01");
  try {
    await runWatchdog(CFG, testPrisma);

    const event = await getGnssLostEvent(f.vehicleId);
    assert.ok(event, "Deve ter criado GNSS_LOST");

    const meta = event!.metadata as Record<string, unknown> | null;
    assert.ok(meta?.gnssAssessment, "metadata deve ter gnssAssessment");
    const a = meta!.gnssAssessment as GnssInterferenceAssessment;
    assert.equal(a.scenario, "NORMAL");
    assert.equal(a.additionalTrustPoints, 0);

    // GNSS_LOST alone = 15 pts < 20 → NORMAL
    const trustState = await getVehicleTrustState(f.vehicleId);
    assert.equal(trustState, "NORMAL");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG02: MOVEMENT_DETECTED → SUSPICIOUS, trustState = SUSPEITO ─────────────

test("TWG02: GNSS_LOST + MOVEMENT_DETECTED → SUSPICIOUS, trustState SUSPEITO", async () => {
  const f = await makeGnssFixture("tw02");
  try {
    // Create MOVEMENT_DETECTED 5 min ago (within interference window)
    await testPrisma.vehicleEvent.create({
      data: {
        vehicleId: f.vehicleId,
        type: "MOVEMENT_DETECTED",
        source: "DEVICE",
        occurredAt: past(5 * 60_000),
      },
    });

    await runWatchdog(CFG, testPrisma);

    const event = await getGnssLostEvent(f.vehicleId);
    assert.ok(event);
    const a = (event!.metadata as Record<string, unknown>)!.gnssAssessment as GnssInterferenceAssessment;
    assert.equal(a.scenario, "SUSPICIOUS");
    assert.equal(a.additionalTrustPoints, 10);

    // GNSS_LOST (15) + SUSPICIOUS (+10) = 25 → SUSPEITO
    const trustState = await getVehicleTrustState(f.vehicleId);
    assert.equal(trustState, "SUSPEITO");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG03: MOVEMENT + POWER_LOST → HIGH_RISK, trustState = SUSPEITO ──────────

test("TWG03: GNSS_LOST + MOVEMENT + POWER_LOST → HIGH_RISK, trustState SUSPEITO", async () => {
  const f = await makeGnssFixture("tw03");
  try {
    await testPrisma.vehicleEvent.createMany({
      data: [
        { vehicleId: f.vehicleId, type: "MOVEMENT_DETECTED", source: "DEVICE", occurredAt: past(4 * 60_000) },
        { vehicleId: f.vehicleId, type: "POWER_LOST",        source: "DEVICE", occurredAt: past(3 * 60_000) },
      ],
    });

    await runWatchdog(CFG, testPrisma);

    const event = await getGnssLostEvent(f.vehicleId);
    assert.ok(event);
    const a = (event!.metadata as Record<string, unknown>)!.gnssAssessment as GnssInterferenceAssessment;
    assert.equal(a.scenario, "HIGH_RISK");
    assert.ok(a.additionalTrustPoints >= 20);

    // GNSS_LOST (15) + HIGH_RISK (+25) = 40 → SUSPEITO
    const trustState = await getVehicleTrustState(f.vehicleId);
    assert.equal(trustState, "SUSPEITO");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG04: MOVEMENT + IGNITION_ON + POWER_LOST → CRITICAL, trustState = CRITICO

test("TWG04: GNSS_LOST + MOVEMENT + IGNITION_ON + POWER_LOST → CRITICAL, trustState CRITICO", async () => {
  const f = await makeGnssFixture("tw04");
  try {
    await testPrisma.vehicleEvent.createMany({
      data: [
        { vehicleId: f.vehicleId, type: "MOVEMENT_DETECTED", source: "DEVICE", occurredAt: past(6 * 60_000) },
        { vehicleId: f.vehicleId, type: "IGNITION_ON",       source: "DEVICE", occurredAt: past(5 * 60_000) },
        { vehicleId: f.vehicleId, type: "POWER_LOST",        source: "DEVICE", occurredAt: past(4 * 60_000) },
      ],
    });

    await runWatchdog(CFG, testPrisma);

    const event = await getGnssLostEvent(f.vehicleId);
    assert.ok(event);
    const a = (event!.metadata as Record<string, unknown>)!.gnssAssessment as GnssInterferenceAssessment;
    assert.equal(a.scenario, "CRITICAL");
    assert.equal(a.confidence, "HIGH");
    assert.ok(a.additionalTrustPoints >= 30);

    // GNSS_LOST (15) + CRITICAL (+35) = 50 → CRITICO
    const trustState = await getVehicleTrustState(f.vehicleId);
    assert.equal(trustState, "CRITICO");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG05: THEFT_BUTTON → CRITICAL imediato, trustState = CRITICO ─────────────

test("TWG05: GNSS_LOST + THEFT_BUTTON → CRITICAL imediato, trustState CRITICO", async () => {
  const f = await makeGnssFixture("tw05");
  try {
    await testPrisma.vehicleEvent.create({
      data: {
        vehicleId: f.vehicleId,
        type: "THEFT_BUTTON",
        source: "DEVICE",
        occurredAt: past(2 * 60_000),
      },
    });

    await runWatchdog(CFG, testPrisma);

    const event = await getGnssLostEvent(f.vehicleId);
    assert.ok(event);
    const a = (event!.metadata as Record<string, unknown>)!.gnssAssessment as GnssInterferenceAssessment;
    assert.equal(a.scenario, "CRITICAL");
    assert.equal(a.confidence, "HIGH");
    assert.ok(a.additionalTrustPoints >= 40);
    assert.ok((a.indicators as string[]).includes("THEFT_BUTTON"));

    // GNSS_LOST (15) + CRITICAL (+40) = 55 → CRITICO
    const trustState = await getVehicleTrustState(f.vehicleId);
    assert.equal(trustState, "CRITICO");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG06: estrutura do metadata gnssAssessment ───────────────────────────────

test("TWG06: metadata gnssAssessment tem campos obrigatórios (scenario, confidence, indicators, explanation, additionalTrustPoints)", async () => {
  const f = await makeGnssFixture("tw06");
  try {
    await runWatchdog(CFG, testPrisma);

    const event = await getGnssLostEvent(f.vehicleId);
    assert.ok(event, "Deve existir evento GNSS_LOST");
    assert.ok(event!.metadata, "metadata não deve ser null");

    const meta = event!.metadata as Record<string, unknown>;
    const a = meta.gnssAssessment as Record<string, unknown>;
    assert.ok(a, "gnssAssessment deve existir");
    assert.ok(typeof a.scenario === "string", "scenario deve ser string");
    assert.ok(typeof a.confidence === "string", "confidence deve ser string");
    assert.ok(Array.isArray(a.indicators), "indicators deve ser array");
    assert.ok(typeof a.explanation === "string" && a.explanation.length > 0, "explanation deve ser não vazia");
    assert.ok(typeof a.additionalTrustPoints === "number", "additionalTrustPoints deve ser number");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG07: idempotência — segunda execução não cria segundo GNSS_LOST ─────────

test("TWG07: segunda execução do watchdog não cria GNSS_LOST duplicado", async () => {
  const f = await makeGnssFixture("tw07");
  try {
    await runWatchdog(CFG, testPrisma);
    await runWatchdog(CFG, testPrisma);

    const count = await testPrisma.vehicleEvent.count({
      where: { vehicleId: f.vehicleId, type: "GNSS_LOST" },
    });
    assert.equal(count, 1, "Deve existir exactamente um GNSS_LOST");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG08: COMMUNICATION_LOST não executa assessor (sem metadata) ─────────────

test("TWG08: COMMUNICATION_LOST não executa assessor de interferência GNSS", async () => {
  const f = await makeCommFixture("tw08");
  try {
    await runWatchdog(CFG, testPrisma);

    const commEvent = await testPrisma.vehicleEvent.findFirst({
      where: { vehicleId: f.vehicleId, type: "COMMUNICATION_LOST" },
    });
    assert.ok(commEvent, "Deve ter criado COMMUNICATION_LOST");
    assert.equal(commEvent!.metadata, null, "COMMUNICATION_LOST não deve ter metadata de assessor");

    // Não deve existir GNSS_LOST (comm overdue, not gnss overdue path)
    const gnssCount = await testPrisma.vehicleEvent.count({
      where: { vehicleId: f.vehicleId, type: "GNSS_LOST" },
    });
    assert.equal(gnssCount, 0, "Não deve criar GNSS_LOST no caminho COMM_LOST");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG09: evento fora da janela não afecta avaliação ────────────────────────

test("TWG09: MOVEMENT_DETECTED fora da janela de interferência não conta para avaliação", async () => {
  const f = await makeGnssFixture("tw09");
  try {
    // MOVEMENT_DETECTED 15 min ago — outside INTERFERENCE_WINDOW_MS (10 min)
    await testPrisma.vehicleEvent.create({
      data: {
        vehicleId: f.vehicleId,
        type: "MOVEMENT_DETECTED",
        source: "DEVICE",
        occurredAt: past(INTERFERENCE_WINDOW_MS + 5 * 60_000), // 15 min ago
      },
    });

    await runWatchdog(CFG, testPrisma);

    const event = await getGnssLostEvent(f.vehicleId);
    assert.ok(event);
    const a = (event!.metadata as Record<string, unknown>)!.gnssAssessment as GnssInterferenceAssessment;
    assert.equal(a.scenario, "NORMAL",
      "Movimento fora da janela não deve elevar cenário acima de NORMAL");
    assert.equal(a.additionalTrustPoints, 0);

    const trustState = await getVehicleTrustState(f.vehicleId);
    assert.equal(trustState, "NORMAL");
  } finally {
    await cleanFixture(f);
  }
});

// ── TWG10: OWNER_NOT_AUTHORIZED + COMMUNICATION_LOST → HIGH_RISK confidence HIGH

test("TWG10: OWNER_NOT_AUTHORIZED + MOVEMENT + COMMUNICATION_LOST → HIGH_RISK com confiança HIGH", async () => {
  const f = await makeGnssFixture("tw10");
  try {
    await testPrisma.vehicleEvent.createMany({
      data: [
        { vehicleId: f.vehicleId, type: "MOVEMENT_DETECTED",    source: "DEVICE", occurredAt: past(7 * 60_000) },
        { vehicleId: f.vehicleId, type: "COMMUNICATION_LOST",   source: "SERVER", occurredAt: past(6 * 60_000) },
        { vehicleId: f.vehicleId, type: "OWNER_NOT_AUTHORIZED", source: "DEVICE", occurredAt: past(5 * 60_000) },
      ],
    });

    await runWatchdog(CFG, testPrisma);

    const event = await getGnssLostEvent(f.vehicleId);
    assert.ok(event);
    const a = (event!.metadata as Record<string, unknown>)!.gnssAssessment as GnssInterferenceAssessment;
    assert.equal(a.scenario, "HIGH_RISK");
    assert.equal(a.confidence, "HIGH",
      "OWNER_NOT_AUTHORIZED deve elevar confiança para HIGH em cenário HIGH_RISK");
    assert.ok((a.indicators as string[]).includes("OWNER_NOT_AUTHORIZED"));
  } finally {
    await cleanFixture(f);
  }
});
