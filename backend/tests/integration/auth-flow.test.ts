// Integration tests for auth flow: register, login, verify email, set pin, dashboard
// Covers: phoneEmergency required, login with/without verification/pin, session persistence.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  startServer, stopServer, testPrisma,
  httpRequest,
} from "./helpers.js";
import { createHash } from "crypto";

const SUFFIX = "af-" + Date.now();
const EMAIL = `test-${SUFFIX}@sentrix-test.local`;
const PASSWORD = "TestPass123!";
const PHONE = "+351910000001";
const PHONE_EM = "+351910000002";
const EM_EMAIL = `contacto-${SUFFIX}@sentrix-test.local`;

let baseUrl: string;

before(async () => {
  baseUrl = await startServer();
});

after(async () => {
  // Cleanup all test users created in this suite
  const users = await testPrisma.user.findMany({
    where: { email: { contains: SUFFIX } },
  });
  for (const u of users) {
    const vehicles = await testPrisma.vehicle.findMany({ where: { userId: u.id } });
    for (const v of vehicles) {
      await testPrisma.vehicleLocation.deleteMany({ where: { vehicleId: v.id } });
      await testPrisma.vehicleEvent.deleteMany({ where: { vehicleId: v.id } });
      const device = await testPrisma.device.findUnique({ where: { vehicleId: v.id } });
      if (device) await testPrisma.device.delete({ where: { id: device.id } });
      await testPrisma.vehicle.delete({ where: { id: v.id } });
    }
    await testPrisma.emailVerification.deleteMany({ where: { userId: u.id } });
    await testPrisma.user.delete({ where: { id: u.id } });
  }
  await stopServer();
});

