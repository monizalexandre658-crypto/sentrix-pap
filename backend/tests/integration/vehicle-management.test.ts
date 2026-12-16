// Gestão de veículos: campos novos, edição permitida, propriedade e isolamento entre utilizadores.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createClaimableDevice, createTestVehicle,
  cleanupTestUser, cleanupTestDevice, cleanupAuditLogs, httpRequest, registerVehicle, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";

const STAMP = Date.now();
const TS = String(STAMP).slice(-7);
const SUFFIX = `vm-${STAMP}`;
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;
const EMAIL_OTHER = `test-${SUFFIX}-o@sentrix-test.local`;

let token: string;
let otherToken: string;
let userId: number;
let otherId: number;
const serials: string[] = [];

async function createVehicle(name: string, extra: Record<string, unknown> = {}) {
  const serial = `SX-VM${name}-${TS}`;
  serials.push(serial);
  const device = await createClaimableDevice(serial);
  return registerVehicle({
    headers: authHeader(token),
    body: {
      brand: "Peugeot",
      model: "208",
      plate: `M${name}${TS}`,
      deviceSerial: device.serial,
      claimCode: device.code,
      ...extra,
    },
  });
}

before(async () => {
  await startServer();
  const user = await createActiveTestUser(SUFFIX);
  const other = await createActiveTestUser(`${SUFFIX}-o`);
  userId = user.id;
  otherId = other.id;
  token = generateToken(user.id);
  otherToken = generateToken(other.id);
});

after(async () => {
  for (const serial of serials) await cleanupTestDevice(serial).catch(() => {});
  await cleanupAuditLogs({ userIds: [userId, otherId] });
  await cleanupTestUser(EMAIL);
  await cleanupTestUser(EMAIL_OTHER);
  await stopServer();
});

interface VehicleBody {
  vehicle: {
    id: number;
    plate: string;
    nickname: string | null;
    year: number | null;
    color: string | null;
    device?: { serial: string };
  };
}

describe("Criar veículos", () => {
  test("V01: guarda alcunha, ano e cor quando indicados", async () => {
    const res = await createVehicle("A", { nickname: "O azul", year: 2020, color: "Azul" });
    assert.equal(res.status, 201);
    const { vehicle } = res.body as VehicleBody;
    assert.equal(vehicle.nickname, "O azul");
    assert.equal(vehicle.year, 2020);
    assert.equal(vehicle.color, "Azul");
  });

  test("V02: campos opcionais ficam vazios, sem valores inventados", async () => {
    const { vehicle } = (await createVehicle("B")).body as VehicleBody;
    assert.equal(vehicle.nickname, null);
    assert.equal(vehicle.year, null);
    assert.equal(vehicle.color, null);
  });

  test("V03: a matrícula é normalizada para maiúsculas", async () => {
    const { vehicle } = (await createVehicle("C", { plate: `mc${TS}` })).body as VehicleBody;
    assert.equal(vehicle.plate, `MC${TS}`);
  });

  test("V04: valida os campos", async () => {
    assert.equal((await createVehicle("D", { brand: "" })).status, 400);
    // Num formulário tudo chega como texto; o tipo errado só pode vir num pedido JSON.
    const device = await createClaimableDevice(`SX-VME-${TS}`);
    serials.push(device.serial);
    const wrongType = await httpRequest({
      method: "POST",
      path: "/api/vehicles",
      headers: authHeader(token),
      body: { brand: "Peugeot", model: 123, plate: `ME${TS}`, deviceSerial: device.serial, claimCode: device.code },
    });
    assert.equal(wrongType.status, 400);
    assert.equal((await createVehicle("F", { plate: "!" })).status, 400);
    assert.equal((await createVehicle("G", { year: 1800 })).status, 400);
    assert.equal((await createVehicle("H", { year: 2999 })).status, 400);
    assert.equal((await createVehicle("I", { nickname: "x".repeat(41) })).status, 400);
  });

  test("V05: não aceita campos que não pertencem ao utilizador", async () => {
    const res = await createVehicle("J", { userId: otherId, trustState: "NORMAL", verificationStatus: "VERIFIED" });
    assert.equal(res.status, 201);
    const row = await testPrisma.vehicle.findUnique({ where: { id: (res.body as VehicleBody).vehicle.id } });
    assert.equal(row?.userId, userId);
    assert.equal(row?.verificationStatus, "PENDING");
  });
});

