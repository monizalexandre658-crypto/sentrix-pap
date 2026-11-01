import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  validateDeviceTimestamp,
  validateHeartbeatTimestamp,
  validateLocationFields,
  validateDiscardedPositions,
} from "../../src/services/telemetry/telemetry-validation.js";

describe("validateDeviceTimestamp", () => {
  test("valid ISO UTC timestamp is accepted", () => {
    const ts = new Date(Date.now() - 60_000).toISOString();
    const r = validateDeviceTimestamp(ts);
    assert.ok(r.ok, "should be ok");
  });

  test("missing timestamp is rejected", () => {
    const r = validateDeviceTimestamp(undefined);
    assert.ok(!r.ok);
    assert.equal(r.code, "VALIDATION_ERROR");
  });

  test("empty string is rejected", () => {
    const r = validateDeviceTimestamp("");
    assert.ok(!r.ok);
    assert.equal(r.code, "VALIDATION_ERROR");
  });

  test("non-date string is rejected", () => {
    const r = validateDeviceTimestamp("not-a-date");
    assert.ok(!r.ok);
    assert.equal(r.code, "VALIDATION_ERROR");
  });

  test("month 13 date is rejected (truly invalid)", () => {
    // new Date("2026-13-01") → Invalid Date in V8
    const r = validateDeviceTimestamp("2026-13-01T00:00:00.000Z");
    assert.ok(!r.ok);
    assert.equal(r.code, "VALIDATION_ERROR");
  });

  test("Feb 30 overflows in V8 → treated as old date → TIMESTAMP_TOO_OLD", () => {
    // V8 overflows 2026-02-30 to 2026-03-02; that is ~8 months ago → too old
    const r = validateDeviceTimestamp("2026-02-30T00:00:00.000Z");
    assert.ok(!r.ok);
    assert.equal(r.code, "TIMESTAMP_TOO_OLD");
  });

  test("timestamp older than 72h is TIMESTAMP_TOO_OLD", () => {
    const old = new Date(Date.now() - 73 * 60 * 60 * 1000).toISOString();
    const r = validateDeviceTimestamp(old);
    assert.ok(!r.ok);
    assert.equal(r.code, "TIMESTAMP_TOO_OLD");
  });

  test("timestamp 71h old is accepted", () => {
    const ts = new Date(Date.now() - 71 * 60 * 60 * 1000).toISOString();
    const r = validateDeviceTimestamp(ts);
    assert.ok(r.ok);
  });

  test("timestamp 6 minutes in future is TIMESTAMP_FUTURE", () => {
    const future = new Date(Date.now() + 6 * 60 * 1000).toISOString();
    const r = validateDeviceTimestamp(future);
    assert.ok(!r.ok);
    assert.equal(r.code, "TIMESTAMP_FUTURE");
  });

  test("timestamp 4 minutes in future is accepted (tolerance)", () => {
    const future = new Date(Date.now() + 4 * 60 * 1000).toISOString();
    const r = validateDeviceTimestamp(future);
    assert.ok(r.ok);
  });
});

describe("validateHeartbeatTimestamp", () => {
  test("timestamp 14 minutes old is accepted", () => {
    const ts = new Date(Date.now() - 14 * 60 * 1000).toISOString();
    const r = validateHeartbeatTimestamp(ts);
    assert.ok(r.ok);
  });

  test("timestamp 16 minutes old is TIMESTAMP_TOO_OLD", () => {
    const ts = new Date(Date.now() - 16 * 60 * 1000).toISOString();
    const r = validateHeartbeatTimestamp(ts);
    assert.ok(!r.ok);
    assert.equal(r.code, "TIMESTAMP_TOO_OLD");
  });
});

