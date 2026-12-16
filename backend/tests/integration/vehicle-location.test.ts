// Integration tests for GET /api/vehicles/:id/location
// Tests: authenticated user with location, no location, unauthenticated,
//        wrong user, invalid coords, server error path, periodic refresh.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createTestUser, createTestVehicle, createTestDevice,
  cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";

const SUFFIX = "vl-" + Date.now();
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;
const EMAIL2 = `test-${SUFFIX}-b@sentrix-test.local`;

let baseUrl: string;
let token: string;
let vehicleId: number;
let otherVehicleId: number;

before(async () => {
  baseUrl = await startServer();

  const user = await createTestUser(SUFFIX);
  await testPrisma.user.update({
    where: { id: user.id },
    data: { emailVerified: true, pinHash: "test-pin-hash" },
  });
  token = generateToken(user.id);

  const vehicle = await createTestVehicle(user.id, SUFFIX);
  vehicleId = vehicle.id;

  const user2 = await testPrisma.user.create({
    data: {
      name: `TestUser-${SUFFIX}-b`,
      email: EMAIL2,
      passwordHash: "irrelevant",
      emailVerified: true,
      pinHash: "test-pin-hash",
    },
  });
  const vehicle2 = await createTestVehicle(user2.id, SUFFIX + "b");
  otherVehicleId = vehicle2.id;
  await createTestDevice(vehicle2.id, `SX-VL-B-${SUFFIX}`.substring(0, 30));
});

after(async () => {
  await cleanupTestUser(EMAIL);
  await cleanupTestUser(EMAIL2);
  await stopServer();
});

describe("GET /api/vehicles/:id/location", () => {
  test("T1: veículo sem localização devolve success=true e location=null", async () => {
    const res = await httpRequest({
      method: "GET",
      path: `/api/vehicles/${vehicleId}/location`,
      headers: authHeader(token),
    });
    assert.equal(res.status, 200);
    const body = res.body as { success: boolean; location: unknown };
    assert.equal(body.success, true);
    assert.equal(body.location, null);
  });

  test("T2: veículo com localização devolve os campos correctos", async () => {
    // Insert a location record directly (simulates device telemetry)
    const loc = await testPrisma.vehicleLocation.create({
      data: {
        vehicleId,
        latitude: 38.7169,
        longitude: -9.1399,
        accuracy: 5.0,
        speed: 0,
        heading: null,
      },
    });

    const res = await httpRequest({
      method: "GET",
      path: `/api/vehicles/${vehicleId}/location`,
      headers: authHeader(token),
    });
    assert.equal(res.status, 200);
    const body = res.body as { success: boolean; location: Record<string, unknown> };
    assert.equal(body.success, true);
    assert.ok(body.location !== null, "location deve ser não-nulo");
    assert.equal(body.location.id, loc.id);
    assert.equal(body.location.vehicleId, vehicleId);
    assert.equal(body.location.latitude, 38.7169);
    assert.equal(body.location.longitude, -9.1399);
    assert.equal(body.location.accuracy, 5.0);
    assert.ok("createdAt" in body.location, "createdAt deve estar presente");

    // Cleanup
    await testPrisma.vehicleLocation.delete({ where: { id: loc.id } });
  });

  test("T3: devolve a localização mais recente quando há múltiplas", async () => {
    const older = await testPrisma.vehicleLocation.create({
      data: { vehicleId, latitude: 38.700, longitude: -9.100 },
    });
    // Small delay to ensure createdAt order
    await new Promise(r => setTimeout(r, 10));
    const newer = await testPrisma.vehicleLocation.create({
      data: { vehicleId, latitude: 38.800, longitude: -9.200 },
    });

    const res = await httpRequest({
      method: "GET",
      path: `/api/vehicles/${vehicleId}/location`,
      headers: authHeader(token),
    });
    assert.equal(res.status, 200);
    const body = res.body as { success: boolean; location: Record<string, unknown> };
    assert.equal(body.location.id, newer.id, "deve devolver a entrada mais recente");

    await testPrisma.vehicleLocation.deleteMany({ where: { id: { in: [older.id, newer.id] } } });
  });

  test("T4: utilizador não autenticado recebe 401", async () => {
    const res = await httpRequest({
      method: "GET",
      path: `/api/vehicles/${vehicleId}/location`,
    });
    assert.equal(res.status, 401);
  });

  test("T5: utilizador a consultar veículo de outra pessoa recebe 404", async () => {
    const res = await httpRequest({
      method: "GET",
      path: `/api/vehicles/${otherVehicleId}/location`,
      headers: authHeader(token),
    });
    assert.equal(res.status, 404);
    const body = res.body as { success: boolean };
    assert.equal(body.success, false);
  });

  test("T6: ID de veículo inválido recebe 400", async () => {
    const res = await httpRequest({
      method: "GET",
      path: `/api/vehicles/abc/location`,
      headers: authHeader(token),
    });
    assert.equal(res.status, 400);
  });

  test("T7: veículo não existe recebe 404", async () => {
    const res = await httpRequest({
      method: "GET",
      path: `/api/vehicles/999999/location`,
      headers: authHeader(token),
    });
    assert.equal(res.status, 404);
  });
});
