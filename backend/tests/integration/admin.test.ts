// Painel de administração (/api/admin): acesso, PIN, dispositivos e códigos, utilizadores e auditoria. Só sentrix_test.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  createActiveTestUser, createUnassociatedDevice,
  cleanupTestUser, cleanupTestDevice, cleanupAuditLogs,
  httpRequest, registerVehicle, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { hashClaimCode, normalizeClaimCode } from "../../src/lib/claim-code.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { getRedis } from "../../src/lib/redis.js";

const STAMP = Date.now();
const TS = String(STAMP).slice(-8);
const PIN = "482910";
const PASSWORD = "Adm1n-Teste!";
const suffix = (name: string) => `adm-${name}-${STAMP}`;
const emailOf = (name: string) => `test-${suffix(name)}@sentrix-test.local`;
const serials: string[] = [];
const userIds: number[] = [];
const installerEmails: string[] = [];

let admin: { id: number; token: string };
let admin2: { id: number; token: string };
let user: { id: number; token: string };
let target: { id: number; token: string };
let installer: { id: number; token: string };

type Json = Record<string, any>;
const get = (path: string, token: string) => httpRequest({ method: "GET", path, headers: authHeader(token) });
const post = (path: string, token: string, body: Json = {}) => httpRequest({ method: "POST", path, headers: authHeader(token), body });
const del = (path: string, token: string, body: Json = {}) => httpRequest({ method: "DELETE", path, headers: authHeader(token), body });

// O limite de entradas por IP (10 em 15 min) é testado à parte; aqui limpa-se antes de cada login.
async function clearAdminLoginLimit() {
  const keys = [
    ...(await getRedis().keys(`${redisNamespace()}:admin_login:*`)),
    ...(await getRedis().keys(`${redisNamespace()}:installer_login:*`)),
  ];
  if (keys.length) await getRedis().del(...keys);
}

const adminLoginReq = (body: Json) => httpRequest({ method: "POST", path: "/api/admin/auth/login", body });
const installerLoginReq = (body: Json) => httpRequest({ method: "POST", path: "/api/installer/auth/login", body });

// Entrada na administração (email, palavra-passe e PIN): devolve o token só de administração.
async function staffLogin(email: string, role: "ADMIN" | "INSTALLER" = "ADMIN"): Promise<string> {
  await clearAdminLoginLimit();
  const res = await (role === "ADMIN" ? adminLoginReq : installerLoginReq)({ email, password: PASSWORD });
  assert.equal(res.status, 200, `login admin ${email}: ${JSON.stringify(res.body)}`);
  return (res.body as Json).token;
}

// Clientes ficam com o token da app; contas da equipa com o token da administração.
async function makeUser(name: string, role: "USER" | "INSTALLER" | "ADMIN" = "USER") {
  const created = await createActiveTestUser(suffix(name), PIN);
  userIds.push(created.id);
  const { default: bcrypt } = await import("bcrypt");
  await testPrisma.user.update({ where: { id: created.id }, data: { role, passwordHash: await bcrypt.hash(PASSWORD, 4) } });
  const token = role === "USER" ? generateToken(created.id) : await staffLogin(emailOf(name), role);
  return { id: created.id, token, appToken: generateToken(created.id) };
}

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
  admin = await makeUser("admin", "ADMIN");
  admin2 = await makeUser("admin2", "ADMIN");
  user = await makeUser("user");
  target = await makeUser("target");
  installer = await makeUser("installer", "INSTALLER");
});

after(async () => {
  for (const serial of serials) await cleanupTestDevice(serial).catch(() => {});
  await cleanupAuditLogs({ userIds });
  for (const email of installerEmails) await cleanupTestUser(email);
  for (const name of ["admin", "admin2", "user", "target", "installer", "promo", "promocar", "promogoogle", "fleet", "labelowner", "login", "detailowner", "delowner", "incowner", "vehowner", "installer2", "installer3"]) await cleanupTestUser(emailOf(name));
  await stopServer();
});

describe("Acesso", () => {
  test("A01: sem sessão → 401", async () => {
    const res = await httpRequest({ method: "GET", path: "/api/admin/overview" });
    assert.equal(res.status, 401);
  });

  test("A02: token da app (cliente) → 401 em todas as rotas; nada muda", async () => {
    for (const [method, path] of [
      ["GET", "/api/admin/overview"], ["GET", "/api/admin/devices"], ["POST", "/api/admin/devices"],
      ["GET", "/api/admin/users"], ["POST", `/api/admin/users/${target.id}/suspend`], ["GET", "/api/admin/audit"],
    ]) {
      const res = await httpRequest({ method, path, headers: authHeader(user.token), body: method === "POST" ? { pin: PIN } : undefined });
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal((res.body as Json).code, "ADMIN_AUTH_REQUIRED");
    }
    const t = await testPrisma.user.findUnique({ where: { id: target.id } });
    assert.equal(t?.suspendedAt, null);
  });

  test("A03: o papel vem da base de dados — despromovido, o token de administração deixa de servir", async () => {
    const temp = await makeUser("temp", "ADMIN");
    assert.equal((await get("/api/admin/overview", temp.token)).status, 200);
    await testPrisma.user.update({ where: { id: temp.id }, data: { role: "USER" } });
    assert.equal((await get("/api/admin/overview", temp.token)).status, 401);
    await cleanupAuditLogs({ userIds: [temp.id] });
    await cleanupTestUser(emailOf("temp"));
  });

  test("A04: /api/admin/me devolve o papel, sem hashes", async () => {
    const res = await get("/api/admin/me", admin.token);
    const me = (res.body as Json).user;
    assert.equal(me.role, "ADMIN");
    assert.equal(me.pinHash, undefined);
    assert.equal(me.passwordHash, undefined);
  });
});

describe("Visão geral", () => {
  test("O01: contadores e estado do sistema", async () => {
    const res = await get("/api/admin/overview", admin.token);
    assert.equal(res.status, 200);
    const o = (res.body as Json).overview;
    assert.ok(o.users.total >= 4);
    assert.ok(o.users.admins >= 2);
    assert.equal(typeof o.devices.online, "number");
    assert.equal(o.system.database, true);
    assert.equal(o.system.redis, true);
  });
});

