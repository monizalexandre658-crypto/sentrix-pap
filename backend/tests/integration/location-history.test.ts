// A API corre em sentrix_test (helpers.ts).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  TEST_DB_URL,
  authHeader,
  cleanupTestUser,
  createActiveTestUser,
  httpRequest,
  startServer,
  stopServer,
  testPrisma,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";

const STAMP = Date.now().toString().slice(-7);
const emails: string[] = [];
const HOUR = 3_600_000;
const base = Date.now() - 48 * HOUR;
let token = "";
let otherToken = "";
let vehicleId = 0;

interface Row { latitude: number; measuredAt: string }
interface Reply { locations: Row[]; truncated: boolean; message?: string }

function history(query: string, auth: string | null = token, id = vehicleId) {
  return httpRequest({
    method: "GET",
    path: `/api/vehicles/${id}/location/history${query}`,
    headers: auth ? authHeader(auth) : {},
  });
}

const range = (fromMs: number, toMs: number) =>
  `?from=${encodeURIComponent(new Date(fromMs).toISOString())}&to=${encodeURIComponent(new Date(toMs).toISOString())}`;

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  await startServer();
  const user = await createActiveTestUser(`hist${STAMP}`);
  const other = await createActiveTestUser(`histo${STAMP}`);
  emails.push(user.email, other.email);
  token = generateToken(user.id);
  otherToken = generateToken(other.id);

  const vehicle = await testPrisma.vehicle.create({
    data: { brand: "Seat", model: "Ibiza", plate: `HS${STAMP}`, userId: user.id },
  });
  vehicleId = vehicle.id;

  // Inseridas fora de ordem, de propósito.
  for (const hours of [3, 0, 2, 1, 30]) {
    const when = new Date(base + hours * HOUR);
    await testPrisma.vehicleLocation.create({
      data: { vehicleId, latitude: 41 + hours / 100, longitude: -8.6, deviceTimestamp: when, receivedAt: when },
    });
  }
});

after(async () => {
  await testPrisma.vehicleLocation.deleteMany({ where: { vehicleId } });
  for (const email of emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("histórico por período", () => {
  test("devolve só o período pedido, por ordem de medição", async () => {
    const { status, body } = await history(range(base, base + 4 * HOUR));
    assert.equal(status, 200);
    const { locations, truncated } = body as Reply;
    assert.deepEqual(locations.map((row) => row.latitude), [41, 41.01, 41.02, 41.03]);
    assert.equal(truncated, false);
  });

  test("o fim do período não está incluído", async () => {
    const { body } = await history(range(base, base + HOUR));
    assert.deepEqual((body as Reply).locations.map((row) => row.latitude), [41]);
  });

  test("usa a hora da medição, não a hora em que chegou", async () => {
    const measured = new Date(base + 10 * HOUR);
    await testPrisma.vehicleLocation.create({
      data: { vehicleId, latitude: 42, longitude: -8.6, deviceTimestamp: measured, receivedAt: new Date() },
    });
    const { body } = await history(range(base + 9 * HOUR, base + 11 * HOUR));
    assert.deepEqual((body as Reply).locations.map((row) => row.latitude), [42]);
  });

  test("período sem posições", async () => {
    const { status, body } = await history(range(base - 10 * HOUR, base - 5 * HOUR));
    assert.equal(status, 200);
    assert.deepEqual((body as Reply).locations, []);
  });

  test("sem datas, mantém o comportamento anterior", async () => {
    const { status, body } = await history("");
    assert.equal(status, 200);
    assert.ok((body as { locations: Row[] }).locations.length >= 5);
  });
});

describe("validação e acesso", () => {
  test("recusa datas inválidas, invertidas, incompletas ou um período demasiado longo", async () => {
    assert.equal((await history("?from=ontem&to=hoje")).status, 400);
    assert.equal((await history(range(base + HOUR, base))).status, 400);
    assert.equal((await history(`?from=${encodeURIComponent(new Date(base).toISOString())}`)).status, 400);
    assert.equal((await history(range(base, base + 32 * 24 * HOUR))).status, 400);
  });

  test("sem autenticação", async () => {
    assert.equal((await history(range(base, base + HOUR), null)).status, 401);
  });

  test("veículo de outro utilizador: 404, sem revelar posições", async () => {
    const { status, body } = await history(range(base, base + 4 * HOUR), otherToken);
    assert.equal(status, 404);
    assert.equal((body as Reply).locations, undefined);
  });
});