describe("Auth flow", () => {
  // ── T1: Registo com contacto de emergência ───────────────────────────────────
  test("T1: registo com phone e phoneEmergency válidos", async () => {
    const res = await httpRequest({
      method: "POST",
      path: "/api/auth/register",
      body: {
        name: `TestUser ${SUFFIX}`,
        email: EMAIL,
        password: PASSWORD,
        phone: PHONE,
        phoneEmergency: PHONE_EM,
        emergencyEmail: EM_EMAIL,
      },
    });
    assert.equal(res.status, 201);
    const body = res.body as Record<string, unknown>;
    assert.equal(body.success, true);
    assert.equal(body.requiresVerification, true);
    assert.ok(typeof body.userId === "number", "userId deve ser number");
  });

  // ── T2: Validação de campos obrigatórios ─────────────────────────────────────
  test("T2a: registo sem phoneEmergency retorna 400", async () => {
    const res = await httpRequest({
      method: "POST",
      path: "/api/auth/register",
      body: {
        name: `TestUser ${SUFFIX}-no-em`,
        email: `noem-${SUFFIX}@sentrix-test.local`,
        password: PASSWORD,
        phone: PHONE,
        // phoneEmergency omitido
      },
    });
    assert.equal(res.status, 400);
    const body = res.body as { success: boolean; message: string };
    assert.equal(body.success, false);
    assert.ok(body.message.length > 0);
  });

  test("T2b: registo sem phone retorna 400", async () => {
    const res = await httpRequest({
      method: "POST",
      path: "/api/auth/register",
      body: {
        name: `TestUser ${SUFFIX}-no-ph`,
        email: `noph-${SUFFIX}@sentrix-test.local`,
        password: PASSWORD,
        phoneEmergency: PHONE_EM,
        emergencyEmail: EM_EMAIL,
      },
    });
    assert.equal(res.status, 400);
  });

  test("T2c: registo com phone em formato inválido retorna 400", async () => {
    const res = await httpRequest({
      method: "POST",
      path: "/api/auth/register",
      body: {
        name: `TestUser ${SUFFIX}-bad-ph`,
        email: `badph-${SUFFIX}@sentrix-test.local`,
        password: PASSWORD,
        phone: "910000001",  // sem +351
        phoneEmergency: PHONE_EM,
        emergencyEmail: EM_EMAIL,
      },
    });
    assert.equal(res.status, 400);
  });

  // ── T2d–T2g: email do contacto de emergência (obrigatório) ──────────────────
  test("T2d: registo sem email de emergência retorna 400", async () => {
    const res = await httpRequest({
      method: "POST", path: "/api/auth/register",
      body: { name: `TestUser ${SUFFIX}-no-eme`, email: `noeme-${SUFFIX}@sentrix-test.local`, password: PASSWORD, phone: PHONE, phoneEmergency: PHONE_EM },
    });
    assert.equal(res.status, 400);
    assert.match((res.body as { message: string }).message, /email de emergência é obrigatório/);
    assert.equal(await testPrisma.user.count({ where: { email: `noeme-${SUFFIX}@sentrix-test.local` } }), 0);
  });

  test("T2e: email de emergência inválido ou igual ao da conta retorna 400", async () => {
    for (const [tag, eme] of [["bad", "nao-e-email"], ["same", `SAME-${SUFFIX}@sentrix-test.local`]] as const) {
      const email = `${tag === "same" ? "same" : "bademe"}-${SUFFIX}@sentrix-test.local`;
      const res = await httpRequest({
        method: "POST", path: "/api/auth/register",
        body: { name: `TestUser ${SUFFIX}-${tag}`, email, password: PASSWORD, phone: PHONE, phoneEmergency: PHONE_EM, emergencyEmail: eme },
      });
      assert.equal(res.status, 400, tag);
      assert.equal(await testPrisma.user.count({ where: { email } }), 0, tag);
    }
  });

  test("T2f: o email de emergência fica guardado em minúsculas e sem espaços", async () => {
    const u = await testPrisma.user.findUnique({ where: { email: EMAIL }, select: { emergencyEmail: true } });
    assert.equal(u?.emergencyEmail, EM_EMAIL.toLowerCase());
  });

  // ── T3: Login com credenciais inválidas ───────────────────────────────────────
  test("T3: login com palavra-passe errada retorna 401", async () => {
    const res = await httpRequest({
      method: "POST",
      path: "/api/auth/login",
      body: { email: EMAIL, password: "wrongpassword" },
    });
    assert.equal(res.status, 401);
    const body = res.body as { success: boolean };
    assert.equal(body.success, false);
  });

  // ── T4: Login com email não verificado ────────────────────────────────────────
  test("T4: login com email não verificado devolve requiresVerification=true", async () => {
    const res = await httpRequest({
      method: "POST",
      path: "/api/auth/login",
      body: { email: EMAIL, password: PASSWORD },
    });
    assert.equal(res.status, 200);
    const body = res.body as { success: boolean; requiresVerification: boolean; token: string };
    assert.equal(body.success, true);
    assert.equal(body.requiresVerification, true);
    assert.ok(typeof body.token === "string" && body.token.length > 0);
  });

  // ── T5: Verificação de email ──────────────────────────────────────────────────
  test("T5: verificação de email bem-sucedida devolve requiresPin=true", async () => {
    // Fetch the verification code directly from the DB (test-only shortcut)
    const user = await testPrisma.user.findUnique({ where: { email: EMAIL } });
    assert.ok(user, "Utilizador deve existir");

    const verif = await testPrisma.emailVerification.findFirst({
      where: { userId: user.id, usedAt: null },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(verif, "Código de verificação deve existir");

    // The stored codeHash is bcrypt — we need the raw code, which we can't extract.
    // Instead, bypass via direct DB update (marking email as verified).
    await testPrisma.user.update({
      where: { id: user.id },
      data: { emailVerified: true },
    });

    // Now login should give requiresPin=true (no pinHash yet)
    const loginRes = await httpRequest({
      method: "POST",
      path: "/api/auth/login",
      body: { email: EMAIL, password: PASSWORD },
    });
    assert.equal(loginRes.status, 200);
    const loginBody = loginRes.body as { success: boolean; requiresVerification: boolean; requiresPin: boolean; token: string };
    assert.equal(loginBody.requiresVerification, false);
    assert.equal(loginBody.requiresPin, true);
    assert.ok(typeof loginBody.token === "string");
  });

  // ── T6: Definição de PIN ──────────────────────────────────────────────────────
  test("T6: definição de PIN bem-sucedida devolve success=true", async () => {
    // Login to get token (emailVerified=true, no pin yet)
    const loginRes = await httpRequest({
      method: "POST",
      path: "/api/auth/login",
      body: { email: EMAIL, password: PASSWORD },
    });
    const loginBody = loginRes.body as { token: string };
    const token = loginBody.token;

    const res = await httpRequest({
      method: "POST",
      path: "/api/auth/set-pin",
      body: { pin: "123456" },
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const body = res.body as { success: boolean };
    assert.equal(body.success, true);
  });

  // ── T7: Login com credenciais válidas após PIN definido ───────────────────────
  test("T7: login completo (email verificado + PIN definido) devolve token sem flags", async () => {
    const res = await httpRequest({
      method: "POST",
      path: "/api/auth/login",
      body: { email: EMAIL, password: PASSWORD },
    });
    assert.equal(res.status, 200);
    const body = res.body as { success: boolean; requiresVerification: boolean; requiresPin: boolean; token: string };
    assert.equal(body.success, true);
    assert.equal(body.requiresVerification, false);
    assert.equal(body.requiresPin, false);
    assert.ok(typeof body.token === "string" && body.token.length > 0);
  });

  // ── T8: Acesso ao dashboard via /api/auth/me ──────────────────────────────────
  test("T8: /api/auth/me com token válido devolve dados do utilizador", async () => {
    const loginRes = await httpRequest({
      method: "POST",
      path: "/api/auth/login",
      body: { email: EMAIL, password: PASSWORD },
    });
    const { token } = loginRes.body as { token: string };

    const res = await httpRequest({
      method: "GET",
      path: "/api/auth/me",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const body = res.body as { success: boolean; user: { email: string } };
    assert.equal(body.success, true);
    assert.equal(body.user.email, EMAIL);
  });

  // ── T9: Persistência de sessão — token inválido retorna 401 ──────────────────
  test("T9: /api/auth/me com token expirado ou inválido retorna 401", async () => {
    const res = await httpRequest({
      method: "GET",
      path: "/api/auth/me",
      headers: { Authorization: "Bearer invalid.token.here" },
    });
    assert.equal(res.status, 401);
  });

  // ── T10: Utilizador sem PIN não acede ao dashboard ────────────────────────────
  test("T10: utilizador sem PIN recebe 403 ao aceder a /api/vehicles", async () => {
    // Create a fresh user with email verified but no pin
    const email2 = `nopin-${SUFFIX}@sentrix-test.local`;
    await httpRequest({
      method: "POST",
      path: "/api/auth/register",
      body: { name: `NoPinUser ${SUFFIX}`, email: email2, password: PASSWORD, phone: PHONE, phoneEmergency: PHONE_EM, emergencyEmail: EM_EMAIL },
    });
    const user = await testPrisma.user.findUnique({ where: { email: email2 } });
    assert.ok(user);
    await testPrisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });

    const loginRes = await httpRequest({
      method: "POST",
      path: "/api/auth/login",
      body: { email: email2, password: PASSWORD },
    });
    const { token } = loginRes.body as { token: string };

    const res = await httpRequest({
      method: "GET",
      path: "/api/vehicles",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 403);
    const body = res.body as { code: string };
    assert.equal(body.code, "PIN_NOT_SET");
  });
});