describe("Dispositivos e códigos de associação", () => {
  let created: Json;

  test("D01: criar sem PIN ou com PIN errado → 403 e nada é criado", async () => {
    const before = await testPrisma.device.count();
    assert.equal((await post("/api/admin/devices", admin.token, {})).status, 403);
    assert.equal((await post("/api/admin/devices", admin.token, { pin: "000000" })).status, 403);
    assert.equal(await testPrisma.device.count(), before);
  });

  test("D02: cria com série automática; só o hash fica guardado; o código associa um veículo", async () => {
    const res = await post("/api/admin/devices", admin.token, { pin: PIN, expiresDays: 7 });
    assert.equal(res.status, 201);
    created = (res.body as Json).issued;
    serials.push(created.serial);
    assert.match(created.serial, /^SX-[0-9A-F]{10}$/);
    assert.match(created.code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    assert.ok(created.qrPayload.startsWith("sentrix://claim?v=1&serial="));

    const row = await testPrisma.device.findUnique({ where: { serial: created.serial } });
    assert.equal(row?.claimCodeHash, hashClaimCode(normalizeClaimCode(created.code)!));
    assert.ok(!JSON.stringify(row).includes(created.code));
    const days = (row!.claimCodeExpiresAt!.getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 6.9 && days <= 7);

    const audit = await testPrisma.auditLog.findFirst({ where: { action: "ADMIN_DEVICE_CREATED", deviceId: row!.id } });
    assert.equal(audit?.userId, admin.id);
    assert.ok(!JSON.stringify(audit).includes(created.code));
  });

  test("D03: série escolhida; repetida → 409; inválida → 400; validade fora do intervalo → 400", async () => {
    const serial = `SX-ADM-${TS}`;
    serials.push(serial);
    const ok = await post("/api/admin/devices", admin.token, { pin: PIN, serial: serial.toLowerCase() });
    assert.equal(ok.status, 201);
    assert.equal((ok.body as Json).issued.serial, serial);
    assert.equal((await post("/api/admin/devices", admin.token, { pin: PIN, serial })).status, 409);
    assert.equal((await post("/api/admin/devices", admin.token, { pin: PIN, serial: "x y!" })).status, 400);
    assert.equal((await post("/api/admin/devices", admin.token, { pin: PIN, expiresDays: 0 })).status, 400);
    assert.equal((await post("/api/admin/devices", admin.token, { pin: PIN, expiresDays: 366 })).status, 400);
  });

  test("D04: novo código invalida o anterior", async () => {
    const serial = `SX-RE-${TS}`;
    serials.push(serial);
    const device = await createUnassociatedDevice(serial);
    const first = (await post(`/api/admin/devices/${device.id}/claim-code`, admin.token, { pin: PIN })).body as Json;
    const second = (await post(`/api/admin/devices/${device.id}/claim-code`, admin.token, { pin: PIN })).body as Json;
    assert.notEqual(first.issued.code, second.issued.code);

    const old = await post("/api/devices/claim/validate", user.token, { deviceSerial: serial, claimCode: first.issued.code });
    assert.notEqual(old.status, 200);
    const fresh = await post("/api/devices/claim/validate", user.token, { deviceSerial: serial, claimCode: second.issued.code });
    assert.equal(fresh.status, 200);
  });

  test("D05: revogar → o código deixa de servir; revogar de novo → 409", async () => {
    const serial = `SX-RV-${TS}`;
    serials.push(serial);
    const device = await createUnassociatedDevice(serial);
    const issued = ((await post(`/api/admin/devices/${device.id}/claim-code`, admin.token, { pin: PIN })).body as Json).issued;
    assert.equal((await del(`/api/admin/devices/${device.id}/claim-code`, admin.token, {})).status, 403); // sem PIN
    assert.equal((await del(`/api/admin/devices/${device.id}/claim-code`, admin.token, { pin: PIN })).status, 200);
    const res = await post("/api/devices/claim/validate", user.token, { deviceSerial: serial, claimCode: issued.code });
    assert.notEqual(res.status, 200);
    assert.equal((await del(`/api/admin/devices/${device.id}/claim-code`, admin.token, { pin: PIN })).status, 409);
  });

  test("D06: dispositivo associado → não aceita código novo nem revogação (409)", async () => {
    const res = await registerVehicle({
      headers: authHeader(user.token),
      body: { brand: "Ford", model: "Focus", plate: `AD${TS.slice(-4)}`, deviceSerial: created.serial, claimCode: created.code },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const row = await testPrisma.device.findUnique({ where: { serial: created.serial } });
    assert.ok(row?.vehicleId);
    assert.equal((await post(`/api/admin/devices/${row!.id}/claim-code`, admin.token, { pin: PIN })).status, 409);
    assert.equal((await del(`/api/admin/devices/${row!.id}/claim-code`, admin.token, { pin: PIN })).status, 409);
  });

  test("D07: lista com pesquisa, estado do código e dono", async () => {
    const res = await get(`/api/admin/devices?q=${encodeURIComponent(created.serial)}`, admin.token);
    assert.equal(res.status, 200);
    const items = (res.body as Json).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].claim.state, "USED");
    assert.equal(items[0].vehicle.owner.email, emailOf("user"));
    assert.equal(items[0].online, false);
    assert.equal(items[0].tokenHash, undefined);
    assert.equal(items[0].claimCodeHash, undefined);

    const unclaimed = (await get(`/api/admin/devices?status=unclaimed&q=SX-RE-${TS}`, admin.token)).body as Json;
    assert.equal(unclaimed.items.length, 1);
    assert.equal(unclaimed.items[0].claim.state, "ACTIVE");
  });

  test("D08: dispositivo inexistente → 404", async () => {
    assert.equal((await post("/api/admin/devices/999999999/claim-code", admin.token, { pin: PIN })).status, 404);
  });
});

describe("Utilizadores", () => {
  test("U01: lista sem hashes, telefones nem Google ID", async () => {
    const res = await get(`/api/admin/users?q=${encodeURIComponent(suffix("target"))}`, admin.token);
    assert.equal(res.status, 200);
    const [u] = (res.body as Json).items;
    assert.equal(u.email, emailOf("target"));
    assert.equal(u.hasPin, true);
    for (const key of ["passwordHash", "pinHash", "duressPinHash", "phone", "phoneEmergency", "emergencyEmail", "googleId"]) {
      assert.equal(u[key], undefined, key);
    }
  });

  test("U02: suspender corta o acesso já (mesmo token) e o login; reativar devolve-o", async () => {
    assert.equal((await get("/api/auth/me", target.token)).status, 200);
    assert.equal((await post(`/api/admin/users/${target.id}/suspend`, admin.token, { reason: "teste" })).status, 403); // sem PIN
    assert.equal((await post(`/api/admin/users/${target.id}/suspend`, admin.token, { pin: PIN, reason: "teste" })).status, 200);

    const me = await get("/api/auth/me", target.token);
    assert.equal(me.status, 403);
    assert.equal((me.body as Json).code, "ACCOUNT_SUSPENDED");

    const login = await httpRequest({ method: "POST", path: "/api/auth/login", body: { email: emailOf("target"), password: PASSWORD } });
    assert.equal(login.status, 403);
    assert.equal((login.body as Json).code, "ACCOUNT_SUSPENDED");
    assert.equal((login.body as Json).token, undefined);

    // Palavra-passe errada numa conta suspensa continua a dar o erro genérico (não revela a suspensão).
    const wrong = await httpRequest({ method: "POST", path: "/api/auth/login", body: { email: emailOf("target"), password: "errada-123" } });
    assert.equal(wrong.status, 401);

    assert.equal((await post(`/api/admin/users/${target.id}/suspend`, admin.token, { pin: PIN })).status, 409);
    assert.equal((await post(`/api/admin/users/${target.id}/reactivate`, admin.token, { pin: PIN })).status, 200);
    assert.equal((await get("/api/auth/me", target.token)).status, 200);
    assert.equal((await post(`/api/admin/users/${target.id}/reactivate`, admin.token, { pin: PIN })).status, 409);

    const audit = await testPrisma.auditLog.findFirst({ where: { action: "ADMIN_USER_SUSPENDED", userId: admin.id }, orderBy: { id: "desc" } });
    assert.deepEqual(audit?.metadata, { targetUserId: target.id, reason: "teste" });
  });

  test("U03: não se aplica à própria conta nem a outro admin (409)", async () => {
    for (const action of ["suspend", "verify-email", "reactivate"]) {
      assert.equal((await post(`/api/admin/users/${admin.id}/${action}`, admin.token, { pin: PIN })).status, 409);
      assert.equal((await post(`/api/admin/users/${admin2.id}/${action}`, admin.token, { pin: PIN })).status, 409);
    }
    const a2 = await testPrisma.user.findUnique({ where: { id: admin2.id } });
    assert.equal(a2?.suspendedAt, null);
  });

  test("U04: verificar email manualmente", async () => {
    await testPrisma.user.update({ where: { id: target.id }, data: { emailVerified: false } });
    assert.equal((await post(`/api/admin/users/${target.id}/verify-email`, admin.token, { pin: PIN })).status, 200);
    const t = await testPrisma.user.findUnique({ where: { id: target.id } });
    assert.equal(t?.emailVerified, true);
    assert.equal((await post(`/api/admin/users/${target.id}/verify-email`, admin.token, { pin: PIN })).status, 409);
  });

  test("U05: utilizador inexistente → 404; id inválido → 400", async () => {
    assert.equal((await post("/api/admin/users/999999999/suspend", admin.token, { pin: PIN })).status, 404);
    assert.equal((await post("/api/admin/users/abc/suspend", admin.token, { pin: PIN })).status, 400);
  });
});

describe("Auditoria", () => {
  test("L01: filtra por ação e utilizador, com o email de quem fez a ação", async () => {
    const res = await get(`/api/admin/audit?action=ADMIN_USER_SUSPENDED&userId=${admin.id}`, admin.token);
    assert.equal(res.status, 200);
    const body = res.body as Json;
    assert.ok(body.items.length >= 1);
    assert.ok(body.items.every((i: Json) => i.action === "ADMIN_USER_SUSPENDED" && i.userId === admin.id));
    assert.equal(body.items[0].userEmail, emailOf("admin"));
    assert.ok(body.actions.includes("ADMIN_DEVICE_CREATED"));
  });

  test("L02: filtros inválidos são ignorados em vez de rebentar", async () => {
    const res = await get("/api/admin/audit?action=drop%20table&userId=-1&from=ontem&page=abc", admin.token);
    assert.equal(res.status, 200);
    assert.equal((res.body as Json).page, 1);
  });
});

describe("Perfis: Instalador", () => {
  test("R01: o token de instalador não serve na administração (401) e nada muda", async () => {
    for (const [method, path] of [
      ["GET", "/api/admin/overview"], ["GET", "/api/admin/devices"], ["POST", "/api/admin/devices"],
      ["GET", "/api/admin/users"], ["POST", `/api/admin/users/${target.id}/suspend`],
      ["POST", `/api/admin/users/${target.id}/role`], ["GET", "/api/admin/audit"], ["GET", "/api/admin/devices/lookup?serial=SX-0000000000"],
    ]) {
      const res = await httpRequest({ method, path, headers: authHeader(installer.token), body: method === "POST" ? { pin: PIN, role: "INSTALLER" } : undefined });
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal((res.body as Json).code, "ADMIN_AUTH_REQUIRED");
    }
    const t = await testPrisma.user.findUnique({ where: { id: target.id } });
    assert.equal(t?.role, "USER");
  });

  test("R01b: áreas separadas — credenciais e tokens de uma área não servem na outra", async () => {
    await clearAdminLoginLimit();
    assert.equal((await installerLoginReq({ email: emailOf("admin"), password: PASSWORD })).status, 401);
    assert.equal((await adminLoginReq({ email: emailOf("installer"), password: PASSWORD })).status, 401);
    assert.equal((await get("/api/installer/me", admin.token)).status, 401);
    assert.equal(((await get("/api/installer/me", admin.token)).body as Json).code, "INSTALLER_AUTH_REQUIRED");
    assert.equal(((await get("/api/installer/me", installer.token)).body as Json).user.role, "INSTALLER");
    assert.equal((await get("/api/installer/me", user.token)).status, 401);
    // O administrador acompanha as instalações mas não as faz.
    const start = await post("/api/admin/installations", admin.token, { serial: "SX-0000000000" });
    assert.ok(start.status === 404 || start.status === 405, `admin não cria instalações (${start.status})`);
  });

  test("R02: pesquisa por série devolve só o estado técnico (sem dono, matrícula nem localização)", async () => {
    const created = await post("/api/admin/devices", admin.token, { pin: PIN });
    const serial = (created.body as Json).issued.serial as string;
    serials.push(serial);

    const res = await get(`/api/installer/devices/lookup?serial=${encodeURIComponent(serial.toLowerCase())}`, installer.token);
    assert.equal(res.status, 200);
    const d = (res.body as Json).device;
    assert.equal(d.serial, serial);
    assert.equal(d.associated, false);
    assert.equal(d.claim, "ACTIVE");
    assert.equal(d.online, false);
    for (const key of ["vehicle", "owner", "plate", "tokenHash", "claimCodeHash", "latitude"]) assert.equal(d[key], undefined, key);

    const logged = await testPrisma.auditLog.findFirst({ where: { userId: installer.id, action: "ADMIN_DEVICE_LOOKUP" }, orderBy: { id: "desc" } });
    assert.equal(logged?.outcome, "FOUND");
    assert.equal(logged?.deviceId, d.id);
  });

  test("R03: série inexistente → 404; inválida → 400; cliente → 401", async () => {
    assert.equal((await get("/api/installer/devices/lookup?serial=SX-0000000000", installer.token)).status, 404);
    assert.equal((await get("/api/installer/devices/lookup?serial=%27%3B--", installer.token)).status, 400);
    assert.equal((await get("/api/admin/devices/lookup?serial=SX-0000000000", user.token)).status, 401);
  });

  test("R04: um cliente já não passa a instalador (criam-se em Instaladores); instalador antigo volta a Utilizador", async () => {
    const promo = await makeUser("promo");
    const r = await post(`/api/admin/users/${promo.id}/role`, admin.token, { pin: PIN, role: "INSTALLER" });
    assert.equal(r.status, 409);
    assert.equal((r.body as Json).code, "USE_INSTALLERS");
    assert.equal((await testPrisma.user.findUnique({ where: { id: promo.id } }))?.role, "USER");

    // Instalador de antes desta mudança (email próprio): pode voltar a Utilizador.
    await testPrisma.user.update({ where: { id: promo.id }, data: { role: "INSTALLER" } });
    const promoToken = await staffLogin(emailOf("promo"), "INSTALLER");
    assert.equal((await post(`/api/admin/users/${promo.id}/role`, admin.token, { pin: PIN, role: "USER" })).status, 200);
    assert.equal((await get("/api/installer/devices/lookup?serial=SX-0000000000", promoToken)).status, 401);
    assert.equal((await get("/api/auth/me", promo.token)).status, 200);
    const log = await testPrisma.auditLog.findFirst({ where: { userId: admin.id, action: "ADMIN_USER_ROLE_CHANGED" }, orderBy: { id: "desc" } });
    assert.deepEqual(log?.metadata, { targetUserId: promo.id, from: "INSTALLER", to: "USER" });
  });

  test("R05: não promove a ADMIN, não mexe noutro admin nem em si próprio", async () => {
    assert.equal((await post(`/api/admin/users/${target.id}/role`, admin.token, { pin: PIN, role: "ADMIN" })).status, 400);
    assert.equal((await post(`/api/admin/users/${admin2.id}/role`, admin.token, { pin: PIN, role: "USER" })).status, 409);
    assert.equal((await post(`/api/admin/users/${admin.id}/role`, admin.token, { pin: PIN, role: "INSTALLER" })).status, 409);
    const a2 = await testPrisma.user.findUnique({ where: { id: admin2.id } });
    assert.equal(a2?.role, "ADMIN");
  });

  test("R06: contagem de instaladores na visão geral", async () => {
    const o = (await get("/api/admin/overview", admin.token)).body as Json;
    assert.ok(o.overview.users.installers >= 1);
  });
});

describe("Dashboard: frota e ocorrências", () => {
  const ids: Json = {};

  before(async () => {
    const owner = await makeUser("fleet");
    const now = Date.now();
    const mk = (tag: string, trustState: "NORMAL" | "CRITICO" = "NORMAL") =>
      testPrisma.vehicle.create({ data: { brand: "TESTE", model: tag, plate: `FL-${tag}-${TS}`, userId: owner.id, trustState } });
    const live = await mk("LIVE");
    const old = await mk("OLD", "CRITICO");
    const none = await mk("NONE");
    ids.live = live.id; ids.old = old.id; ids.none = none.id;

    const dLive = await testPrisma.device.create({ data: { serial: `SX-FL-LIVE-${TS}`, vehicleId: live.id, lastContactAt: new Date(now - 30_000) } });
    const dOld = await testPrisma.device.create({ data: { serial: `SX-FL-OLD-${TS}`, vehicleId: old.id, lastContactAt: new Date(now - 6 * 3600_000) } });
    serials.push(dLive.serial, dOld.serial);

    // Duas posições no LIVE: tem de vir a mais recente pela hora de medição.
    await testPrisma.vehicleLocation.createMany({ data: [
      { vehicleId: live.id, deviceId: dLive.id, latitude: 41.1, longitude: -8.6, deviceTimestamp: new Date(now - 10 * 60_000) },
      { vehicleId: live.id, deviceId: dLive.id, latitude: 41.2, longitude: -8.7, deviceTimestamp: new Date(now - 20_000) },
      // Posição recente mas o aparelho está calado há 6 h: não é "tempo real".
      { vehicleId: old.id, deviceId: dOld.id, latitude: 38.7, longitude: -9.1, deviceTimestamp: new Date(now - 6 * 3600_000) },
    ] });

    await testPrisma.vehicleEvent.createMany({ data: [
      { vehicleId: old.id, type: "GNSS_LOST", source: "DEVICE", occurredAt: new Date(now + 2_000) },
      { vehicleId: old.id, type: "TRUST_STATE_CHANGED", source: "SERVER", occurredAt: new Date(now + 3_000), previousTrustState: "SUSPEITO", newTrustState: "CRITICO" },
    ] });
  });

  test("F01: só administrador — instalador 403, cliente 401", async () => {
    assert.equal((await get("/api/admin/fleet", installer.token)).status, 401);
    assert.equal((await get("/api/admin/fleet", user.token)).status, 401);
    assert.equal((await get("/api/admin/events/recent", installer.token)).status, 401);
    assert.equal((await get("/api/admin/events/recent", user.token)).status, 401);
  });

  test("F02: última posição de cada veículo e estado: tempo real, última conhecida, indisponível", async () => {
    const res = await get("/api/admin/fleet", admin.token);
    assert.equal(res.status, 200);
    const body = res.body as Json;
    const byId = new Map(body.items.map((i: Json) => [i.id, i]));
    const live = byId.get(ids.live) as Json;
    const old = byId.get(ids.old) as Json;
    const none = byId.get(ids.none) as Json;

    assert.equal(live.positionState, "REALTIME");
    assert.equal(live.location.latitude, 41.2);
    assert.equal(live.device.online, true);
    assert.equal(old.positionState, "LAST_KNOWN");
    assert.equal(old.trustState, "CRITICO");
    assert.equal(old.device.online, false);
    assert.equal(none.positionState, "UNAVAILABLE");
    assert.equal(none.location, null);
    assert.equal(none.device, null);
    assert.equal(live.owner.name.startsWith("TestUser-"), true);
    // Sem contactos do dono nem segredos do dispositivo.
    for (const key of ["email", "phone", "phoneEmergency"]) assert.equal(live.owner[key], undefined, key);
    assert.equal(live.device.tokenHash, undefined);
    assert.equal(typeof body.serverTime, "string");
  });

  test("F03: ver a frota fica na auditoria, uma vez por intervalo", async () => {
    const count = () => testPrisma.auditLog.count({ where: { userId: admin.id, action: "ADMIN_FLEET_VIEWED" } });
    const before = await count();
    assert.ok(before >= 1);
    await get("/api/admin/fleet", admin.token);
    await get("/api/admin/fleet", admin.token);
    assert.equal(await count(), before);
  });

  test("F04: ocorrências recentes, das mais novas para as mais antigas, com limite", async () => {
    const res = await get("/api/admin/events/recent?limit=2", admin.token);
    assert.equal(res.status, 200);
    const items = (res.body as Json).items as Json[];
    assert.equal(items.length, 2);
    assert.equal(items[0].type, "TRUST_STATE_CHANGED");
    assert.equal(items[0].newTrustState, "CRITICO");
    assert.equal(items[0].vehicle.plate, `FL-OLD-${TS}`);
    assert.equal(items[1].type, "GNSS_LOST");
    assert.equal(items[0].metadata, undefined);
    assert.equal(items[0].latitude, undefined);
    const bad = await get("/api/admin/events/recent?limit=9999", admin.token);
    assert.ok(((bad.body as Json).items as Json[]).length <= 15);
  });
});

describe("Entrada na administração (separada da app)", () => {
  test("L-A1: login certo dá um token só de administração; o token da app do admin é recusado", async () => {
    await clearAdminLoginLimit();
    const res = await adminLoginReq({ email: emailOf("admin").toUpperCase(), password: PASSWORD });
    assert.equal(res.status, 200);
    const body = res.body as Json;
    assert.equal(body.user.role, "ADMIN");
    assert.equal(body.user.passwordHash, undefined);
    assert.ok(body.expiresInSeconds >= 800);
    assert.equal((await get("/api/admin/me", body.token)).status, 200);

    // O token da administração não serve na app, e a conta admin não usa a app.
    assert.equal((await get("/api/auth/me", body.token)).status, 401);
    const asApp = await get("/api/auth/me", (admin as Json).appToken);
    assert.equal(asApp.status, 403);
    assert.equal((asApp.body as Json).code, "STAFF_ACCOUNT");
    const ok = await testPrisma.auditLog.findFirst({ where: { userId: admin.id, action: "ADMIN_LOGIN" }, orderBy: { id: "desc" } });
    assert.equal(ok?.outcome, "OK");
  });

  test("L-A2: palavra-passe errada, conta de cliente ou inexistente recebem a mesma resposta (auditado)", async () => {
    const probe = await makeUser("login", "ADMIN");
    const msgs: string[] = [];
    for (const [body, outcome] of [
      [{ email: emailOf("login"), password: "errada-123" }, "BAD_PASSWORD"],
      [{ email: emailOf("user"), password: PASSWORD }, "NOT_ALLOWED"],
      [{ email: "ninguem-existe@sentrix-test.local", password: PASSWORD }, "NOT_ALLOWED"],
    ] as const) {
      await clearAdminLoginLimit();
      const res = await adminLoginReq(body);
      assert.equal(res.status, 401, outcome);
      assert.equal((res.body as Json).code, "INVALID_CREDENTIALS");
      assert.equal((res.body as Json).token, undefined);
      msgs.push((res.body as Json).message);
    }
    assert.equal(new Set(msgs).size, 1);
    const outcomes = (await testPrisma.auditLog.findMany({ where: { userId: probe.id, action: "ADMIN_LOGIN" } })).map((l) => l.outcome);
    assert.ok(outcomes.includes("BAD_PASSWORD") && outcomes.includes("OK"));
    // Campos em falta: sem rebentar.
    await clearAdminLoginLimit();
    assert.equal((await adminLoginReq({})).status, 401);
  });

  test("L-A3: sair fecha a sessão; o mesmo token deixa de servir", async () => {
    const tok = await staffLogin(emailOf("admin2"));
    assert.equal((await get("/api/admin/overview", tok)).status, 200);
    assert.equal((await post("/api/admin/auth/logout", tok)).status, 200);
    const after = await get("/api/admin/overview", tok);
    assert.equal(after.status, 401);
    assert.equal((after.body as Json).code, "ADMIN_AUTH_REQUIRED");
    // Outro login do mesmo admin continua válido (a sessão é por token).
    assert.equal((await get("/api/admin/overview", admin2.token)).status, 200);
  });

  test("L-A4: a app de cliente recusa contas da equipa no login com a mesma resposta de uma palavra-passe errada", async () => {
    const res = await httpRequest({ method: "POST", path: "/api/auth/login", body: { email: emailOf("installer"), password: PASSWORD } });
    const wrong = await httpRequest({ method: "POST", path: "/api/auth/login", body: { email: emailOf("installer"), password: "errada-123" } });
    assert.equal(res.status, 401);
    assert.equal(res.status, wrong.status);
    assert.deepEqual(res.body, wrong.body);
    assert.equal((res.body as Json).code, undefined);
    assert.equal((res.body as Json).token, undefined);
  });

  test("L-A5: limite de tentativas de entrada por IP", async () => {
    await clearAdminLoginLimit();
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await adminLoginReq({ email: "x@y.pt", password: "abcdefgh" })).status;
    assert.equal(last, 429);
    await clearAdminLoginLimit();
  });
});

