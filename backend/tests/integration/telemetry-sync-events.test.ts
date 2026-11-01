import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";

const SUFFIX = "se-" + Date.now();
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;

let baseUrl: string;
let deviceSerial: string;
let token: string;
let vehicleId: number;
let deviceId: number;
// Second vehicle + device — isolated rate limit bucket for TS-SE-16 to TS-SE-24
// (Device schema has Device_vehicleId_key: one device per vehicle)
let deviceSerial2: string;
let token2: string;
let deviceId2: number;

before(async () => {
  baseUrl = await startServer();
  const user = await createTestUser(SUFFIX);
  const vehicle = await createTestVehicle(user.id, SUFFIX);
  vehicleId = vehicle.id;
  deviceSerial = `SX-SE-${SUFFIX}`.substring(0, 30);
  const device = await createTestDevice(vehicleId, deviceSerial);
  deviceId = device.id;
  token = await provisionDevice(deviceId);
  // Second vehicle on the same user → second device → own Redis rate limit key
  const vehicle2 = await createTestVehicle(user.id, SUFFIX + "-b");
  deviceSerial2 = `SX-SE2-${SUFFIX}`.substring(0, 30);
  const device2 = await createTestDevice(vehicle2.id, deviceSerial2);
  deviceId2 = device2.id;
  token2 = await provisionDevice(deviceId2);
});

after(async () => {
  // cleanupTestUser iterates all vehicles of the user → both vehicles and devices cleaned up
  await cleanupTestUser(EMAIL);
  await stopServer();
});

function syncEventsRequest(body: unknown, tok = token) {
  return httpRequest({
    method: "POST",
    path: "/api/telemetry/sync-events",
    baseUrl,
    body,
    headers: authHeader(tok),
  });
}

function validEvent(overrides: Record<string, unknown> = {}) {
  return {
    eventId: `evt-${SUFFIX}-${Math.random().toString(36).slice(2)}`,
    sequenceNumber: 1,
    deviceTimestamp: new Date(Date.now() - 60_000).toISOString(),
    type: "GNSS_LOST",
    ...overrides,
  };
}

// ── TS-SE-1: Single valid event inserted ──────────────────────────────────────

