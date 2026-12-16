// "Entrar com Google": fluxo completo pelo HTTP, com a verificação do token Google simulada.
// A verificação real (assinatura, issuer, audience, validade) é feita pela google-auth-library
// e precisa de um token emitido pela Google; aqui substitui-se só essa chamada.
import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { startServer, stopServer, testPrisma, httpRequest } from "./helpers.js";
import { GoogleAuthService } from "../../src/services/google-auth.service.js";
import { ValidationError } from "../../src/errors/validation-error.js";

const SUFFIX = "gg-" + Date.now();
const EMAIL = `google-${SUFFIX}@sentrix-test.local`;
const PW_EMAIL = `pw-${SUFFIX}@sentrix-test.local`;
const prevClientId = process.env.GOOGLE_CLIENT_ID;

// Tokens falsos → payloads (só existem dentro deste teste).
const PAYLOADS: Record<string, Record<string, unknown>> = {
  "tok-new": { iss: "https://accounts.google.com", aud: "test-client", sub: `g-${SUFFIX}`, email: EMAIL, email_verified: true, name: "Teste Google" },
  "tok-unverified": { iss: "https://accounts.google.com", aud: "test-client", sub: `g2-${SUFFIX}`, email: `u-${SUFFIX}@sentrix-test.local`, email_verified: false },
  "tok-new2": { iss: "https://accounts.google.com", aud: "test-client", sub: `g4-${SUFFIX}`, email: `n2-${SUFFIX}@sentrix-test.local`, email_verified: true },
  "tok-pw-email": { iss: "https://accounts.google.com", aud: "test-client", sub: `g3-${SUFFIX}`, email: PW_EMAIL, email_verified: true },
};

before(async () => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  mock.method(GoogleAuthService.prototype, "verifyIdToken", async (token: string) => {
    const p = PAYLOADS[token];
    if (!p) throw new ValidationError("Token Google inválido ou expirado.");
    return p;
  });
  await startServer();
});

after(async () => {
  mock.restoreAll();
  if (prevClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
  else process.env.GOOGLE_CLIENT_ID = prevClientId;
  const users = await testPrisma.user.findMany({ where: { email: { contains: SUFFIX } } });
  for (const u of users) {
    await testPrisma.emailVerification.deleteMany({ where: { userId: u.id } });
    await testPrisma.user.delete({ where: { id: u.id } });
  }
  await stopServer();
});

describe("Entrar com Google", () => {
  test("G1: /google/config diz se está ativo e só devolve o Client ID", async () => {
    let res = await httpRequest({ method: "GET", path: "/api/auth/google/config" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { enabled: true, clientId: "test-client.apps.googleusercontent.com" });
    const saved = process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_ID;
    try {
      res = await httpRequest({ method: "GET", path: "/api/auth/google/config" });
      assert.deepEqual(res.body, { enabled: false, clientId: null });
    } finally {
      process.env.GOOGLE_CLIENT_ID = saved;
    }
  });

  test("G2: conta nova pede os telefones antes de ser criada", async () => {
    const res = await httpRequest({ method: "POST", path: "/api/auth/google", body: { idToken: "tok-new" } });
    assert.equal(res.status, 200);
    const b = res.body as Record<string, unknown>;
    assert.equal(b.requiresProfile, true);
    assert.equal(b.token, undefined, "sem telefones não há sessão");
    assert.equal(await testPrisma.user.count({ where: { email: EMAIL } }), 0);
  });

  test("G2b: com telefones mas sem email de emergência, continua a pedir o perfil", async () => {
    const res = await httpRequest({
      method: "POST", path: "/api/auth/google",
      body: { idToken: "tok-new", phone: "+5511987654321", phoneEmergency: "+447700900123" },
    });
    assert.equal(res.status, 200);
    assert.equal((res.body as Record<string, unknown>).requiresProfile, true);
    assert.equal(await testPrisma.user.count({ where: { email: EMAIL } }), 0);
  });

  test("G3: com telefones (de qualquer país), cria a conta verificada e pede o PIN", async () => {
    const res = await httpRequest({
      method: "POST", path: "/api/auth/google",
      body: { idToken: "tok-new", phone: "+5511987654321", phoneEmergency: "+447700900123", emergencyEmail: "Contacto.G3@Sentrix-Test.local" },
    });
    assert.equal(res.status, 200);
    const b = res.body as { token?: string; requiresPin?: boolean; user?: Record<string, unknown> };
    assert.ok(b.token);
    assert.equal(b.requiresPin, true);
    assert.equal(b.user?.passwordHash, undefined);
    assert.equal(b.user?.pinHash, undefined);
    const u = await testPrisma.user.findUnique({ where: { email: EMAIL } });
    assert.equal(u?.authProvider, "google");
    assert.equal(u?.emailVerified, true);
    assert.equal(u?.phone, "+5511987654321");
    assert.equal(u?.emergencyEmail, "contacto.g3@sentrix-test.local");
    assert.equal(b.user?.duressPinHash, undefined);
  });

  test("G4: o mesmo utilizador Google volta a entrar sem pedir telefones", async () => {
    const res = await httpRequest({ method: "POST", path: "/api/auth/google", body: { idToken: "tok-new" } });
    assert.equal(res.status, 200);
    assert.ok((res.body as { token?: string }).token);
    assert.equal(await testPrisma.user.count({ where: { email: EMAIL } }), 1);
  });

  test("G5: recusas — token inválido, email não verificado, email de conta com palavra-passe", async () => {
    let res = await httpRequest({ method: "POST", path: "/api/auth/google", body: { idToken: "falso" } });
    assert.equal(res.status, 400);
    res = await httpRequest({ method: "POST", path: "/api/auth/google", body: {} });
    assert.equal(res.status, 400);
    res = await httpRequest({ method: "POST", path: "/api/auth/google", body: { idToken: "tok-unverified", phone: "+351910000001", phoneEmergency: "+351910000002" } });
    assert.equal(res.status, 400);
    const reg = await httpRequest({
      method: "POST", path: "/api/auth/register",
      body: { name: "Com palavra-passe", email: PW_EMAIL, password: "TestPass123!", phone: "+351910000003", phoneEmergency: "+351910000004", emergencyEmail: "contacto.g5@sentrix-test.local" },
    });
    assert.equal(reg.status, 201);
    res = await httpRequest({ method: "POST", path: "/api/auth/google", body: { idToken: "tok-pw-email", phone: "+351910000005", phoneEmergency: "+351910000006" } });
    assert.equal(res.status, 409, "não se junta em silêncio a uma conta existente");
    const u = await testPrisma.user.findUnique({ where: { email: PW_EMAIL } });
    assert.equal(u?.googleId, null);
  });

  test("G6: telefone fora do formato internacional é recusado e a conta não é criada", async () => {
    const res = await httpRequest({
      method: "POST", path: "/api/auth/google",
      body: { idToken: "tok-new2", phone: "910000000", phoneEmergency: "+351910000002", emergencyEmail: "contacto.g6@sentrix-test.local" },
    });
    assert.equal(res.status, 400);
    assert.equal(await testPrisma.user.count({ where: { email: `n2-${SUFFIX}@sentrix-test.local` } }), 0);
  });
});