describe("Etiqueta e stock/enviado", () => {
  let issued: Json;

  before(async () => {
    issued = ((await post("/api/admin/devices", admin.token, { pin: PIN })).body as Json).issued;
    serials.push(issued.serial);
  });

  test("E01: etiqueta só com o código ativo; devolve um PDF; fica auditado sem o código", async () => {
    const id = issued.deviceId;
    const ok = await post(`/api/admin/devices/${id}/label`, admin.token, { code: issued.code.toLowerCase() });
    assert.equal(ok.status, 200);
    const pdf = Buffer.from((ok.body as Json).pdf, "base64");
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.ok(pdf.length > 2000);
    assert.equal((ok.body as Json).filename, `SentriX-etiqueta-${issued.serial}.pdf`);

    const bad = await post(`/api/admin/devices/${id}/label`, admin.token, { code: "0000-0000-0000-0000" });
    assert.equal(bad.status, 409);
    assert.equal((bad.body as Json).code, "CODE_MISMATCH");
    assert.equal((await post(`/api/admin/devices/${id}/label`, installer.token, { code: issued.code })).status, 401);
    const logs = await testPrisma.auditLog.findMany({ where: { deviceId: id, action: "ADMIN_LABEL_PRINTED" } });
    assert.deepEqual(logs.map((l) => l.outcome).sort(), ["CODE_MISMATCH", "OK"]);
    assert.ok(!JSON.stringify(logs).includes(issued.code));
  });

  test("E02: em stock → enviado (PIN e referência) → volta a stock", async () => {
    const id = issued.deviceId;
    const stageOf = async () => ((await get(`/api/admin/devices?q=${issued.serial}`, admin.token)).body as Json).items[0];
    assert.equal((await stageOf()).stage, "STOCK");

    assert.equal((await post(`/api/admin/devices/${id}/ship`, admin.token, { reference: "ENC-2026/001" })).status, 403);
    assert.equal((await post(`/api/admin/devices/${id}/ship`, admin.token, { pin: PIN, reference: "<b>x</b>" })).status, 400);
    assert.equal((await post(`/api/admin/devices/${id}/ship`, admin.token, { pin: PIN, reference: "ENC-2026/001" })).status, 200);
    const shipped = await stageOf();
    assert.equal(shipped.stage, "SHIPPED");
    assert.equal(shipped.shipping.reference, "ENC-2026/001");
    assert.ok(shipped.shipping.shippedAt);
    assert.equal((await post(`/api/admin/devices/${id}/ship`, admin.token, { pin: PIN })).status, 409);

    const list = (await get("/api/admin/devices?status=shipped", admin.token)).body as Json;
    assert.ok(list.items.every((d: Json) => d.stage === "SHIPPED"));
    assert.ok(list.items.some((d: Json) => d.id === id));

    assert.equal((await post(`/api/admin/devices/${id}/restock`, admin.token, { pin: PIN })).status, 200);
    assert.equal((await stageOf()).stage, "STOCK");
    assert.equal((await post(`/api/admin/devices/${id}/restock`, admin.token, { pin: PIN })).status, 409);
    const actions = await testPrisma.auditLog.findMany({ where: { deviceId: id, action: { in: ["ADMIN_DEVICE_SHIPPED", "ADMIN_DEVICE_RESTOCKED"] } } });
    assert.equal(actions.length, 2);
  });

  test("E03: dispositivo associado não se envia nem imprime (409); contagens na visão geral", async () => {
    const owner = await makeUser("labelowner");
    const v = await testPrisma.vehicle.create({ data: { brand: "TESTE", model: "E03", plate: `LB-${TS}`, userId: owner.id } });
    const d = await testPrisma.device.create({ data: { serial: `SX-LB-${TS}`, vehicleId: v.id } });
    serials.push(d.serial);
    assert.equal((await post(`/api/admin/devices/${d.id}/ship`, admin.token, { pin: PIN })).status, 409);
    assert.equal((await post(`/api/admin/devices/${d.id}/label`, admin.token, { code: "0000-0000-0000-0000" })).status, 409);
    const o = ((await get("/api/admin/overview", admin.token)).body as Json).overview;
    assert.equal(typeof o.devices.inStock, "number");
    assert.equal(typeof o.devices.shipped, "number");
  });
});

describe("Dispositivos: ordenação e detalhe (F3)", () => {
  const ids: Json = {};

  before(async () => {
    const owner = await makeUser("detailowner");
    const now = Date.now();
    const v = await testPrisma.vehicle.create({ data: { brand: "TESTE", model: "F3", plate: `DT-${TS}`, userId: owner.id, trustState: "SUSPEITO" } });
    const d = await testPrisma.device.create({
      data: { serial: `SX-DT-${TS}`, vehicleId: v.id, lastContactAt: new Date(now - 60_000), lastGnssAt: new Date(now - 90_000), tokenHash: `dt-${TS}`, claimCodeUsedAt: new Date(now - 86400_000) },
    });
    const free = await testPrisma.device.create({ data: { serial: `SX-DA-${TS}` } });
    serials.push(d.serial, free.serial);
    ids.vehicle = v.id; ids.device = d.id; ids.free = free.id;

    await testPrisma.vehicleLocation.createMany({ data: [
      { vehicleId: v.id, deviceId: d.id, latitude: 41.10, longitude: -8.60, deviceTimestamp: new Date(now - 5 * 60_000), satellites: 7 },
      { vehicleId: v.id, deviceId: d.id, latitude: 41.11, longitude: -8.61, deviceTimestamp: new Date(now - 60_000), satellites: 9 },
      { vehicleId: v.id, deviceId: d.id, latitude: 41.12, longitude: -8.62, deviceTimestamp: new Date(now - 10 * 60_000), satellites: 5 },
    ] });
    await testPrisma.vehicleEvent.createMany({ data: [
      { vehicleId: v.id, type: "GNSS_LOST", source: "DEVICE", occurredAt: new Date(now - 3 * 60_000) },
      { vehicleId: v.id, type: "TRUST_STATE_CHANGED", source: "SERVER", occurredAt: new Date(now - 2 * 60_000), previousTrustState: "NORMAL", newTrustState: "SUSPEITO" },
    ] });
    await testPrisma.auditLog.create({ data: { action: "DEVICE_CLAIM", outcome: "OK", userId: owner.id, vehicleId: v.id } });

    const { saveHealthReport } = await import("../../src/services/telemetry/device-health.store.js");
    await saveHealthReport(d.id, { reportIntervalSec: 300, health: { supplyMv: 12600, csq: 18, gnssSatellites: 9, firmwareVersion: "1.2.3" } as any }, new Date(now - 30_000));
  });

  test("T01: só administrador; inexistente 404; id inválido 400", async () => {
    assert.equal((await get(`/api/admin/devices/${ids.device}`, installer.token)).status, 401);
    assert.equal((await get(`/api/admin/devices/${ids.device}`, user.token)).status, 401);
    assert.equal((await get("/api/admin/devices/999999999", admin.token)).status, 404);
    assert.equal((await get("/api/admin/devices/abc", admin.token)).status, 400);
    assert.equal((await get(`/api/admin/devices/${ids.device}/positions`, installer.token)).status, 401);
  });

  test("T02: detalhe com veículo, dono, saúde, última posição e segurança; sem segredos; auditado uma vez", async () => {
    const res = await get(`/api/admin/devices/${ids.device}`, admin.token);
    assert.equal(res.status, 200);
    const b = res.body as Json;
    assert.equal(b.device.serial, `SX-DT-${TS}`);
    assert.equal(b.device.online, true);
    assert.equal(b.device.provisioned, true);
    assert.equal(b.device.stage, "ASSOCIATED");
    assert.equal(b.device.claim.state, "USED");
    assert.equal(b.vehicle.plate, `DT-${TS}`);
    assert.equal(b.vehicle.trustState, "SUSPEITO");
    assert.equal(b.vehicle.owner.email, emailOf("detailowner"));
    assert.equal(b.health.reportIntervalSec, 300);
    assert.equal(b.health.health.firmwareVersion, "1.2.3");
    assert.equal(b.location.latitude, 41.11);
    assert.equal(b.activity.positions24h, 3);
    assert.equal(b.activity.events24h, 2);
    assert.equal(b.security.keys.total, 0);
    const text = JSON.stringify(b);
    for (const secret of ["tokenHash", "claimCodeHash", `dt-${TS}`, "passwordHash", "pinHash", "phone"]) assert.ok(!text.includes(secret), secret);

    await get(`/api/admin/devices/${ids.device}`, admin.token);
    const views = await testPrisma.auditLog.count({ where: { userId: admin.id, deviceId: ids.device, action: "ADMIN_DEVICE_VIEWED" } });
    assert.equal(views, 1);
  });

  test("T03: dispositivo sem veículo e sem relatório: tudo vazio, sem erros", async () => {
    const b = (await get(`/api/admin/devices/${ids.free}`, admin.token)).body as Json;
    assert.equal(b.vehicle, null);
    assert.equal(b.health, null);
    assert.equal(b.location, null);
    assert.equal(b.device.stage, "STOCK");
    assert.deepEqual(((await get(`/api/admin/devices/${ids.free}/positions`, admin.token)).body as Json).items, []);
    assert.equal(((await get(`/api/admin/devices/${ids.free}/events`, admin.token)).body as Json).total, 0);
  });

  test("T04: posições da mais recente para a mais antiga, com limite; eventos paginados; auditoria do dispositivo e do veículo", async () => {
    const pos = (await get(`/api/admin/devices/${ids.device}/positions?limit=2`, admin.token)).body as Json;
    assert.equal(pos.items.length, 2);
    assert.deepEqual(pos.items.map((p: Json) => p.latitude), [41.11, 41.10]);
    assert.equal(pos.items[0].satellites, 9);

    const ev = (await get(`/api/admin/devices/${ids.device}/events`, admin.token)).body as Json;
    assert.equal(ev.total, 2);
    assert.equal(ev.items[0].type, "TRUST_STATE_CHANGED");
    assert.equal(ev.items[0].newTrustState, "SUSPEITO");

    const au = (await get(`/api/admin/devices/${ids.device}/audit`, admin.token)).body as Json;
    const actions = au.items.map((i: Json) => i.action);
    assert.ok(actions.includes("DEVICE_CLAIM"), "registo do veículo");
    assert.ok(actions.includes("ADMIN_DEVICE_VIEWED"), "registo do dispositivo");
  });

  test("T05: ordenação por série e por último contacto; valores desconhecidos usam a ordem por omissão", async () => {
    const asc = (await get(`/api/admin/devices?q=-${TS}&sort=serial&dir=asc`, admin.token)).body as Json;
    const serialsAsc = asc.items.map((d: Json) => d.serial);
    assert.deepEqual(serialsAsc, [...serialsAsc].sort());
    const byContact = (await get(`/api/admin/devices?q=-${TS}&sort=lastContactAt&dir=desc`, admin.token)).body as Json;
    const contacts = byContact.items.map((d: Json) => d.lastContactAt);
    // Mais recente primeiro; os que nunca contactaram ficam no fim.
    const dated = contacts.filter((c: string | null) => c !== null).map((c: string) => Date.parse(c));
    assert.deepEqual(dated, [...dated].sort((x, y) => y - x));
    assert.equal(contacts.indexOf(null) === -1 || contacts.slice(contacts.indexOf(null)).every((c: unknown) => c === null), true);
    assert.equal(contacts[contacts.length - 1], null);
    assert.equal((await get("/api/admin/devices?sort=DROP&dir=x", admin.token)).status, 200);
  });
});