describe("Listar e consultar", () => {
  test("V06: lista vários veículos com o número de série e sem segredos", async () => {
    const res = await httpRequest({ method: "GET", path: "/api/vehicles", headers: authHeader(token) });
    const { vehicles } = res.body as { vehicles: Array<{ device: { serial: string } | null }> };
    assert.ok(vehicles.length >= 2);
    assert.ok(vehicles.every((v) => v.device?.serial));
    assert.ok(!JSON.stringify(res.body).includes("claimCode"));
    assert.ok(!JSON.stringify(res.body).includes("tokenHash"));
  });

  test("V07: outro utilizador não vê estes veículos", async () => {
    const res = await httpRequest({ method: "GET", path: "/api/vehicles", headers: authHeader(otherToken) });
    assert.deepEqual((res.body as { vehicles: unknown[] }).vehicles, []);
  });

  test("V08: o detalhe, a localização e os eventos respeitam a propriedade", async () => {
    const vehicle = await createTestVehicle(userId, `${STAMP}VO`);
    for (const path of ["", "/location", "/events"]) {
      const res = await httpRequest({ method: "GET", path: `/api/vehicles/${vehicle.id}${path}`, headers: authHeader(otherToken) });
      assert.equal(res.status, 404, path);
    }
  });
});

describe("Editar", () => {
  const update = (id: number, body: unknown, authToken = token) =>
    httpRequest({ method: "PUT", path: `/api/vehicles/${id}`, headers: authHeader(authToken), body });

  test("V09: altera só o que foi pedido", async () => {
    const { vehicle } = (await createVehicle("K", { nickname: "Antes", color: "Azul" })).body as VehicleBody;
    const res = await update(vehicle.id, { nickname: "Depois" });
    assert.equal(res.status, 200);
    const updated = (res.body as VehicleBody).vehicle;
    assert.equal(updated.nickname, "Depois");
    assert.equal(updated.color, "Azul");
    assert.equal(updated.plate, vehicle.plate);
  });

  test("V10: vazio remove a alcunha", async () => {
    const { vehicle } = (await createVehicle("L", { nickname: "Remover" })).body as VehicleBody;
    assert.equal(((await update(vehicle.id, { nickname: "" })).body as VehicleBody).vehicle.nickname, null);
  });

  test("V11: número de série e estados não são editáveis", async () => {
    const { vehicle } = (await createVehicle("M")).body as VehicleBody;
    await update(vehicle.id, { deviceSerial: "SX-OUTRO", trustState: "NORMAL", userId: otherId, verificationStatus: "VERIFIED" });
    const row = await testPrisma.vehicle.findUnique({ where: { id: vehicle.id }, include: { device: true } });
    assert.equal(row?.userId, userId);
    assert.equal(row?.verificationStatus, "PENDING");
    assert.notEqual(row?.device?.serial, "SX-OUTRO");
  });

  test("V12: matrícula repetida devolve 409 compreensível", async () => {
    const a = ((await createVehicle("N")).body as VehicleBody).vehicle;
    const b = ((await createVehicle("O")).body as VehicleBody).vehicle;
    const res = await update(b.id, { plate: a.plate });
    assert.equal(res.status, 409);
    assert.equal((res.body as { code: string }).code, "PLATE_TAKEN");
  });

  test("V13: outro utilizador não pode editar", async () => {
    const { vehicle } = (await createVehicle("P")).body as VehicleBody;
    assert.equal((await update(vehicle.id, { nickname: "Intruso" }, otherToken)).status, 404);
  });
});