describe("validateLocationFields", () => {
  const SERIAL = "SX-001";

  function validBody(overrides: object = {}) {
    return {
      positionId: "POS-001",
      deviceTimestamp: new Date(Date.now() - 1000).toISOString(),
      latitude: 38.7,
      longitude: -9.1,
      ...overrides,
    };
  }

  test("valid body is accepted", () => {
    const r = validateLocationFields(validBody(), SERIAL);
    assert.ok(r.ok);
  });

  test("deviceSerial mismatch is rejected", () => {
    const r = validateLocationFields(validBody({ deviceSerial: "OTHER" }), SERIAL);
    assert.ok(!r.ok);
  });

  test("deviceSerial matching is accepted", () => {
    const r = validateLocationFields(validBody({ deviceSerial: SERIAL }), SERIAL);
    assert.ok(r.ok);
  });

  test("missing positionId is rejected", () => {
    const r = validateLocationFields(validBody({ positionId: undefined }), SERIAL);
    assert.ok(!r.ok);
  });

  test("positionId > 64 chars is rejected", () => {
    const r = validateLocationFields(validBody({ positionId: "A".repeat(65) }), SERIAL);
    assert.ok(!r.ok);
  });

  test("positionId with special chars is rejected", () => {
    const r = validateLocationFields(validBody({ positionId: "POS 001" }), SERIAL);
    assert.ok(!r.ok);
  });

  test("latitude 91 is rejected", () => {
    const r = validateLocationFields(validBody({ latitude: 91 }), SERIAL);
    assert.ok(!r.ok);
  });

  test("latitude -90 is accepted (boundary)", () => {
    const r = validateLocationFields(validBody({ latitude: -90 }), SERIAL);
    assert.ok(r.ok);
  });

  test("longitude 181 is rejected", () => {
    const r = validateLocationFields(validBody({ longitude: 181 }), SERIAL);
    assert.ok(!r.ok);
  });

  test("speed 301 km/h is rejected", () => {
    const r = validateLocationFields(validBody({ speed: 301 }), SERIAL);
    assert.ok(!r.ok);
  });

  test("speed 300 km/h is accepted (boundary)", () => {
    const r = validateLocationFields(validBody({ speed: 300 }), SERIAL);
    assert.ok(r.ok);
  });

  test("heading 360 is rejected (must be < 360)", () => {
    const r = validateLocationFields(validBody({ heading: 360 }), SERIAL);
    assert.ok(!r.ok);
  });

  test("heading 359.9 is accepted", () => {
    const r = validateLocationFields(validBody({ heading: 359.9 }), SERIAL);
    assert.ok(r.ok);
  });

  test("hdop 0 is rejected (must be > 0)", () => {
    const r = validateLocationFields(validBody({ hdop: 0 }), SERIAL);
    assert.ok(!r.ok);
  });

  test("satellites -1 is rejected", () => {
    const r = validateLocationFields(validBody({ satellites: -1 }), SERIAL);
    assert.ok(!r.ok);
  });

  test("satellites 1.5 (non-integer) is rejected", () => {
    const r = validateLocationFields(validBody({ satellites: 1.5 }), SERIAL);
    assert.ok(!r.ok);
  });

  test("accuracy -1 is rejected", () => {
    const r = validateLocationFields(validBody({ accuracy: -1 }), SERIAL);
    assert.ok(!r.ok);
  });

  test("all optional fields valid", () => {
    const r = validateLocationFields(
      validBody({ accuracy: 5.0, speed: 60, heading: 90, hdop: 1.5, satellites: 8 }),
      SERIAL,
    );
    assert.ok(r.ok);
    if (r.ok) {
      assert.equal(r.data.accuracy, 5.0);
      assert.equal(r.data.speed, 60);
      assert.equal(r.data.heading, 90);
      assert.equal(r.data.hdop, 1.5);
      assert.equal(r.data.satellites, 8);
    }
  });

  test("NaN latitude is rejected", () => {
    const r = validateLocationFields(validBody({ latitude: NaN }), SERIAL);
    assert.ok(!r.ok);
  });

  test("Infinity longitude is rejected", () => {
    const r = validateLocationFields(validBody({ longitude: Infinity }), SERIAL);
    assert.ok(!r.ok);
  });
});

describe("validateDiscardedPositions", () => {
  test("undefined is accepted (optional field)", () => {
    const r = validateDiscardedPositions(undefined);
    assert.ok(r.ok);
  });

  test("0 is accepted", () => {
    const r = validateDiscardedPositions(0);
    assert.ok(r.ok);
  });

  test("1000000 is accepted (upper boundary)", () => {
    const r = validateDiscardedPositions(1_000_000);
    assert.ok(r.ok);
  });

  test("1000001 is rejected", () => {
    const r = validateDiscardedPositions(1_000_001);
    assert.ok(!r.ok);
  });

  test("-1 is rejected", () => {
    const r = validateDiscardedPositions(-1);
    assert.ok(!r.ok);
  });

  test("1.5 (non-integer) is rejected", () => {
    const r = validateDiscardedPositions(1.5);
    assert.ok(!r.ok);
  });
});