describe("Painel: atenção e atividade", () => {
  test("I01: só administrador", async () => {
    assert.equal((await get("/api/admin/insights", installer.token)).status, 401);
    assert.equal((await get("/api/admin/insights", user.token)).status, 401);
  });

  test("I02: veículos fora do normal e dispositivos em silêncio aparecem, com ligação ao dispositivo; críticos primeiro", async () => {
    const b = (await get("/api/admin/insights", admin.token)).body as Json;
    const att = b.attention as Json[];
    const critical = att.find((a) => a.title.startsWith(`FL-OLD-${TS}`));
    assert.ok(critical, "veículo crítico dos testes da frota");
    assert.equal(critical!.tone, "alert");
    // Com ocorrência ativa (aberta sozinha), o link leva à ocorrência.
    assert.equal(critical!.link.section, "incidents");
    assert.equal(typeof critical!.link.id, "number");
    // Dispositivos associados sem contacto há mais de 1 h (ou nunca): avisos com ligação ao detalhe.
    const silent = att.filter((a) => a.kind === "DEVICE_SILENT");
    assert.ok(silent.length > 0, "há dispositivos calados na base de testes");
    assert.ok(silent.every((a) => a.tone === "warn" && a.link.section === "devices"));
    const tones = att.map((a) => a.tone);
    const rank: Record<string, number> = { alert: 0, warn: 1, info: 2, ok: 3 };
    assert.deepEqual(tones, [...tones].sort((x, y) => rank[x] - rank[y]));
  });

  test("I03: atividade com contas, veículos e ações (suspensão), da mais recente para a mais antiga", async () => {
    const b = (await get("/api/admin/insights?limit=50", admin.token)).body as Json;
    const act = b.activity as Json[];
    assert.ok(act.length <= 50);
    assert.ok(act.some((a) => a.kind === "VEHICLE_ADDED" && a.subject.includes(`DT-${TS}`)));
    assert.ok(act.some((a) => a.kind === "ADMIN_USER_SUSPENDED" || a.kind === "ACCOUNT_CREATED"));
    const times = act.map((a) => a.at);
    assert.deepEqual(times, [...times].sort().reverse());
    for (const a of act) for (const k of ["passwordHash", "pinHash", "tokenHash"]) assert.ok(!JSON.stringify(a).includes(k));
  });
});

describe("Eliminar dispositivo", () => {
  test("X01: só sem veículo e sem histórico; com PIN; auditado com a série", async () => {
    const free = await testPrisma.device.create({ data: { serial: `SX-DEL-${TS}` } });
    serials.push(free.serial);
    assert.equal((await del(`/api/admin/devices/${free.id}`, installer.token, { pin: PIN })).status, 401);
    assert.equal((await del(`/api/admin/devices/${free.id}`, admin.token, {})).status, 403);
    const ok = await del(`/api/admin/devices/${free.id}`, admin.token, { pin: PIN });
    assert.equal(ok.status, 200);
    assert.equal((ok.body as Json).serial, `SX-DEL-${TS}`);
    assert.equal(await testPrisma.device.findUnique({ where: { id: free.id } }), null);
    const log = await testPrisma.auditLog.findFirst({ where: { action: "ADMIN_DEVICE_DELETED", deviceId: free.id } });
    assert.equal((log?.metadata as Json).serial, `SX-DEL-${TS}`);
    assert.equal((await del(`/api/admin/devices/${free.id}`, admin.token, { pin: PIN })).status, 404);
  });

  test("X02: associado → 409; com chaves (prova) → 409 e nada é apagado", async () => {
    const owner = await makeUser("delowner");
    const v = await testPrisma.vehicle.create({ data: { brand: "TESTE", model: "X02", plate: `DL-${TS}`, userId: owner.id } });
    const claimed = await testPrisma.device.create({ data: { serial: `SX-DLC-${TS}`, vehicleId: v.id } });
    const proof = await testPrisma.device.create({ data: { serial: `SX-DLP-${TS}` } });
    serials.push(claimed.serial, proof.serial);
    await testPrisma.deviceKey.create({ data: { deviceId: proof.id, keyId: 1, publicKey: "x" } });

    const r1 = await del(`/api/admin/devices/${claimed.id}`, admin.token, { pin: PIN });
    assert.equal(r1.status, 409);
    assert.equal((r1.body as Json).code, "DEVICE_CLAIMED");
    const r2 = await del(`/api/admin/devices/${proof.id}`, admin.token, { pin: PIN });
    assert.equal(r2.status, 409);
    assert.equal((r2.body as Json).code, "HAS_EVIDENCE");
    assert.ok(await testPrisma.device.findUnique({ where: { id: proof.id } }));
    // Limpeza da prova criada só para o teste.
    await testPrisma.deviceKey.deleteMany({ where: { deviceId: proof.id } });
  });
});

describe("Ocorrências (F4)", () => {
  const ids: Json = {};

  before(async () => {
    const owner = await makeUser("incowner");
    const now = Date.now();
    const v = await testPrisma.vehicle.create({ data: { brand: "TESTE", model: "F4", plate: `OC-${TS}`, userId: owner.id, trustState: "SUSPEITO" } });
    ids.vehicle = v.id;
    const ev = await testPrisma.vehicleEvent.create({
      data: { vehicleId: v.id, type: "TRUST_STATE_CHANGED", source: "SERVER", occurredAt: new Date(now - 5 * 60_000), previousTrustState: "NORMAL", newTrustState: "SUSPEITO" },
    });
    ids.event = ev.id;
    await testPrisma.vehicleEvent.create({ data: { vehicleId: v.id, type: "GNSS_LOST", source: "DEVICE", occurredAt: new Date(now - 4 * 60_000) } });
  });

  const findMine = async (status = "active") => {
    const b = (await get(`/api/admin/incidents?status=${status}&q=OC-${TS}`, admin.token)).body as Json;
    return (b.items as Json[]).find((i) => i.vehicle.id === ids.vehicle);
  };

  test("C01: só administrador", async () => {
    assert.equal((await get("/api/admin/incidents", installer.token)).status, 401);
    assert.equal((await get("/api/admin/incidents", user.token)).status, 401);
  });

  test("C02: veículo fora do normal abre uma ocorrência sozinho, só uma, a partir do evento", async () => {
    const inc = await findMine();
    assert.ok(inc, "ocorrência aberta");
    assert.equal(inc.status, "OPEN");
    assert.equal(inc.severity, "WARNING");
    ids.incident = inc.id;
    await get("/api/admin/incidents", admin.token);
    await get("/api/admin/insights", admin.token);
    assert.equal(await testPrisma.incident.count({ where: { vehicleId: ids.vehicle } }), 1);
    const row = await testPrisma.incident.findUnique({ where: { id: inc.id } });
    assert.equal(row?.sourceEventId, ids.event);
  });

  test("C03: agravamento: o veículo passa a crítico → a mesma ocorrência sobe de gravidade", async () => {
    await testPrisma.vehicle.update({ where: { id: ids.vehicle }, data: { trustState: "CRITICO" } });
    const inc = await findMine();
    assert.equal(inc.id, ids.incident);
    assert.equal(inc.severity, "CRITICAL");
    const notes = await testPrisma.incidentNote.findMany({ where: { incidentId: ids.incident, kind: "SYSTEM" } });
    assert.ok(notes.some((n) => n.text.includes("Agravada")));
  });

  test("C04: detalhe com linha temporal, notas, responsável e equipa; estado do veículo nunca mexe", async () => {
    const r = await get(`/api/admin/incidents/${ids.incident}`, admin.token);
    assert.equal(r.status, 200);
    const b = r.body as Json;
    assert.equal(b.vehicle.plate, `OC-${TS}`);
    assert.ok((b.events as Json[]).some((e) => e.type === "GNSS_LOST"));
    assert.ok((b.staff as Json[]).some((s) => s.id === admin.id));
    assert.equal((await get("/api/admin/incidents/999999999", admin.token)).status, 404);
  });

  test("C05: observação e intervenção (esta põe em curso); texto vazio → 400", async () => {
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/notes`, admin.token, { kind: "NOTE", text: "  " })).status, 400);
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/notes`, admin.token, { kind: "NOTE", text: "Dono contactado por telefone." })).status, 201);
    let inc = await testPrisma.incident.findUnique({ where: { id: ids.incident } });
    assert.equal(inc?.status, "OPEN");
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/notes`, admin.token, { kind: "INTERVENTION", text: "Pedido de apoio à PSP." })).status, 201);
    inc = await testPrisma.incident.findUnique({ where: { id: ids.incident } });
    assert.equal(inc?.status, "IN_PROGRESS");
  });

  test("C06: responsável só administrador ativo; fica registado", async () => {
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/assign`, admin.token, { assigneeId: installer.id })).status, 400);
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/assign`, admin.token, { assigneeId: admin2.id })).status, 200);
    const inc = await testPrisma.incident.findUnique({ where: { id: ids.incident } });
    assert.equal(inc?.assigneeId, admin2.id);
    const log = await testPrisma.auditLog.findFirst({ where: { action: "ADMIN_INCIDENT_ASSIGNED", userId: admin.id }, orderBy: { id: "desc" } });
    assert.deepEqual(log?.metadata, { incidentId: ids.incident, assigneeId: admin2.id });
  });

  test("C07: resolver pede PIN e conclusão; resolvida não aceita notas; o veículo mantém o estado", async () => {
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/resolve`, admin.token, { resolution: "Falso alarme." })).status, 403);
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/resolve`, admin.token, { pin: PIN, resolution: "" })).status, 400);
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/resolve`, admin.token, { pin: PIN, resolution: "Falso alarme: estacionado em oficina." })).status, 200);
    const inc = await testPrisma.incident.findUnique({ where: { id: ids.incident } });
    assert.equal(inc?.status, "RESOLVED");
    assert.equal(inc?.resolvedById, admin.id);
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/notes`, admin.token, { text: "depois de fechar" })).status, 409);
    const v = await testPrisma.vehicle.findUnique({ where: { id: ids.vehicle } });
    assert.equal(v?.trustState, "CRITICO");
  });

  test("C08: ainda fora do normal → nova ocorrência; reabrir a antiga é recusado enquanto houver outra ativa", async () => {
    const fresh = await findMine();
    assert.ok(fresh && fresh.id !== ids.incident, "nova ocorrência para o mesmo veículo");
    const r = await post(`/api/admin/incidents/${ids.incident}/reopen`, admin.token, { pin: PIN });
    assert.equal(r.status, 409);
    assert.equal((r.body as Json).code, "OTHER_ACTIVE");
    // Resolve a nova e reabre a antiga.
    assert.equal((await post(`/api/admin/incidents/${fresh.id}/resolve`, admin.token, { pin: PIN, resolution: "Duplicada da anterior." })).status, 200);
    await testPrisma.vehicle.update({ where: { id: ids.vehicle }, data: { trustState: "NORMAL" } });
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/reopen`, admin.token, { pin: PIN })).status, 200);
    const again = await findMine();
    assert.equal(again.id, ids.incident);
    assert.equal(again.backToNormal, true);
    assert.equal((await post(`/api/admin/incidents/${ids.incident}/resolve`, admin.token, { pin: PIN, resolution: "Resolvido de vez." })).status, 200);
  });
});