describe("Sync-Events", () => {
  test("TS-SE-1: single valid event → 207 inserted", async () => {
    const [dbRow] = await testPrisma.$queryRaw<[{ current_database: string }]>`SELECT current_database()`;
    assert.equal(dbRow.current_database, "sentrix_test", "ABORT: must run on sentrix_test");

    const evt = validEvent();
    const r = await syncEventsRequest({ protocolVersion: "1.0", events: [evt] });

    assert.equal(r.status, 207, JSON.stringify(r.body));
    assert.equal(r.body.inserted, 1);
    assert.equal(r.body.results[0].status, "inserted");
    assert.equal(r.body.results[0].eventId, evt.eventId);
    assert.ok(typeof r.body.results[0].eventDbId === "number");
  });

  // ── TS-SE-2: Idempotência — mesmo eventId enviado duas vezes ─────────────────

  test("TS-SE-2: duplicate eventId → second send returns duplicate, only 1 DB record", async () => {
    const evt = validEvent();

    const r1 = await syncEventsRequest({ events: [evt] });
    assert.equal(r1.status, 207);
    assert.equal(r1.body.results[0].status, "inserted");

    const r2 = await syncEventsRequest({ events: [evt] });
    assert.equal(r2.status, 207);
    assert.equal(r2.body.results[0].status, "duplicate");

    // Exactly 1 record with this eventId
    const count = await testPrisma.vehicleEvent.count({
      where: {
        vehicleId,
        metadata: { path: ["eventId"], equals: evt.eventId },
      },
    });
    assert.equal(count, 1, "Only one DB record for the same eventId");
  });

  // ── TS-SE-3: Array vazio → 400 ────────────────────────────────────────────────

  test("TS-SE-3: empty events array → 400", async () => {
    const r = await syncEventsRequest({ events: [] });
    assert.equal(r.status, 400);
  });

  // ── TS-SE-4: Sem autenticação → 401 ──────────────────────────────────────────

  test("TS-SE-4: missing auth token → 401", async () => {
    const r = await httpRequest({
      method: "POST",
      path: "/api/telemetry/sync-events",
      baseUrl,
      body: { events: [validEvent()] },
      headers: {},
    });
    assert.equal(r.status, 401);
  });

  // ── TS-SE-5: `events` não é array → 400 ──────────────────────────────────────

  test("TS-SE-5: events is not an array → 400", async () => {
    const r = await syncEventsRequest({ events: "not-an-array" });
    assert.equal(r.status, 400);
  });

  // ── TS-SE-6: Tipo de evento inválido → erro por item ─────────────────────────

  test("TS-SE-6: invalid event type → per-item error", async () => {
    const evt = validEvent({ type: "NOT_A_REAL_TYPE" });
    const r = await syncEventsRequest({ events: [evt] });

    assert.equal(r.status, 207);
    assert.equal(r.body.invalid, 1);
    assert.equal(r.body.results[0].status, "error");
    assert.equal(r.body.results[0].reason, "INVALID_TYPE");
  });

  // ── TS-SE-7: eventId em falta → erro por item ────────────────────────────────

  test("TS-SE-7: missing eventId → per-item error", async () => {
    const { eventId: _removed, ...evtWithout } = validEvent();
    const r = await syncEventsRequest({ events: [evtWithout] });

    assert.equal(r.status, 207);
    assert.equal(r.body.invalid, 1);
    assert.equal(r.body.results[0].status, "error");
    assert.equal(r.body.results[0].reason, "MISSING_EVENT_ID");
  });

  // ── TS-SE-8: deviceTimestamp em falta → erro por item ────────────────────────

  test("TS-SE-8: missing deviceTimestamp → per-item error", async () => {
    const { deviceTimestamp: _removed, ...evtWithout } = validEvent();
    const r = await syncEventsRequest({ events: [evtWithout] });

    assert.equal(r.status, 207);
    assert.equal(r.body.invalid, 1);
    assert.equal(r.body.results[0].status, "error");
  });

  // ── TS-SE-9: Evento demasiado antigo (>90 dias) → too_old por item ────────────

  test("TS-SE-9: deviceTimestamp older than 90 days → per-item too_old", async () => {
    const tooOld = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString();
    const evt = validEvent({ deviceTimestamp: tooOld });
    const r = await syncEventsRequest({ events: [evt] });

    assert.equal(r.status, 207);
    assert.equal(r.body.too_old, 1);
    assert.equal(r.body.results[0].status, "too_old");
  });

  // ── TS-SE-10: Batch misto (inserted + duplicate + too_old + invalid) ──────────

  test("TS-SE-10: mixed batch → partial 207 with correct per-item status", async () => {
    const evtNew = validEvent();

    // Pre-insert to make it a duplicate in the batch
    await syncEventsRequest({ events: [evtNew] });

    const evtTooOld = validEvent({ deviceTimestamp: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString() });
    const evtInvalid = validEvent({ type: "INVALID_TYPE" });
    const evtFresh = validEvent();

    const r = await syncEventsRequest({
      events: [evtNew, evtTooOld, evtInvalid, evtFresh],
    });

    assert.equal(r.status, 207);
    assert.equal(r.body.duplicate, 1, "1 duplicate");
    assert.equal(r.body.too_old, 1, "1 too_old");
    assert.equal(r.body.invalid, 1, "1 invalid");
    assert.equal(r.body.inserted, 1, "1 inserted");
    assert.equal(r.body.processed, 4);
    assert.equal(r.body.results.length, 4);

    const byId = Object.fromEntries(r.body.results.map((x: { eventId: string; status: string }) => [x.eventId, x.status]));
    assert.equal(byId[evtNew.eventId], "duplicate");
    assert.equal(byId[evtTooOld.eventId], "too_old");
    assert.equal(byId[evtInvalid.eventId], "error");
    assert.equal(byId[evtFresh.eventId], "inserted");
  });

  // ── TS-SE-11: Batch > 100 eventos → 400 ──────────────────────────────────────

  test("TS-SE-11: batch of 101 events → 400", async () => {
    const events = Array.from({ length: 101 }, (_, i) =>
      validEvent({ eventId: `bulk-${SUFFIX}-${i}` }),
    );
    const r = await syncEventsRequest({ events });
    assert.equal(r.status, 400);
  });

  // ── TS-SE-12: Separação temporal occurredAt vs createdAt ──────────────────────

  test("TS-SE-12: occurredAt = deviceTimestamp, createdAt = server reception time", async () => {
    // Device timestamp is exactly 2 hours in the past
    const deviceTs = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const evt = validEvent({ deviceTimestamp: deviceTs.toISOString() });

    const beforeInsert = new Date();
    const r = await syncEventsRequest({ events: [evt] });
    const afterInsert = new Date();

    assert.equal(r.status, 207);
    assert.equal(r.body.results[0].status, "inserted");
    const dbId: number = r.body.results[0].eventDbId;

    const row = await testPrisma.vehicleEvent.findUnique({
      where: { id: dbId },
      select: { occurredAt: true, createdAt: true },
    });

    assert.ok(row, "Event row must exist");

    // occurredAt should match deviceTimestamp within 1 second
    const occurredAtDiff = Math.abs(row.occurredAt.getTime() - deviceTs.getTime());
    assert.ok(occurredAtDiff < 1000, `occurredAt should equal deviceTimestamp (diff=${occurredAtDiff}ms)`);

    // createdAt should be between beforeInsert and afterInsert (server time)
    assert.ok(
      row.createdAt >= beforeInsert && row.createdAt <= afterInsert,
      `createdAt (${row.createdAt.toISOString()}) must be server reception time`,
    );

    // Temporal separation: occurredAt must be significantly earlier than createdAt
    const separationMs = row.createdAt.getTime() - row.occurredAt.getTime();
    assert.ok(
      separationMs > 90 * 60 * 1000,
      `Expected ≥90 min separation (occurredAt is ~2h ago), got ${separationMs}ms`,
    );
  });

  // ── TS-SE-13: Idempotência concorrente com advisory lock ──────────────────────

  test("TS-SE-13: 8 concurrent requests with same eventId → exactly 1 DB record (advisory lock)", async () => {
    const evt = validEvent();

    // Fire 8 concurrent HTTP requests with the same eventId
    const requests = Array.from({ length: 8 }, () =>
      syncEventsRequest({ events: [evt] }),
    );
    const responses = await Promise.all(requests);

    // All should return 207
    for (const r of responses) {
      assert.equal(r.status, 207, `Unexpected status: ${JSON.stringify(r.body)}`);
    }

    // Count inserted vs duplicate across all responses
    const statuses = responses.flatMap((r) =>
      (r.body.results as Array<{ status: string }>).map((x) => x.status),
    );
    const insertedCount = statuses.filter((s) => s === "inserted").length;
    const duplicateCount = statuses.filter((s) => s === "duplicate").length;

    assert.equal(insertedCount, 1, `Exactly 1 inserted (got ${insertedCount})`);
    assert.equal(duplicateCount, 7, `Exactly 7 duplicates (got ${duplicateCount})`);

    // Confirm exactly 1 record in DB
    const dbCount = await testPrisma.vehicleEvent.count({
      where: {
        vehicleId,
        metadata: { path: ["eventId"], equals: evt.eventId },
      },
    });
    assert.equal(dbCount, 1, `DB must have exactly 1 record for this eventId (got ${dbCount})`);
  });

  // ── TS-SE-14: Sequências fora de ordem todas aceites ─────────────────────────

  test("TS-SE-14: out-of-order sequenceNumbers all accepted, lastConfirmedSequence = max", async () => {
    // Send 5 events with non-contiguous, out-of-order sequenceNumbers
    const events = [5, 3, 1, 4, 2].map((sn) =>
      validEvent({ sequenceNumber: sn, eventId: `TS14-${SUFFIX}-sn${sn}` }),
    );

    const r = await syncEventsRequest({ events });

    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 5, "All 5 out-of-order events must be inserted");
    assert.equal(r.body.results.length, 5);

    // All statuses must be "inserted"
    for (const item of r.body.results) {
      assert.equal(item.status, "inserted", `Expected inserted, got ${item.status} for ${item.eventId}`);
    }

    // lastConfirmedSequence must be the highest sequenceNumber in the batch
    assert.equal(r.body.lastConfirmedSequence, 5, "lastConfirmedSequence must be the highest sn");
  });

  // ── TS-SE-15: serverTimestamp presente na resposta ────────────────────────────

  test("TS-SE-15: serverTimestamp present and valid ISO 8601 in 207 response", async () => {
    const evt = validEvent();
    const before = new Date();
    const r = await syncEventsRequest({ events: [evt] });
    const after = new Date();

    assert.equal(r.status, 207);
    assert.ok(typeof r.body.serverTimestamp === "string", "serverTimestamp must be a string");

    const ts = new Date(r.body.serverTimestamp);
    assert.ok(!isNaN(ts.getTime()), "serverTimestamp must be a valid date");
    assert.ok(ts >= before && ts <= after, "serverTimestamp must be within the request window");
  });

  // ── TS-SE-16 a TS-SE-24: Política temporal por camadas (7/90 dias) ────────────

  // TS-SE-16: Evento recente (<7 dias) → inserido sem aviso
  test("TS-SE-16: event < 7 days old → inserted with no warning field", async () => {
    // 1 minute ago — well within 7-day window
    const evt = validEvent({ deviceTimestamp: new Date(Date.now() - 60_000).toISOString() });
    const r = await syncEventsRequest({ events: [evt] }, token2);

    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 1);
    assert.equal(r.body.results[0].status, "inserted");
    assert.equal(r.body.results[0].warning, undefined, "No warning for recent events");
  });

  // TS-SE-17: Evento com exatamente 7 dias (menos 1 s) → inserido sem aviso
  test("TS-SE-17: event exactly at 7-day boundary (minus 1s) → inserted, no warning", async () => {
    // 1 second less than 7 days — must NOT trigger warning
    const ts = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000 + 1000).toISOString();
    const evt = validEvent({ deviceTimestamp: ts });
    const r = await syncEventsRequest({ events: [evt] }, token2);

    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 1);
    assert.equal(r.body.results[0].status, "inserted");
    assert.equal(r.body.results[0].warning, undefined, "No warning at 7-day boundary");
  });

  // TS-SE-18: Evento com mais de 7 dias → inserido com warning: true
  test("TS-SE-18: event > 7 days old → inserted with warning: true", async () => {
    // 8 days ago — in the 7–90 day warning zone
    const ts = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const evt = validEvent({ deviceTimestamp: ts });
    const r = await syncEventsRequest({ events: [evt] }, token2);

    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 1);
    assert.equal(r.body.results[0].status, "inserted");
    assert.equal(r.body.results[0].warning, true, "warning must be true for 8-day-old event");
  });

  // TS-SE-19: Evento com 30 dias (antes rejeitado, agora aceite com aviso)
  test("TS-SE-19: event 30 days old (previously rejected) → now inserted with warning: true", async () => {
    const ts = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const evt = validEvent({ deviceTimestamp: ts });
    const r = await syncEventsRequest({ events: [evt] }, token2);

    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 1, "30-day event must now be accepted");
    assert.equal(r.body.results[0].status, "inserted");
    assert.equal(r.body.results[0].warning, true, "warning must be true for 30-day-old event");
  });

  // TS-SE-20: Evento com exatamente 90 dias (menos 1 s) → inserido com aviso
  test("TS-SE-20: event at 90-day boundary (minus 1s) → inserted with warning: true", async () => {
    // 1 second less than 90 days — must be accepted with warning
    const ts = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000 + 1000).toISOString();
    const evt = validEvent({ deviceTimestamp: ts });
    const r = await syncEventsRequest({ events: [evt] }, token2);

    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 1, "Event just under 90 days must be accepted");
    assert.equal(r.body.results[0].status, "inserted");
    assert.equal(r.body.results[0].warning, true, "warning must be true near 90-day limit");
  });

  // TS-SE-21: Evento com mais de 90 dias → too_old (rejeitado)
  test("TS-SE-21: event > 90 days old → per-item too_old", async () => {
    const ts = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString();
    const evt = validEvent({ deviceTimestamp: ts });
    const r = await syncEventsRequest({ events: [evt] }, token2);

    assert.equal(r.status, 207);
    assert.equal(r.body.too_old, 1);
    assert.equal(r.body.results[0].status, "too_old");
  });

  // TS-SE-22: Evento antigo aceite com aviso → gravado na base de dados
  test("TS-SE-22: old event accepted with warning → persisted in DB", async () => {
    const ts = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    const evt = validEvent({ deviceTimestamp: ts.toISOString() });
    const r = await syncEventsRequest({ events: [evt] }, token2);

    assert.equal(r.status, 207);
    assert.equal(r.body.results[0].status, "inserted");
    assert.equal(r.body.results[0].warning, true);

    const dbId: number = r.body.results[0].eventDbId;
    const row = await testPrisma.vehicleEvent.findUnique({
      where: { id: dbId },
      select: { occurredAt: true },
    });
    assert.ok(row, "Event must exist in DB");
    const diff = Math.abs(row.occurredAt.getTime() - ts.getTime());
    assert.ok(diff < 1000, `occurredAt must match deviceTimestamp (diff=${diff}ms)`);
  });

  // TS-SE-23: Evento antigo com aviso reenviado → duplicate (sem aviso)
  test("TS-SE-23: old event with warning resent → duplicate (no warning in duplicate result)", async () => {
    const ts = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    const evt = validEvent({ deviceTimestamp: ts });

    const r1 = await syncEventsRequest({ events: [evt] }, token2);
    assert.equal(r1.body.results[0].status, "inserted");
    assert.equal(r1.body.results[0].warning, true);

    const r2 = await syncEventsRequest({ events: [evt] }, token2);
    assert.equal(r2.status, 207);
    assert.equal(r2.body.results[0].status, "duplicate");
    assert.equal(r2.body.results[0].warning, undefined, "duplicate has no warning field");
  });

  // TS-SE-24: Batch com evento recente, evento com aviso e evento too_old
  test("TS-SE-24: batch with recent + warned + too_old events → correct per-item results", async () => {
    const evtRecent = validEvent(); // < 7 days, no warning
    const evtWarned = validEvent({ deviceTimestamp: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString() }); // 10 days, warning
    const evtTooOld = validEvent({ deviceTimestamp: new Date(Date.now() - 95 * 24 * 60 * 60 * 1000).toISOString() }); // 95 days, too_old

    const r = await syncEventsRequest({ events: [evtRecent, evtWarned, evtTooOld] }, token2);

    assert.equal(r.status, 207);
    assert.equal(r.body.inserted, 2, "2 events should be inserted");
    assert.equal(r.body.too_old, 1, "1 event should be too_old");

    const byId = Object.fromEntries(
      (r.body.results as Array<{ eventId: string; status: string; warning?: boolean }>).map((x) => [x.eventId, x]),
    );

    assert.equal(byId[evtRecent.eventId].status, "inserted");
    assert.equal(byId[evtRecent.eventId].warning, undefined, "recent event has no warning");

    assert.equal(byId[evtWarned.eventId].status, "inserted");
    assert.equal(byId[evtWarned.eventId].warning, true, "10-day event must have warning");

    assert.equal(byId[evtTooOld.eventId].status, "too_old");
  });
});
