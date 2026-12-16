// Dois fatores na administração (TOTP). Só sentrix_test.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { authHeader, cleanupAuditLogs, cleanupTestUser, createActiveTestUser, httpRequest, startServer, stopServer, testPrisma } from "./helpers.js";
import { getRedis } from "../../src/lib/redis.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { base32Decode, currentStep, totpAt, verifyTotp } from "../../src/lib/totp.js";

const STAMP = Date.now();
const PIN = "482910";
const PASSWORD = "Admin-Mfa-Teste-9!";
type Json = Record<string, any>;
const ids: Json = { users: [] as number[], emails: [] as string[] };
const post = (path: string, body: Json = {}, token?: string) => httpRequest({ method: "POST", path, headers: token ? authHeader(token) : {}, body });
const get = (path: string, token: string) => httpRequest({ method: "GET", path, headers: authHeader(token) });

async function staff(name: string, role: "ADMIN" | "INSTALLER") {
  const u = await createActiveTestUser(`mfa-${name}-${STAMP}`, PIN);
  ids.users.push(u.id);
  ids.emails.push(u.email);
  const { default: bcrypt } = await import("bcrypt");
  await testPrisma.user.update({ where: { id: u.id }, data: { role, passwordHash: await bcrypt.hash(PASSWORD, 4) } });
  return u;
}
const login = (email: string, area: "admin" | "installer" = "admin") =>
  post(area === "admin" ? "/api/admin/auth/login" : "/api/installer/auth/login", { email, password: PASSWORD });

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: só em sentrix_test");
  process.env.ADMIN_MFA_REQUIRED = "true";
  await startServer();
  // Limites de tentativas por IP de corridas anteriores (15 min) não podem contar aqui.
  const keys = [...(await getRedis().keys(`${redisNamespace()}:admin_login:*`)), ...(await getRedis().keys(`${redisNamespace()}:installer_login:*`)),
    ...(await getRedis().keys(`${redisNamespace()}:admin_mfa_limit:*`))];
  if (keys.length) await getRedis().del(...keys);
  ids.admin = await staff("admin", "ADMIN");
  ids.tech = await staff("tech", "INSTALLER");
});

after(async () => {
  process.env.ADMIN_MFA_REQUIRED = "false";
  await cleanupAuditLogs({ userIds: ids.users });
  for (const email of ids.emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("Dois fatores na administração", () => {
  test("M00: código igual ao exemplo da norma (RFC 6238, T=59 s)", () => {
    const secret = Buffer.from("12345678901234567890");
    assert.equal(totpAt(secret, Math.floor(59 / 30)), "287082");
    assert.equal(verifyTotp(secret, "287082", 59_000), 1);
    assert.equal(verifyTotp(secret, "287082", 59_000, 1), null, "o mesmo passo não serve duas vezes");
  });

  test("M01: sem dois fatores, entra mas só pode ativá-los", async () => {
    const r = await login(ids.admin.email);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const b = r.body as Json;
    assert.ok(b.token);
    assert.equal(b.user.mfaSetupRequired, true);
    ids.token = b.token;
    const blocked = await get("/api/admin/overview", ids.token);
    assert.equal(blocked.status, 403);
    assert.equal((blocked.body as Json).code, "MFA_SETUP_REQUIRED");
    assert.equal((await get("/api/admin/me", ids.token)).status, 200);
  });

  test("M02: ativar pede o PIN e um código certo; devolve 8 códigos de recuperação", async () => {
    const s = await post("/api/admin/mfa/setup", {}, ids.token);
    assert.equal(s.status, 200);
    const b = s.body as Json;
    assert.match(b.otpauthUri, /^otpauth:\/\/totp\/SentriX:/);
    ids.secret = base32Decode(b.secret);
    const code = totpAt(ids.secret, currentStep());
    assert.equal((await post("/api/admin/mfa/enable", { code }, ids.token)).status, 403, "sem PIN");
    assert.equal((await post("/api/admin/mfa/enable", { code: code === "000000" ? "111111" : "000000", pin: PIN }, ids.token)).status, 400);
    const ok = await post("/api/admin/mfa/enable", { code, pin: PIN }, ids.token);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    ids.recovery = (ok.body as Json).recoveryCodes as string[];
    assert.equal(ids.recovery.length, 8);
    const u = await testPrisma.user.findUniqueOrThrow({ where: { id: ids.admin.id } });
    assert.ok(u.totpEnabledAt);
    assert.ok(u.totpSecret && !u.totpSecret.includes((ok.body as Json).secret ?? "§"), "segredo guardado cifrado");
    assert.ok(!u.totpRecoveryHashes.includes(ids.recovery[0]), "os códigos guardam-se só como hash");
    assert.equal((await get("/api/admin/overview", ids.token)).status, 200, "já pode usar o painel");
  });

  test("M03: a entrada passa a ter dois passos; o mesmo código não serve duas vezes", async () => {
    const r = await login(ids.admin.email);
    assert.equal(r.status, 200);
    assert.equal((r.body as Json).mfaRequired, true);
    assert.equal((r.body as Json).token, undefined, "sem token antes do código");
    const mfaToken = (r.body as Json).mfaToken;
    const used = totpAt(ids.secret, currentStep());
    const reuse = await post("/api/admin/auth/mfa", { mfaToken, code: used });
    assert.equal(reuse.status, 401, "o código da ativação já foi usado");
    const next = totpAt(ids.secret, currentStep() + 1);
    const ok = await post("/api/admin/auth/mfa", { mfaToken, code: next });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok((ok.body as Json).token);
    assert.equal((await post("/api/admin/auth/mfa", { mfaToken, code: next })).status, 401, "o bilhete só serve uma vez");
  });

  test("M04: código de recuperação serve uma vez", async () => {
    const first = (await login(ids.admin.email)).body as Json;
    const ok = await post("/api/admin/auth/mfa", { mfaToken: first.mfaToken, code: ids.recovery[0].toLowerCase() });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const second = (await login(ids.admin.email)).body as Json;
    assert.equal((await post("/api/admin/auth/mfa", { mfaToken: second.mfaToken, code: ids.recovery[0] })).status, 401);
    assert.ok(await testPrisma.auditLog.findFirst({ where: { userId: ids.admin.id, action: "ADMIN_LOGIN", outcome: "OK_RECOVERY_CODE" } }));
  });

  test("M05: 5 códigos errados fecham o bilhete", async () => {
    const keys = await getRedis().keys(`${redisNamespace()}:admin_*`);
    const limits = keys.filter((k) => /:admin_(login|mfa_limit):/.test(k));
    if (limits.length) await getRedis().del(...limits);
    const t = ((await login(ids.admin.email)).body as Json).mfaToken;
    for (let i = 0; i < 5; i++) assert.equal((await post("/api/admin/auth/mfa", { mfaToken: t, code: "000000" })).status, 401);
    const locked = await post("/api/admin/auth/mfa", { mfaToken: t, code: totpAt(ids.secret, currentStep() + 1) });
    assert.equal(locked.status, 429);
    assert.equal((await post("/api/admin/auth/mfa", { mfaToken: t, code: "123456" })).status, 401, "depois deixa de existir");
  });

  test("M06: o instalador não muda (entra só com a palavra-passe)", async () => {
    const r = await login(ids.tech.email, "installer");
    assert.equal(r.status, 200);
    assert.ok((r.body as Json).token);
    assert.equal((r.body as Json).user.mfaSetupRequired, false);
  });
});