describe("Frota: ficha do veículo", () => {
  const ids: Json = {};

  before(async () => {
    const owner = await makeUser("vehowner");
    await testPrisma.user.update({ where: { id: owner.id }, data: { phone: "+351912345678", phoneEmergency: "+351934567890", emergencyEmail: "familia@sentrix-test.local" } });
    const v = await testPrisma.vehicle.create({ data: { brand: "MERCEDES-BENZ", model: "G 63 AMG", plate: `VH-${TS}`, color: "Preto", year: 2024, userId: owner.id } });
    ids.vehicle = v.id;
    ids.owner = owner.id;
  });

  test("V01: só administrador; inexistente 404; id inválido 400", async () => {
    assert.equal((await get(`/api/admin/vehicles/${ids.vehicle}`, installer.token)).status, 401);
    assert.equal((await get(`/api/admin/vehicles/${ids.vehicle}`, user.token)).status, 401);
    assert.equal((await get("/api/admin/vehicles/999999999", admin.token)).status, 404);
    assert.equal((await get("/api/admin/vehicles/abc", admin.token)).status, 400);
  });

  test("V02: características do carro e contactos do dono; sem segredos; auditado uma vez", async () => {
    const r = await get(`/api/admin/vehicles/${ids.vehicle}`, admin.token);
    assert.equal(r.status, 200);
    const b = r.body as Json;
    assert.equal(b.vehicle.plate, `VH-${TS}`);
    assert.equal(b.vehicle.brand, "MERCEDES-BENZ");
    assert.equal(b.vehicle.model, "G 63 AMG");
    assert.equal(b.vehicle.color, "Preto");
    assert.equal(b.vehicle.year, 2024);
    assert.equal(b.owner.email, emailOf("vehowner"));
    assert.equal(b.owner.phone, "+351912345678");
    assert.equal(b.owner.phoneEmergency, "+351934567890");
    assert.equal(b.owner.emergencyEmail, "familia@sentrix-test.local");
    assert.equal(b.device, null);
    assert.equal(b.location, null);
    const text = JSON.stringify(b);
    for (const secret of ["passwordHash", "pinHash", "duressPinHash", "googleId"]) assert.ok(!text.includes(secret), secret);

    await get(`/api/admin/vehicles/${ids.vehicle}`, admin.token);
    const views = await testPrisma.auditLog.count({ where: { userId: admin.id, vehicleId: ids.vehicle, action: "ADMIN_VEHICLE_VIEWED" } });
    assert.equal(views, 1);
  });
});

describe("Diagnóstico (F5)", () => {
  const ids: Json = {};
  const base = () => ({
    now: new Date("2026-11-27T12:00:00Z"),
    lastContactAt: new Date("2026-11-27T11:58:00Z"),
    lastGnssAt: new Date("2026-11-27T11:58:00Z"),
    provisioned: true,
    session: { cloneSuspected: false, lastAdvanceUncertain: false },
    sensorEvents: { motion: null, tamper: null, obd: null },
    health: {
      receivedAt: "2026-11-27T11:58:00Z", reportIntervalSec: 300,
      health: { supplyMv: 12600, csq: 20, registered: true, gnssFix: true, gnssSatellites: 9, storageUsedPct: 20, pendingEvents: 0, pendingPositions: 1, uptimeSec: 7200, bootCount: 3, firmwareVersion: "1.0.0" },
    },
  });
  const check = async (input: Json, id: string) => {
    const { evaluateDiagnostics } = await import("../../src/services/admin/diagnostics.js");
    const r = evaluateDiagnostics(input as any);
    return { overall: r.overall, c: r.checks.find((x: Json) => x.id === id)! };
  };

  test("G01: regras — tudo normal → Normal; sensores sem dados não contam", async () => {
    const { evaluateDiagnostics } = await import("../../src/services/admin/diagnostics.js");
    const r = evaluateDiagnostics(base() as any);
    assert.equal(r.overall, "OK");
    assert.equal(r.checks.find((c: Json) => c.id === "battery")!.status, "NODATA");
    assert.equal(r.checks.find((c: Json) => c.id === "motion")!.status, "NODATA");
  });

  test("G02: regras — limites de tensão, sinal, armazenamento, fila, GNSS, reinício e clonagem", async () => {
    const withH = (h: Json) => { const b = base(); b.health.health = { ...b.health.health, ...h }; return b; };
    assert.equal((await check(withH({ supplyMv: 11800 }), "supply")).c.status, "OK");
    assert.equal((await check(withH({ supplyMv: 11500 }), "supply")).c.status, "WARN");
    assert.equal((await check(withH({ supplyMv: 10500 }), "supply")).overall, "FAIL");
    assert.equal((await check(withH({ supplyMv: 15500 }), "supply")).c.status, "WARN");
    assert.equal((await check(withH({ supplyMv: 24800 }), "supply")).c.status, "OK");
    assert.equal((await check(withH({ csq: 12 }), "signal")).c.status, "WARN");
    assert.equal((await check(withH({ csq: 5 }), "signal")).c.status, "FAIL");
    assert.equal((await check(withH({ csq: 99 }), "signal")).c.status, "WARN");
    assert.equal((await check(withH({ registered: false }), "registered")).c.status, "FAIL");
    assert.equal((await check(withH({ storageUsedPct: 85 }), "storage")).c.status, "WARN");
    assert.equal((await check(withH({ storageUsedPct: 97 }), "storage")).c.status, "FAIL");
    assert.equal((await check(withH({ pendingEvents: 600 }), "queue")).c.status, "FAIL");
    assert.equal((await check(withH({ gnssFix: false }), "gnss")).c.status, "WARN");
    assert.equal((await check(withH({ uptimeSec: 120 }), "uptime")).c.status, "WARN");
    const clone = base(); clone.session = { cloneSuspected: true, lastAdvanceUncertain: false };
    assert.equal((await check(clone, "session")).overall, "FAIL");
  });

  test("G03: regras — sem contacto há 2 h → Atenção; há 2 dias → Falha; nunca → Sem dados", async () => {
    const b1 = base(); b1.lastContactAt = new Date("2026-11-27T10:00:00Z");
    assert.equal((await check(b1, "contact")).c.status, "WARN");
    const b2 = base(); b2.lastContactAt = new Date("2026-11-25T10:00:00Z");
    assert.equal((await check(b2, "contact")).c.status, "FAIL");
    const b3 = { ...base(), lastContactAt: null, lastGnssAt: null, health: null, session: null, provisioned: false };
    const r3 = await check(b3, "contact");
    assert.equal(r3.c.status, "NODATA");
    assert.equal(r3.overall, "NODATA");
  });

  test("G04: endpoint por dispositivo (admin e instalador) e lista (só admin), com relatório real", async () => {
    const d = await testPrisma.device.create({ data: { serial: `SX-DG-${TS}`, lastContactAt: new Date(), tokenHash: `dg-${TS}` } });
    serials.push(d.serial);
    ids.device = d.id;
    const { saveHealthReport } = await import("../../src/services/telemetry/device-health.store.js");
    await saveHealthReport(d.id, { reportIntervalSec: 300, health: { supplyMv: 10500, csq: 20, registered: true } } as any, new Date());

    const r = await get(`/api/admin/devices/${d.id}/diagnostics`, admin.token);
    assert.equal(r.status, 200);
    const b = r.body as Json;
    assert.equal(b.overall, "FAIL");
    assert.equal((b.checks as Json[]).find((c) => c.id === "supply").status, "FAIL");
    assert.equal((await get(`/api/installer/devices/${d.id}/diagnostics`, installer.token)).status, 200);
    assert.equal((await get(`/api/admin/devices/${d.id}/diagnostics`, installer.token)).status, 401);
    assert.equal((await get(`/api/admin/devices/${d.id}/diagnostics`, user.token)).status, 401);
    assert.equal((await get("/api/admin/devices/999999999/diagnostics", admin.token)).status, 404);

    assert.equal((await get("/api/admin/diagnostics", installer.token)).status, 401);
    const list = (await get(`/api/admin/diagnostics?status=FAIL&q=SX-DG-${TS}`, admin.token)).body as Json;
    const mine = (list.items as Json[]).find((x) => x.id === d.id);
    assert.ok(mine, "aparece na lista com falha");
    assert.equal(mine.problems[0].id, "supply");
    assert.equal(typeof list.counts.FAIL, "number");

    const lookup = (await get(`/api/installer/devices/lookup?serial=${d.serial}`, installer.token)).body as Json;
    assert.equal(lookup.device.diagnostics.overall, "FAIL");
  });
});

