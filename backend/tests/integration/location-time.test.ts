// Fiabilidade temporal: medição, receção, armazenamento e sincronização atrasada.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createTestVehicle, createTestDevice, provisionDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";

const STAMP = Date.now();
const SUFFIX = `lt-${STAMP}`;
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let userToken: string;
let userId: number;

async function newVehicleWithDevice(name: string) {
  const vehicle = await createTestVehicle(userId, `${STAMP}${name}`);
  const device = await createTestDevice(vehicle.id, `SX-${name}-${String(STAMP).slice(-8)}`);
  const token = await provisionDevice(device.id);
  return { vehicleId: vehicle.id, deviceId: device.id, token };
}

function position(id: string, ageMs: number, latitude = 38.7) {
  return {
    positionId: id,
    deviceTimestamp: new Date(Date.now() - ageMs).toISOString(),
    latitude,
    longitude: -9.1,
  };
}

function sendSync(token: string, positions: unknown[]) {
  return httpRequest({ method: "POST", path: "/api/telemetry/sync", headers: authHeader(token), body: { positions } });
}

function sendLive(token: string, body: unknown) {
  return httpRequest({ method: "POST", path: "/api/telemetry/location", headers: authHeader(token), body });
}

interface LocationBody {
  location: {
    latitude: number;
    measuredAt: string;
    measuredAtSource: string;
    receivedAt: string;
    createdAt: string;
    source: string;
    freshness: string;
    delayedSync: boolean;
    deliveryDelayMs: number;
    ageMs: number;
  } | null;
  serverTime: string;
  recentThresholdMs: number;
  device: { lastSyncAt: string | null; lastGnssAt: string | null } | null;
}

async function latest(vehicleId: number): Promise<LocationBody> {
  const res = await httpRequest({ method: "GET", path: `/api/vehicles/${vehicleId}/location`, headers: authHeader(userToken) });
  assert.equal(res.status, 200);
  return res.body as LocationBody;
}

before(async () => {
  await startServer();
  const user = await createActiveTestUser(SUFFIX);
  userId = user.id;
  userToken = generateToken(user.id);
});

after(async () => {
  await testPrisma.device.deleteMany({ where: { vehicle: { userId } } });
  await cleanupTestUser(EMAIL);
  await stopServer();
});