describe("Instalações (F6)", () => {
  const ids: Json = {};
  const ALL_CHECKED = { power: true, gnssAntenna: true, lteAntenna: true, tamper: true, fixing: true };
  // Assinatura do cliente no telemóvel do técnico (PNG 1x1 válido, só para os testes).
  const SIGN = {
    signerName: "Cliente Teste",
    signature: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  };
  const put = (path: string, token: string, body: Json) => httpRequest({ method: "PUT", path, headers: authHeader(token), body });

  before(async () => {
    // Dispositivos já associados a um veículo pelo cliente: só assim podem comunicar (a telemetria recusa
    // dispositivos sem veículo). Um "último contacto" num dispositivo sem veículo seria um estado impossível.
    const key = String(TS).slice(-6);
    const carLive = await testPrisma.vehicle.create({ data: { brand: "Seat", model: "Ibiza", plate: `IL${key}`, userId: user.id } });
    const carSilent = await testPrisma.vehicle.create({ data: { brand: "Fiat", model: "500", plate: `IS${key}`, userId: user.id } });
    const live = await testPrisma.device.create({ data: { serial: `SX-IN-${TS}`, lastContactAt: new Date(), tokenHash: `in-${TS}`, vehicleId: carLive.id } });
    const silent = await testPrisma.device.create({ data: { serial: `SX-IS-${TS}`, lastContactAt: new Date(Date.now() - 3600_000), vehicleId: carSilent.id } });
    serials.push(live.serial, silent.serial);
    ids.live = live.id; ids.silent = silent.id;
    const { saveHealthReport } = await import("../../src/services/telemetry/device-health.store.js");
    await saveHealthReport(live.id, { reportIntervalSec: 300, health: { supplyMv: 12500, csq: 20, registered: true, gnssFix: true, gnssSatellites: 8 } } as any, new Date());
    const other = await makeUser("installer2", "INSTALLER");
    ids.other = other.token;
  });

  after(async () => {
    await testPrisma.installation.deleteMany({ where: { deviceId: { in: [ids.live, ids.silent].filter(Boolean) } } });
  });

  test("N01: cliente 401; dados em falta 400; série inexistente 404", async () => {
    assert.equal((await get("/api/installer/installations", user.token)).status, 401);
    assert.equal((await post("/api/installer/installations", installer.token, { serial: `SX-IN-${TS}` })).status, 400);
    assert.equal((await post("/api/installer/installations", installer.token, { serial: "SX-NAOEXISTE1", plate: "AA-00-AA", brand: "Seat", model: "Ibiza", mountLocation: "Tablier" })).status, 404);
  });

  test("N02: abre com número único; só uma em curso por dispositivo", async () => {
    const r = await post("/api/installer/installations", installer.token, { serial: `sx-in-${TS}`, plate: "aa-11-bb", brand: "Seat", model: "Ibiza", mountLocation: "Por baixo do tablier, lado do condutor" });
    assert.equal(r.status, 201);
    const b = r.body as Json;
    assert.match(b.number, /^INST-\d{4}-\d{6}$/);
    ids.inst = b.id;
    const again = await post("/api/installer/installations", installer.token, { serial: `SX-IN-${TS}`, plate: "AA-11-BB", brand: "Seat", model: "Ibiza", mountLocation: "Tablier" });
    assert.equal(again.status, 409);
    const d = ((await get(`/api/installer/installations/${ids.inst}`, installer.token)).body as Json).installation;
    assert.equal(d.plate, "AA-11-BB");
    assert.equal(d.status, "IN_PROGRESS");
  });

  test("N03: outro instalador não vê nem mexe; o administrador vê", async () => {
    assert.equal((await get(`/api/installer/installations/${ids.inst}`, ids.other)).status, 404);
    assert.equal((await post(`/api/installer/installations/${ids.inst}/test`, ids.other)).status, 404);
    const mine = (await get("/api/installer/installations", ids.other)).body as Json;
    assert.ok(!(mine.items as Json[]).some((i) => i.id === ids.inst));
    assert.equal((await get(`/api/admin/installations/${ids.inst}`, admin.token)).status, 200);
    assert.equal((await post(`/api/admin/installations/${ids.inst}/test`, admin.token)).status, 404);
  });

  test("N04: teste final reprova sem lista de verificação; concluir sem teste aprovado → 409", async () => {
    const t = (await post(`/api/installer/installations/${ids.inst}/test`, installer.token)).body as Json;
    assert.equal(t.result.passed, false);
    assert.ok((t.result.reasons as string[]).some((r) => r.includes("lista de verificação")));
    const c = await post(`/api/installer/installations/${ids.inst}/complete`, installer.token, SIGN);
    assert.equal(c.status, 409);
    assert.equal((c.body as Json).code, "TEST_REQUIRED");
  });

  test("N05: com a lista e contacto real recente → aprovado; concluir sem PIN; certificado em PDF", async () => {
    assert.equal((await put(`/api/installer/installations/${ids.inst}/checklist`, installer.token, { checklist: ALL_CHECKED })).status, 200);
    const t = (await post(`/api/installer/installations/${ids.inst}/test`, installer.token)).body as Json;
    assert.equal(t.result.passed, true, JSON.stringify(t.result.reasons));
    assert.equal((await post(`/api/installer/installations/${ids.inst}/certificate`, installer.token)).status, 409);
    // Sem a assinatura do cliente (ou com uma imagem que não é PNG) não conclui.
    const noSig = await post(`/api/installer/installations/${ids.inst}/complete`, installer.token, {});
    assert.equal(noSig.status, 400);
    assert.equal((noSig.body as Json).code, "FIELD_REQUIRED");
    const badSig = await post(`/api/installer/installations/${ids.inst}/complete`, installer.token, { signerName: "Cliente Teste", signature: "data:image/png;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/" });
    assert.equal(badSig.status, 400);
    assert.equal((badSig.body as Json).code, "SIGNATURE_INVALID");
    const c = await post(`/api/installer/installations/${ids.inst}/complete`, installer.token, SIGN);
    assert.equal(c.status, 200);
    const signed = ((await get(`/api/installer/installations/${ids.inst}`, installer.token)).body as Json).installation;
    assert.equal(signed.customerSignature.signerName, "Cliente Teste");
    const row = await testPrisma.installationSignature.findUnique({ where: { installationId: ids.inst } });
    assert.ok(row && row.data.length > 60, "imagem guardada");
    const cert = await post(`/api/installer/installations/${ids.inst}/certificate`, installer.token);
    assert.equal(cert.status, 200);
    const pdf = Buffer.from((cert.body as Json).pdf, "base64");
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    const actions = (await testPrisma.auditLog.findMany({ where: { deviceId: ids.live, action: { startsWith: "INSTALLATION_" } } })).map((a) => a.action);
    for (const a of ["INSTALLATION_STARTED", "INSTALLATION_TESTED", "INSTALLATION_COMPLETED", "INSTALLATION_CERTIFICATE"]) assert.ok(actions.includes(a), a);
    // Concluída: não se altera e o dispositivo deixa de se poder eliminar.
    assert.equal((await put(`/api/installer/installations/${ids.inst}/checklist`, installer.token, { checklist: ALL_CHECKED })).status, 409);
    // Já é de um cliente: a recusa vem antes (DEVICE_CLAIMED). O caso HAS_INSTALLATIONS está no N07 (stock).
    const del2 = await del(`/api/admin/devices/${ids.live}`, admin.token, { pin: PIN });
    assert.equal(del2.status, 409);
    assert.equal((del2.body as Json).code, "DEVICE_CLAIMED");
  });

  test("N06: dispositivo calado há 1 h reprova o teste mesmo com a lista; cancelar pede motivo", async () => {
    const r = (await post("/api/installer/installations", installer.token, { serial: `SX-IS-${TS}`, plate: "CC-22-DD", brand: "Fiat", model: "500", mountLocation: "Bagageira" })).body as Json;
    await put(`/api/installer/installations/${r.id}/checklist`, installer.token, { checklist: ALL_CHECKED });
    const t = (await post(`/api/installer/installations/${r.id}/test`, installer.token)).body as Json;
    assert.equal(t.result.passed, false);
    assert.ok((t.result.reasons as string[]).some((x) => x.includes("10 minutos")));
    assert.equal((await post(`/api/installer/installations/${r.id}/cancel`, installer.token, {})).status, 400);
    assert.equal((await post(`/api/installer/installations/${r.id}/cancel`, installer.token, { reason: "Cliente desistiu." })).status, 200);
    const d = ((await get(`/api/installer/installations/${r.id}`, installer.token)).body as Json).installation;
    assert.equal(d.status, "CANCELLED");
    // O motivo aparece à administração (e ao instalador), com quem cancelou; só o instalador pode reativar.
    const a = ((await get(`/api/admin/installations/${r.id}`, admin.token)).body as Json).installation;
    assert.equal(a.cancellation.reason, "Cliente desistiu.");
    assert.equal(a.cancellation.byRole, "INSTALLER");
    assert.ok(a.cancellation.byName);
    assert.equal(a.cancellation.canReactivate, false, "a administração não reativa");
    assert.equal(d.cancellation.canReactivate, true);
    assert.equal((await post(`/api/admin/installations/${r.id}/reactivate`, admin.token, {})).status, 404, "sem rota na administração");
  });

  test("N06b: o instalador reativa a instalação que cancelou: volta a Em curso, sem o teste e sem a nota do cancelamento", async () => {
    const list = ((await get("/api/installer/installations?status=CANCELLED", installer.token)).body as Json).items as Json[];
    const c = list.find((i) => i.plate === "CC-22-DD")!;
    const ok = await post(`/api/installer/installations/${c.id}/reactivate`, installer.token, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const d = ((await get(`/api/installer/installations/${c.id}`, installer.token)).body as Json).installation;
    assert.equal(d.status, "IN_PROGRESS");
    assert.equal(d.cancelledAt, null);
    assert.equal(d.testAt, null);
    assert.equal(d.cancellation, null);
    assert.ok(!(d.notes ?? "").includes("Cancelada:"), d.notes);
    assert.equal(d.checklist.power, true, "a lista de verificação mantém-se");
    assert.equal((await post(`/api/installer/installations/${c.id}/reactivate`, installer.token, {})).status, 409, "já não está cancelada");
    const audit = await testPrisma.auditLog.findFirst({ where: { action: "INSTALLATION_REACTIVATED", userId: installer.id } });
    assert.ok(audit);
    // Fora de prazo (mais de 7 dias) não se reativa.
    assert.equal((await post(`/api/installer/installations/${c.id}/cancel`, installer.token, { reason: "Peça em falta." })).status, 200);
    await testPrisma.installation.update({ where: { id: c.id }, data: { cancelledAt: new Date(Date.now() - 8 * 86_400_000) } });
    const late = await post(`/api/installer/installations/${c.id}/reactivate`, installer.token, {});
    assert.equal(late.status, 409);
    assert.equal((late.body as Json).code, "CANNOT_REACTIVATE");
    const d2 = ((await get(`/api/installer/installations/${c.id}`, installer.token)).body as Json).installation;
    assert.equal(d2.cancellation.reason, "Peça em falta.", "mostra o último motivo");
    assert.equal(d2.cancellation.canReactivate, false);
  });

  test("N07: dispositivo de stock (sem veículo): a instalação avisa e o teste dá a razão certa", async () => {
    // Caso real de 2026-11-30: o dispositivo tenta comunicar mas a telemetria recusa-o enquanto o cliente não o
    // associar a um veículo (QR do cartão na app). O teste não pode dizer só "ainda não comunicou".
    const stock = await createUnassociatedDevice(`SX-ST-${TS}`);
    serials.push(stock.serial);
    const r = (await post("/api/installer/installations", installer.token, { serial: stock.serial, plate: "EE-33-FF", brand: "Renault", model: "Clio", mountLocation: "Por baixo do tablier" })).body as Json;
    try {
      const d = ((await get(`/api/installer/installations/${r.id}`, installer.token)).body as Json).installation;
      assert.equal(d.device.associated, false);
      assert.equal(d.device.vehicleId, undefined, "o veículo do dispositivo não é exposto");
      await put(`/api/installer/installations/${r.id}/checklist`, installer.token, { checklist: ALL_CHECKED });
      const t = (await post(`/api/installer/installations/${r.id}/test`, installer.token)).body as Json;
      assert.equal(t.result.passed, false);
      assert.ok((t.result.reasons as string[]).some((x) => x.includes("não está associado a nenhum veículo")), JSON.stringify(t.result.reasons));
      assert.ok(!(t.result.reasons as string[]).some((x) => x.includes("ainda não comunicou")));
      // Um dispositivo associado mostra associated: true.
      const live = ((await get(`/api/installer/installations/${ids.inst}`, installer.token)).body as Json).installation;
      assert.equal(live.device.associated, true);
      // Dispositivo de stock com uma instalação registada não se pode eliminar.
      const del3 = await del(`/api/admin/devices/${stock.id}`, admin.token, { pin: PIN });
      assert.equal(del3.status, 409);
      assert.equal((del3.body as Json).code, "HAS_INSTALLATIONS");
    } finally {
      await testPrisma.installation.deleteMany({ where: { id: r.id } });
    }
  });

  test("N07b: lista de dispositivos livres em stock (sem instalação aberta), o mais antigo primeiro; só a administração", async () => {
    const older = await createUnassociatedDevice(`SX-AV1-${TS}`);
    const newer = await createUnassociatedDevice(`SX-AV2-${TS}`);
    const busy = await createUnassociatedDevice(`SX-AV3-${TS}`);
    serials.push(older.serial, newer.serial, busy.serial);
    await testPrisma.device.update({ where: { id: older.id }, data: { createdAt: new Date(Date.now() - 5 * 86_400_000) } });
    const r = (await post("/api/installer/installations", installer.token, { serial: busy.serial, plate: "GG-44-HH", brand: "Opel", model: "Corsa", mountLocation: "Por baixo do tablier" })).body as Json;
    try {
      const res = await get("/api/admin/devices/available", admin.token);
      assert.equal(res.status, 200);
      const list = (res.body as Json).devices as Json[];
      const serialsInList = list.map((d) => d.serial as string);
      assert.ok(serialsInList.includes(older.serial) && serialsInList.includes(newer.serial));
      assert.ok(!serialsInList.includes(busy.serial), "com instalação aberta não aparece");
      assert.ok(serialsInList.indexOf(older.serial) < serialsInList.indexOf(newer.serial), "o mais antigo primeiro");
      assert.ok(list.every((d) => typeof d.provisioned === "boolean"));
      assert.equal((await get("/api/admin/devices/available", installer.token)).status, 401);
    } finally {
      await testPrisma.installation.deleteMany({ where: { id: r.id } });
    }
  });
});

describe("Instaladores: contas criadas pela administração (F6.1)", () => {
  const NEW_PASSWORD = "Instal-Nova-2026";
  const base = { firstName: "Tésté", lastName: `F61 ${TS}`, phone: "912 345 678", address: "Rua das Flores, 12", postalCode: "1000-001", locality: "Lisboa" };
  const ids: { first?: number; second?: number } = {};
  let generated = "";
  let email = "";

  test("N01: sugere o email do domínio dos instaladores; criar exige PIN e dados válidos", async () => {
    const sug = await get(`/api/admin/installers/suggest-email?firstName=${encodeURIComponent(base.firstName)}&lastName=${encodeURIComponent(base.lastName)}`, admin.token);
    assert.equal(sug.status, 200);
    assert.equal((sug.body as Json).email, `teste.f61-${TS}@inst.sentrixguard.pt`);

    assert.equal((await post("/api/admin/installers", admin.token, base)).status, 403);
    for (const [field, value] of [["phone", "12"], ["postalCode", "1000"], ["firstName", ""], ["locality", ""]] as const) {
      const r = await post("/api/admin/installers", admin.token, { ...base, [field]: value, pin: PIN });
      assert.equal(r.status, 400, field);
    }
    assert.equal((await post("/api/admin/installers", admin.token, { ...base, emailLocal: "Mau Email!", pin: PIN })).status, 400);
    assert.equal((await post("/api/admin/installers", installer.token, { ...base, pin: PIN })).status, 401);
  });

  test("N02: cria o instalador: palavra-passe gerada (uma vez), quem registou, troca obrigatória, auditoria", async () => {
    const res = await post("/api/admin/installers", admin.token, { ...base, pin: PIN });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const body = res.body as Json;
    generated = body.password;
    email = body.installer.email;
    ids.first = body.installer.id;
    installerEmails.push(email);
    userIds.push(ids.first!);
    assert.match(generated, /^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    assert.equal(email, `teste.f61-${TS}@inst.sentrixguard.pt`);
    assert.equal(body.installer.name, `Tésté F61 ${TS}`);
    assert.equal(body.installer.phone, "+351912345678");
    assert.equal(body.installer.createdBy.id, admin.id);
    assert.equal(body.installer.setupPending, true);
    assert.equal(body.installer.hasPin, false);
    assert.equal(body.installer.passwordHash, undefined);
    assert.equal(body.installer.pinHash, undefined);

    const row = await testPrisma.user.findUnique({ where: { id: ids.first } });
    assert.equal(row?.role, "INSTALLER");
    assert.equal(row?.createdById, admin.id);
    assert.ok(row?.passwordHash && !row.passwordHash.includes(generated));
    const log = await testPrisma.auditLog.findFirst({ where: { userId: admin.id, action: "ADMIN_INSTALLER_CREATED" }, orderBy: { id: "desc" } });
    assert.deepEqual(log?.metadata, { targetUserId: ids.first, email });
    assert.ok(!JSON.stringify(log?.metadata).includes(generated));

    // Mesmo nome: o sistema sugere o seguinte livre; o mesmo email escrito à mão é recusado.
    const second = await post("/api/admin/installers", admin.token, { ...base, pin: PIN });
    assert.equal(second.status, 201);
    ids.second = (second.body as Json).installer.id;
    installerEmails.push((second.body as Json).installer.email);
    userIds.push(ids.second!);
    assert.equal((second.body as Json).installer.email, `teste.f61-${TS}2@inst.sentrixguard.pt`);
    const dup = await post("/api/admin/installers", admin.token, { ...base, emailLocal: `teste.f61-${TS}`, pin: PIN });
    assert.equal(dup.status, 409);
    assert.equal((dup.body as Json).code, "EMAIL_TAKEN");
  });

  test("N03: primeira entrada: só pode trocar a palavra-passe e definir o PIN; depois trabalha normalmente", async () => {
    await clearAdminLoginLimit();
    const login = await installerLoginReq({ email, password: generated });
    assert.equal(login.status, 200);
    assert.equal((login.body as Json).user.setupRequired, true);
    const token = (login.body as Json).token as string;

    const blocked = await get("/api/installer/installations", token);
    assert.equal(blocked.status, 403);
    assert.equal((blocked.body as Json).code, "SETUP_REQUIRED");
    assert.equal((await get("/api/installer/devices/lookup?serial=SX-0000000000", token)).status, 403);
    assert.equal(((await get("/api/installer/me", token)).body as Json).user.setupRequired, true);

    const setup = (body: Json) => post("/api/installer/account/setup", token, body);
    assert.equal((await setup({ newPassword: generated })).status, 400);
    assert.equal((await setup({ newPassword: "curta" })).status, 400);
    assert.equal((await setup({ newPassword: NEW_PASSWORD })).status, 200);
    assert.equal((await setup({ newPassword: NEW_PASSWORD + "x" })).status, 409);

    assert.equal((await get("/api/installer/installations", token)).status, 200);
    await clearAdminLoginLimit();
    assert.equal((await installerLoginReq({ email, password: generated })).status, 401);
    const again = await installerLoginReq({ email, password: NEW_PASSWORD });
    assert.equal(again.status, 200);
    assert.equal((again.body as Json).user.setupRequired, false);
    const row = await testPrisma.user.findUnique({ where: { id: ids.first } });
    assert.equal(row?.mustChangePassword, false);
    assert.equal(row?.pinHash, null); // sem PIN na área do instalador
    assert.ok(row?.passwordChangedAt);
    assert.ok((await testPrisma.auditLog.count({ where: { userId: ids.first, action: "INSTALLER_ACCOUNT_SETUP" } })) === 1);
  });

  test("N04: ficha e lista: dados, quem registou, contagens e última entrada; editar exige PIN e fica auditado", async () => {
    const d = (await get(`/api/admin/installers/${ids.first}`, admin.token)).body as Json;
    assert.equal(d.installer.createdBy.name.length > 0, true);
    assert.equal(d.installer.completed, 0);
    assert.equal(d.installer.inProgress, 0);
    assert.ok(d.installer.lastLoginAt);
    assert.deepEqual(d.installer.recentInstallations, []);

    const pending = (await get(`/api/admin/installers?status=pending&q=f61-${TS}`, admin.token)).body as Json;
    assert.deepEqual(pending.items.map((i: Json) => i.id), [ids.second]);
    const active = (await get(`/api/admin/installers?status=active&q=f61-${TS}`, admin.token)).body as Json;
    assert.deepEqual(active.items.map((i: Json) => i.id), [ids.first]);

    const changes = { ...base, phone: "+351934000111", locality: "Porto" };
    assert.equal((await httpRequest({ method: "PUT", path: `/api/admin/installers/${ids.first}`, headers: authHeader(admin.token), body: changes })).status, 403);
    const upd = await httpRequest({ method: "PUT", path: `/api/admin/installers/${ids.first}`, headers: authHeader(admin.token), body: { ...changes, pin: PIN, email: "outro@x.pt" } });
    assert.equal(upd.status, 200);
    assert.equal((upd.body as Json).installer.locality, "Porto");
    assert.equal((upd.body as Json).installer.email, email);
    const log = await testPrisma.auditLog.findFirst({ where: { userId: admin.id, action: "ADMIN_INSTALLER_UPDATED" }, orderBy: { id: "desc" } });
    assert.deepEqual(log?.metadata, { targetUserId: ids.first, fields: ["phone", "locality"] });
    assert.equal((await get(`/api/admin/installers/${user.id}`, admin.token)).status, 404);
  });

  test("N05: repor credenciais fecha as sessões e obriga a nova troca (só palavra-passe)", async () => {
    await clearAdminLoginLimit();
    const token = (await installerLoginReq({ email, password: NEW_PASSWORD })).body.token as string;
    assert.equal((await get("/api/installer/me", token)).status, 200);

    assert.equal((await post(`/api/admin/installers/${ids.first}/reset-credentials`, admin.token, {})).status, 403);
    const reset = await post(`/api/admin/installers/${ids.first}/reset-credentials`, admin.token, { pin: PIN });
    assert.equal(reset.status, 200);
    const fresh = (reset.body as Json).password as string;
    assert.match(fresh, /^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    assert.equal((await get("/api/installer/me", token)).status, 401);

    await clearAdminLoginLimit();
    assert.equal((await installerLoginReq({ email, password: NEW_PASSWORD })).status, 401);
    const login = await installerLoginReq({ email, password: fresh });
    assert.equal((login.body as Json).user.setupRequired, true);
    const t2 = (login.body as Json).token as string;
    assert.equal((await post("/api/installer/account/setup", t2, { newPassword: fresh })).status, 400);
    assert.equal((await post("/api/installer/account/setup", t2, { newPassword: "Outra-Nova-2026" })).status, 200);
    const log = await testPrisma.auditLog.findFirst({ where: { userId: admin.id, action: "ADMIN_INSTALLER_CREDENTIALS_RESET" }, orderBy: { id: "desc" } });
    assert.deepEqual(log?.metadata, { targetUserId: ids.first });
  });

  test("N06: o domínio dos instaladores não serve para clientes; uma conta de instalador não passa a Utilizador", async () => {
    const reg = await httpRequest({ method: "POST", path: "/api/auth/register", body: {
      name: "Intruso", email: `intruso-${TS}@inst.sentrixguard.pt`, password: "Intruso-2026", phone: "+351910000000",
      phoneEmergency: "+351910000001", emergencyEmail: `em-${TS}@sentrix-test.local`,
    } });
    assert.equal(reg.status, 400);
    assert.equal(await testPrisma.user.count({ where: { email: `intruso-${TS}@inst.sentrixguard.pt` } }), 0);

    const r = await post(`/api/admin/users/${ids.first}/role`, admin.token, { pin: PIN, role: "USER" });
    assert.equal(r.status, 409);
    assert.equal((r.body as Json).code, "INSTALLER_ACCOUNT");

    // Suspender: deixa de entrar.
    assert.equal((await post(`/api/admin/users/${ids.second}/suspend`, admin.token, { pin: PIN })).status, 200);
    const suspended = (await get(`/api/admin/installers?status=suspended&q=f61-${TS}`, admin.token)).body as Json;
    assert.deepEqual(suspended.items.map((i: Json) => i.id), [ids.second]);
  });
});


describe("Tarefas de instalação atribuídas pela administração (Fase 0)", () => {
  const put = (path: string, token: string, body: Json) => httpRequest({ method: "PUT", path, headers: authHeader(token), body });
  const ids: Json = {};
  const tomorrow = () => { const d = new Date(Date.now() + 86_400_000); d.setHours(9, 0, 0, 0); return d; };
  const task = (over: Json = {}) => ({
    serial: ids.serial, plate: "TT-26-AA", brand: "Seat", model: "Ibiza",
    customerEmail: emailOf("user"), address: "Praceta de São Lázaro 9", postalCode: "2000-230", locality: "Santarém",
    latitude: 39.230035, longitude: -8.6846,
    scheduledStart: tomorrow().toISOString(), scheduledEnd: new Date(tomorrow().getTime() + 3 * 3_600_000).toISOString(),
    installerId: installer.id, taskNotes: "Carro na garagem, tocar no 2.º esquerdo.", ...over,
  });

  before(async () => {
    const device = await createUnassociatedDevice(`SX-TK-${TS}`);
    serials.push(device.serial);
    ids.serial = device.serial;
    ids.deviceId = device.id;
    await testPrisma.user.update({ where: { id: user.id }, data: { phone: "912 000 111" } });
    ids.other = await makeUser("installer3", "INSTALLER");
  });

  after(async () => {
    await testPrisma.installation.deleteMany({ where: { deviceId: ids.deviceId } });
  });

  test("T01: a administração cria a tarefa; o email ao instalador não leva morada nem contactos", async () => {
    assert.equal((await post("/api/admin/installations/tasks", installer.token, task())).status, 401, "o instalador não cria tarefas");
    const r = await post("/api/admin/installations/tasks", admin.token, task());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids.task = (r.body as Json).id;
    const d = ((await get(`/api/admin/installations/${ids.task}`, admin.token)).body as Json).installation;
    assert.equal(d.status, "ASSIGNED");
    assert.equal(d.task.hasAccount, true);
    assert.equal(d.task.customerPhone, "912 000 111", "o telefone vem da conta do cliente");
    assert.equal(d.task.locality, "Santarém");
    const mail = await testPrisma.outboxEmail.findFirst({ where: { userId: installer.id }, orderBy: { id: "desc" } });
    assert.ok(mail, "email posto na fila");
    assert.match(mail!.subject, /Nova tarefa de instalação INST-\d{4}-\d{6} — Santarém/);
    assert.ok(mail!.htmlBody.includes(ids.serial));
    for (const secret of ["São Lázaro", "912 000 111", "2000-230", emailOf("user")]) {
      assert.ok(!mail!.htmlBody.includes(secret), `o email não pode levar: ${secret}`);
    }
    assert.ok(await testPrisma.auditLog.findFirst({ where: { action: "INSTALLATION_ASSIGNED", userId: admin.id } }));
  });

  test("T02: validação e uma só tarefa aberta por dispositivo", async () => {
    assert.equal((await post("/api/admin/installations/tasks", admin.token, task({ installerId: undefined }))).status, 400);
    assert.equal((await post("/api/admin/installations/tasks", admin.token, task({ scheduledStart: "2020-01-01T09:00:00Z", scheduledEnd: undefined }))).status, 400);
    assert.equal((await post("/api/admin/installations/tasks", admin.token, task({ postalCode: "2000" }))).status, 400);
    assert.equal((await post("/api/admin/installations/tasks", admin.token, task({ installerId: user.id }))).status, 404, "um cliente não é instalador");
    const again = await post("/api/admin/installations/tasks", admin.token, task());
    assert.equal(again.status, 409);
    assert.equal((again.body as Json).code, "INSTALLATION_OPEN");
  });

  test("T03: o instalador vê a tarefa com morada e contactos; outro instalador não", async () => {
    const list = (await get("/api/installer/installations?status=TASKS", installer.token)).body as Json;
    const item = (list.items as Json[]).find((i) => i.id === ids.task);
    assert.ok(item);
    assert.equal(item.task.address, "Praceta de São Lázaro 9");
    assert.equal(item.task.customerPhone, "912 000 111");
    assert.equal((await get(`/api/installer/installations/${ids.task}`, ids.other.token)).status, 404);
    const self = await post("/api/installer/installations", installer.token, { serial: ids.serial, plate: "TT-26-AA", brand: "Seat", model: "Ibiza", mountLocation: "Tablier" });
    assert.equal(self.status, 409);
    assert.equal((self.body as Json).code, "TASK_EXISTS");
  });

  test("T04: recusar com motivo devolve a tarefa à administração; reatribuir avisa o novo instalador", async () => {
    assert.equal((await post(`/api/installer/installations/${ids.task}/respond`, installer.token, { accept: false })).status, 400, "recusar pede motivo");
    assert.equal((await post(`/api/installer/installations/${ids.task}/respond`, installer.token, { accept: false, reason: "Estou de férias nesse dia." })).status, 200);
    assert.equal((await get(`/api/installer/installations/${ids.task}`, installer.token)).status, 404, "deixa de a ver");
    const declined = (await get("/api/admin/installations?status=DECLINED", admin.token)).body as Json;
    const row = (declined.items as Json[]).find((i) => i.id === ids.task);
    assert.ok(row);
    assert.equal(row.task.declined, true);
    assert.equal(row.task.declineReason, "Estou de férias nesse dia.");
    assert.equal((await post(`/api/admin/installations/${ids.task}/reassign`, admin.token, { installerId: ids.other.id })).status, 200);
    const mail = await testPrisma.outboxEmail.findFirst({ where: { userId: ids.other.id }, orderBy: { id: "desc" } });
    assert.match(mail!.subject, /^Tarefa reatribuída/);
    const d = ((await get(`/api/installer/installations/${ids.task}`, ids.other.token)).body as Json).installation;
    assert.equal(d.status, "ASSIGNED");
    assert.equal(d.task.declineReason, null);
  });

  test("T05: aceitar e começar no local com o QR certo; o dispositivo errado é recusado", async () => {
    const t = ids.other.token;
    assert.equal((await post(`/api/installer/installations/${ids.task}/respond`, t, { accept: true })).status, 200);
    assert.equal((await post(`/api/installer/installations/${ids.task}/respond`, t, { accept: true })).status, 409, "só se responde uma vez");
    const wrong = await post(`/api/installer/installations/${ids.task}/begin`, t, { serial: "SX-OUTRO-0001", mountLocation: "Tablier" });
    assert.equal(wrong.status, 409);
    assert.equal((wrong.body as Json).code, "WRONG_DEVICE");
    assert.equal((await post(`/api/installer/installations/${ids.task}/begin`, t, { serial: ids.serial })).status, 400, "pede o local de montagem");
    const ok = await post(`/api/installer/installations/${ids.task}/begin`, t, { serial: ids.serial.toLowerCase(), mountLocation: "Por baixo do tablier" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const d = ((await get(`/api/installer/installations/${ids.task}`, t)).body as Json).installation;
    assert.equal(d.status, "IN_PROGRESS");
    assert.equal(d.mountLocation, "Por baixo do tablier");
    assert.equal((await put(`/api/installer/installations/${ids.task}/checklist`, t, { checklist: { power: true } })).status, 200, "segue o fluxo normal");
  });

  test("T06: fechada a tarefa, o instalador deixa de ver a morada e os contactos (a administração vê)", async () => {
    assert.equal((await post(`/api/admin/installations/${ids.task}/cancel`, admin.token, { reason: "Cliente remarcou." })).status, 200);
    const mine = ((await get(`/api/installer/installations/${ids.task}`, ids.other.token)).body as Json).installation;
    assert.equal(mine.status, "CANCELLED");
    assert.equal(mine.task.contactsHidden, true);
    assert.equal(mine.task.address, null);
    assert.equal(mine.task.customerPhone, null);
    assert.equal(mine.task.locality, "Santarém");
    const adminView = ((await get(`/api/admin/installations/${ids.task}`, admin.token)).body as Json).installation;
    assert.equal(adminView.task.address, "Praceta de São Lázaro 9");
    assert.equal(adminView.cancellation.reason, "Cliente remarcou.");
    assert.equal(adminView.cancellation.byRole, "ADMIN");
    // Cancelada pela administração: o instalador não a reativa.
    assert.equal(mine.cancellation.canReactivate, false);
    const r = await post(`/api/installer/installations/${ids.task}/reactivate`, ids.other.token, {});
    assert.equal(r.status, 409);
    assert.equal((r.body as Json).code, "CANNOT_REACTIVATE");
  });

  test("T07: a administração cancela uma tarefa por começar; o instalador não (recusa-a)", async () => {
    const r = (await post("/api/admin/installations/tasks", admin.token, task({ customerEmail: undefined, customerName: "Joaquim Teste", customerPhone: "+351 912 345 678" }))).body as Json;
    assert.ok(r.id, JSON.stringify(r));
    const d = ((await get(`/api/admin/installations/${r.id}`, admin.token)).body as Json).installation;
    assert.equal(d.task.hasAccount, false);
    assert.equal(d.task.customerName, "Joaquim Teste");
    assert.equal((await post(`/api/installer/installations/${r.id}/cancel`, installer.token, { reason: "Não quero." })).status, 409);
    assert.equal((await post(`/api/admin/installations/${r.id}/cancel`, admin.token, { reason: "Encomenda anulada." })).status, 200);
  });

  test("T08: sugestões de instaladores: a mesma localidade primeiro", async () => {
    await testPrisma.user.update({ where: { id: ids.other.id }, data: { locality: "Santarém", postalCode: "2000-100" } });
    const r = (await get(`/api/admin/installations/installer-suggestions?locality=Santar%C3%A9m&postalCode=2000-230&date=${encodeURIComponent(tomorrow().toISOString())}`, admin.token)).body as Json;
    assert.equal(r.installers[0].id, ids.other.id);
    assert.equal(r.installers[0].match, "LOCALITY");
    assert.equal((await get("/api/admin/installations/installer-suggestions", installer.token)).status, 401);
  });

  test("T09: pesquisa de morada da administração: só administradores, pesquisa validada (sem ir à Internet)", async () => {
    assert.equal((await get("/api/admin/geocode?q=Santar%C3%A9m", installer.token)).status, 401);
    const short = await get("/api/admin/geocode?q=ab", admin.token);
    assert.equal(short.status, 400);
    assert.equal((short.body as Json).code, "VALIDATION_ERROR");
  });
});

describe("Encomendas: comprovativo não fiscal e referência da fatura (Fase C)", () => {
  const ids: Json = {};

  before(async () => {
    const device = await createUnassociatedDevice(`SX-OR-${TS}`);
    serials.push(device.serial);
    ids.serial = device.serial;
    ids.deviceId = device.id;
  });

  after(async () => {
    await testPrisma.signedDocument.deleteMany({ where: { orderId: { in: [ids.order, ids.order2].filter(Boolean) } } });
    await testPrisma.order.deleteMany({ where: { id: { in: [ids.order, ids.order2].filter(Boolean) } } });
  });

  const order = (over: Json = {}) => ({
    customerEmail: emailOf("user"),
    items: [{ description: "Dispositivo SentriX", quantity: 1, unitCents: 14900 }, { description: "Instalação", quantity: 1, unitCents: 4000 }],
    deviceSerials: [ids.serial], paymentMethod: "MB WAY", paid: true, ...over,
  });

  test("O01: regista a venda, emite o comprovativo assinado e envia-o ao cliente", async () => {
    assert.equal((await post("/api/admin/orders", installer.token, order())).status, 401);
    const r = await post("/api/admin/orders", admin.token, order());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const b = r.body as Json;
    assert.match(b.number, /^ENC-\d{4}-\d{6}$/);
    assert.match(b.receipt.number, /^CMP-\d{4}-\d{6}$/);
    assert.equal(b.email, "QUEUED");
    ids.order = b.id;
    ids.receiptToken = b.receipt.token;
    const d = ((await get(`/api/admin/orders/${b.id}`, admin.token)).body as Json).order;
    assert.equal(d.totalCents, 18900);
    assert.equal(d.hasAccount, true);
    assert.ok(d.paidAt);
    assert.deepEqual(d.deviceSerials, [ids.serial]);
    assert.equal(d.invoiceReference, null);
    const doc = await testPrisma.signedDocument.findFirstOrThrow({ where: { orderId: b.id } });
    assert.equal(doc.kind, "ORDER_RECEIPT");
    assert.equal(doc.deviceId, ids.deviceId, "fica no processo digital do dispositivo");
    assert.equal((doc.payload as Json).notAnInvoice, "Este documento não serve de fatura.");
    const mail = await testPrisma.outboxEmail.findFirst({ where: { userId: user.id }, orderBy: { id: "desc" } });
    assert.equal(mail!.subject, "Comprovativo da sua encomenda SentriX");
    assert.equal((mail!.attachments as Json[]).length, 1);
  });

  test("O02: validação dos artigos, das séries e do pagamento", async () => {
    assert.equal((await post("/api/admin/orders", admin.token, order({ items: [] }))).status, 400);
    assert.equal((await post("/api/admin/orders", admin.token, order({ items: [{ description: "X", quantity: 1, unitCents: 100 }] }))).status, 400, "descrição curta");
    assert.equal((await post("/api/admin/orders", admin.token, order({ items: [{ description: "Dispositivo", quantity: 0, unitCents: 100 }] }))).status, 400);
    assert.equal((await post("/api/admin/orders", admin.token, order({ items: [{ description: "Dispositivo", quantity: 1, unitCents: 1.5 }] }))).status, 400);
    assert.equal((await post("/api/admin/orders", admin.token, order({ deviceSerials: ["SX-NAOEXISTE1"] }))).status, 404);
    assert.equal((await post("/api/admin/orders", admin.token, order({ paymentMethod: undefined }))).status, 400, "pago sem meio de pagamento");
    assert.equal((await post("/api/admin/orders", admin.token, order({ paymentMethod: "Bitcoin" }))).status, 400);
    assert.equal((await post("/api/admin/orders", admin.token, order({ customerEmail: undefined }))).status, 400, "sem cliente");
  });

  test("O03: cliente sem conta: regista sem email; referência da fatura e PDF do comprovativo", async () => {
    const r = await post("/api/admin/orders", admin.token, order({ customerEmail: undefined, customerName: "Maria Sem Conta", deviceSerials: [], paid: false, paymentMethod: "" }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids.order2 = (r.body as Json).id;
    assert.equal((r.body as Json).email, "NO_ACCOUNT");
    assert.equal((await post(`/api/admin/orders/${ids.order}/invoice`, admin.token, { invoiceReference: "" })).status, 400);
    assert.equal((await post(`/api/admin/orders/${ids.order}/invoice`, admin.token, { invoiceReference: "FT 2026/123" })).status, 200);
    const d = ((await get(`/api/admin/orders/${ids.order}`, admin.token)).body as Json).order;
    assert.equal(d.invoiceReference, "FT 2026/123");
    const pdf = await post(`/api/admin/orders/${ids.order}/receipt`, admin.token);
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from((pdf.body as Json).pdf, "base64").subarray(0, 5).toString(), "%PDF-");
    const list = (await get("/api/admin/orders?q=Maria", admin.token)).body as Json;
    assert.ok((list.items as Json[]).some((o) => o.id === ids.order2));
    assert.ok((list.paymentMethods as string[]).includes("MB WAY"));
  });

  test("O04: a página pública confirma o comprovativo e diz que não serve de fatura", async () => {
    const r = await httpRequest({ method: "GET", path: `/api/public/documents/${ids.receiptToken}` });
    assert.equal(r.status, 200);
    const d = (r.body as Json).document;
    assert.equal(d.verdict, "VALID");
    assert.equal(d.summary.notAnInvoice, true);
    assert.ok(!JSON.stringify(d).includes("14900"), "o valor não aparece na página pública");
  });
});

describe("F6.2: foto de perfil do instalador", () => {
  // JPEG mínimo válido nos primeiros bytes (o servidor confirma o formato pelos "magic bytes").
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
  const putPhoto = async (token: string, body: Buffer, type = "image/jpeg") => {
    const base = await startServer();
    return fetch(`${base}/api/installer/profile/photo`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": type }, body });
  };
  const getRaw = async (path: string, token: string) => {
    const base = await startServer();
    return fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  };

  after(async () => {
    await testPrisma.staffPhoto.deleteMany({ where: { userId: installer.id } });
  });

  test("F01: o instalador envia a foto; vê-a e a ficha diz que tem foto", async () => {
    assert.equal((await getRaw("/api/installer/profile/photo", installer.token)).status, 404, "ainda sem foto");
    const r = await putPhoto(installer.token, JPEG);
    assert.equal(r.status, 200, await r.text());
    const me = ((await get("/api/installer/me", installer.token)).body as Json).user;
    assert.equal(me.hasPhoto, true);
    const img = await getRaw("/api/installer/profile/photo", installer.token);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.equal(img.headers.get("cache-control"), "private, no-store");
    assert.ok(Buffer.from(await img.arrayBuffer()).equals(JPEG));
    // Trocar por PNG substitui.
    assert.equal((await putPhoto(installer.token, PNG, "image/png")).status, 200);
    assert.equal((await getRaw("/api/installer/profile/photo", installer.token)).headers.get("content-type"), "image/png");
  });

  test("F02: recusa o que não é imagem (mesmo com o tipo certo) e ficheiros grandes", async () => {
    const fake = await putPhoto(installer.token, Buffer.from("<svg onload=alert(1)>"), "image/jpeg");
    assert.equal(fake.status, 400);
    assert.equal((await fake.json()).code, "PHOTO_INVALID");
    const big = await putPhoto(installer.token, Buffer.concat([JPEG, Buffer.alloc(500 * 1024)]));
    assert.equal(big.status, 413);
    assert.equal((await putPhoto(installer.token, JPEG, "text/plain")).status, 400, "tipo não aceite: sem corpo");
  });

  test("F03: a administração vê a foto na ficha; um cliente não", async () => {
    const detail = (await get(`/api/admin/installers/${installer.id}`, admin.token)).body as Json;
    assert.equal(detail.installer?.hasPhoto ?? detail.hasPhoto, true);
    assert.equal((await getRaw(`/api/admin/installers/${installer.id}/photo`, admin.token)).status, 200);
    assert.equal((await getRaw(`/api/admin/installers/${installer.id}/photo`, user.token)).status, 401);
    assert.equal((await getRaw("/api/installer/profile/photo", user.token)).status, 401);
  });

  test("F04: apagar a foto", async () => {
    const base = await startServer();
    const r = await fetch(`${base}/api/installer/profile/photo`, { method: "DELETE", headers: { Authorization: `Bearer ${installer.token}` } });
    assert.equal(r.status, 200);
    assert.equal((await getRaw("/api/installer/profile/photo", installer.token)).status, 404);
  });
});