describe("Ordem e atualidade da localização", () => {
  test("L01: posição antiga sincronizada agora não parece atual", async () => {
    const { vehicleId, token } = await newVehicleWithDevice("LA");
    assert.equal((await sendSync(token, [position("old-1", 3 * HOUR)])).status, 207);

    const { location } = await latest(vehicleId);
    assert.equal(location?.freshness, "STALE");
    assert.equal(location?.delayedSync, true);
    assert.equal(location?.measuredAtSource, "DEVICE");
    assert.ok(location!.deliveryDelayMs > 2 * HOUR);
  });

  test("L02: sincronização atrasada não substitui uma posição mais recente", async () => {
    const { vehicleId, token } = await newVehicleWithDevice("LB");
    assert.equal((await sendLive(token, position("live-1", 5_000, 41))).status, 201);
    assert.equal((await sendSync(token, [position("old-2", 2 * HOUR, 30)])).status, 207);

    const { location } = await latest(vehicleId);
    assert.equal(location?.latitude, 41, "continua a mostrar a medição mais recente");
    assert.equal(location?.freshness, "RECENT");
    assert.equal(location?.delayedSync, false);
  });

  test("L03: dentro do mesmo lote fica a posição medida mais tarde", async () => {
    const { vehicleId, token } = await newVehicleWithDevice("LC");
    await sendSync(token, [
      position("b-1", 10 * MINUTE, 11),
      position("b-2", 30 * MINUTE, 12),
      position("b-3", 20 * MINUTE, 13),
    ]);
    assert.equal((await latest(vehicleId)).location?.latitude, 11);
  });

  test("L04: mesma hora de medição desempata de forma estável pelo id", async () => {
    const { vehicleId, token } = await newVehicleWithDevice("LD");
    const at = new Date(Date.now() - 30_000).toISOString();
    await sendLive(token, { positionId: "same-1", deviceTimestamp: at, latitude: 21, longitude: -9 });
    await sendLive(token, { positionId: "same-2", deviceTimestamp: at, latitude: 22, longitude: -9 });
    assert.equal((await latest(vehicleId)).location?.latitude, 22);
  });

  test("L05: distingue medição, receção e armazenamento", async () => {
    const { vehicleId, token } = await newVehicleWithDevice("LE");
    const measuredAt = new Date(Date.now() - 20 * MINUTE).toISOString();
    await sendSync(token, [{ positionId: "t-1", deviceTimestamp: measuredAt, latitude: 1, longitude: 1 }]);

    const { location } = await latest(vehicleId);
    assert.equal(location?.measuredAt, measuredAt);
    assert.notEqual(location?.receivedAt, location?.measuredAt);
    assert.ok(new Date(location!.receivedAt).getTime() <= new Date(location!.createdAt).getTime() + 1000);
  });

  test("L06: a sincronização atualiza lastSyncAt; a posição em direto não", async () => {
    const live = await newVehicleWithDevice("LF");
    await sendLive(live.token, position("live-2", 1000));
    assert.equal((await latest(live.vehicleId)).device?.lastSyncAt, null);

    const synced = await newVehicleWithDevice("LG");
    await sendSync(synced.token, [position("sync-1", 10 * MINUTE)]);
    assert.ok((await latest(synced.vehicleId)).device?.lastSyncAt);
  });

  test("L07: sincronização antiga não faz recuar lastGnssAt", async () => {
    const { vehicleId, token, deviceId } = await newVehicleWithDevice("LH");
    await sendLive(token, position("live-3", 1000));
    const before = await testPrisma.device.findUnique({ where: { id: deviceId } });
    await sendSync(token, [position("old-3", HOUR)]);
    const after = await testPrisma.device.findUnique({ where: { id: deviceId } });
    assert.equal(after?.lastGnssAt?.getTime(), before?.lastGnssAt?.getTime());
    assert.ok(vehicleId > 0);
  });

  test("L08: posição manual é identificada e usa a hora de receção", async () => {
    const vehicle = await createTestVehicle(userId, `${STAMP}LI`);
    const created = await httpRequest({
      method: "POST",
      path: `/api/vehicles/${vehicle.id}/location`,
      headers: authHeader(userToken),
      body: { latitude: 38, longitude: -9 },
    });
    assert.equal(created.status, 201);

    const { location } = await latest(vehicle.id);
    assert.equal(location?.source, "MANUAL");
    assert.equal(location?.measuredAtSource, "SERVER_RECEPTION");
  });

  test("L09: linha antiga com hora no futuro não fica sempre em primeiro", async () => {
    const { vehicleId, deviceId, token } = await newVehicleWithDevice("LJ");
    await sendLive(token, position("good", 5000, 50));
    await testPrisma.vehicleLocation.create({
      data: {
        vehicleId,
        deviceId,
        positionId: "future-row",
        deviceTimestamp: new Date(Date.now() + 2 * HOUR),
        latitude: 60,
        longitude: 1,
      },
    });
    assert.equal((await latest(vehicleId)).location?.latitude, 50);
  });

  test("L10: veículo sem posição devolve location=null com a hora do servidor", async () => {
    const vehicle = await createTestVehicle(userId, `${STAMP}LK`);
    const body = await latest(vehicle.id);
    assert.equal(body.location, null);
    assert.ok(body.serverTime);
    assert.ok(body.recentThresholdMs > 0);
  });
});

describe("Validação de timestamps", () => {
  test("L11: recusa hora sem fuso horário", async () => {
    const { token } = await newVehicleWithDevice("LL");
    const res = await sendLive(token, { positionId: "tz", deviceTimestamp: "2026-11-04T10:00:00", latitude: 1, longitude: 1 });
    assert.equal(res.status, 422);
  });

  test("L12: recusa hora no futuro além da tolerância", async () => {
    const { token } = await newVehicleWithDevice("LM");
    const res = await sendLive(token, { ...position("fut", 0), deviceTimestamp: new Date(Date.now() + HOUR).toISOString() });
    assert.equal(res.status, 422);
    assert.equal((res.body as { code: string }).code, "TIMESTAMP_FUTURE");
  });

  test("L13: relógio por acertar (1970) é recusado como demasiado antigo", async () => {
    const { token } = await newVehicleWithDevice("LN");
    const res = await sendLive(token, { positionId: "epoch", deviceTimestamp: "1970-01-01T00:00:10.000Z", latitude: 1, longitude: 1 });
    assert.equal(res.status, 422);
    assert.equal((res.body as { code: string }).code, "TIMESTAMP_TOO_OLD");
  });
});

describe("Recuperação de GNSS", () => {
  async function openGnssLoss(vehicleId: number) {
    await testPrisma.vehicleEvent.create({ data: { vehicleId, type: "GNSS_LOST", source: "SERVER" } });
  }
  const recovered = (vehicleId: number) =>
    testPrisma.vehicleEvent.count({ where: { vehicleId, type: "GNSS_RECOVERED" } });

  test("L14: posições antigas não declaram o GNSS recuperado", async () => {
    const { vehicleId, token } = await newVehicleWithDevice("LO");
    await openGnssLoss(vehicleId);
    await sendSync(token, [position("r-1", HOUR)]);
    assert.equal(await recovered(vehicleId), 0);
  });

  test("L15: uma medição recente declara o GNSS recuperado", async () => {
    const { vehicleId, token } = await newVehicleWithDevice("LP");
    await openGnssLoss(vehicleId);
    await sendSync(token, [position("r-2", 5000)]);
    assert.equal(await recovered(vehicleId), 1);
  });
});
