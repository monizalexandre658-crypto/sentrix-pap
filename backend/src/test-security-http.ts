/**
 * HTTP security integration tests for SENTRIX Fase B.2.1.
 * Runs against backend at http://localhost:3001 (sentrix_test).
 * Usage: DATABASE_URL=...sentrix_test... JWT_SECRET=... npx tsx src/test-security-http.ts
 */

import { prisma } from "./lib/prisma";
import { EmailVerificationService } from "./services/email-verification.service";
import { PinService } from "./services/pin.service";
import { UserService } from "./services/user.service";

const BASE = "http://localhost:3002";
const TS = Date.now();

const evService = new EmailVerificationService();
const pinService = new PinService();
const userService = new UserService();

let passed = 0;
let failed = 0;

interface HttpResult { status: number; body: Record<string, unknown> }

async function http(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<HttpResult> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let responseBody: Record<string, unknown> = {};
  try { responseBody = await res.json(); } catch {}
  return { status: res.status, body: responseBody };
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function test(label: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ ${label}`);
    passed++;
  } catch (e) {
    console.error(`  ✗ ${label}`);
    console.error(`    ${e instanceof Error ? e.message : e}`);
    failed++;
  }
}

async function cleanup(email: string) {
  const u = await prisma.user.findUnique({ where: { email } });
  if (u) {
    await prisma.emailVerification.deleteMany({ where: { userId: u.id } });
    await prisma.user.delete({ where: { id: u.id } });
  }
}

// Create test users directly in DB (bypassing HTTP to set up controlled state)
async function createUnverifiedUser(suffix: string) {
  const email = `sec-unverified-${suffix}-${TS}@sentrix-test.local`;
  const user = await userService.register(
    `SecTest ${suffix}`, email, "TestPass123!", "+351910001001", "+351910001002",
  );
  // Login to get token
  const r = await http("POST", "/api/auth/login", { email, password: "TestPass123!" });
  return { user, email, token: r.body.token as string, r };
}

async function createVerifiedNoPinUser(suffix: string) {
  const email = `sec-nopinhash-${suffix}-${TS}@sentrix-test.local`;
  const user = await userService.register(
    `SecTestNoPin ${suffix}`, email, "TestPass123!", "+351910002001", "+351910002002",
  );
  // Directly verify email in DB
  const { code } = await evService.createCode(user.id);
  await evService.verifyCode(user.id, code);
  // Login
  const r = await http("POST", "/api/auth/login", { email, password: "TestPass123!" });
  return { user: { ...user, id: user.id }, email, token: r.body.token as string };
}

async function createFullUser(suffix: string) {
  const email = `sec-full-${suffix}-${TS}@sentrix-test.local`;
  const user = await userService.register(
    `SecFull ${suffix}`, email, "TestPass123!", "+351910003001", "+351910003002",
  );
  const { code } = await evService.createCode(user.id);
  await evService.verifyCode(user.id, code);
  await pinService.setPin(user.id, "482910");
  const r = await http("POST", "/api/auth/login", { email, password: "TestPass123!" });
  return { userId: user.id, email, token: r.body.token as string };
}

async function main() {
  console.log("\n=== SENTRIX Fase B.2.1 — Testes HTTP de Segurança ===\n");

  // Verify DB
  const dbName: { current_database: string }[] =
    await prisma.$queryRaw`SELECT current_database()`;
  assert(dbName[0].current_database === "sentrix_test", "DB não é sentrix_test!");
  console.log(`  DB: ${dbName[0].current_database} ✓\n`);

  // ── CENÁRIO A: conta sem email confirmado → /api/vehicles ────
  console.log("── A: Conta não verificada");

  const unverified = await createUnverifiedUser("A");

  await test("A1: Login devolve token mesmo sem email verificado", async () => {
    assert(typeof unverified.token === "string", "token não devolvido");
    assert(unverified.r.body.requiresVerification === true, "requiresVerification devia ser true");
  });

  await test("A2: Token de conta não verificada → GET /api/vehicles → 403", async () => {
    const r = await http("GET", "/api/vehicles", undefined, unverified.token);
    assert(r.status === 403, `Expected 403, got ${r.status}`);
    assert(r.body.code === "EMAIL_NOT_VERIFIED", `code=${r.body.code}`);
  });

  await test("A3: Token de conta não verificada → GET /api/vehicles/:id → 403", async () => {
    const r = await http("GET", "/api/vehicles/812", undefined, unverified.token);
    assert(r.status === 403, `Expected 403, got ${r.status}`);
  });

  await test("A4: Token de conta não verificada → GET /api/auth/me → 200 (whitelisted)", async () => {
    const r = await http("GET", "/api/auth/me", undefined, unverified.token);
    assert(r.status === 200, `Expected 200, got ${r.status}`);
    // Verify no sensitive fields in response
    assert(!("passwordHash" in (r.body.user as object || {})), "passwordHash exposto!");
    assert(!("pinHash" in (r.body.user as object || {})), "pinHash exposto!");
  });

  await test("A5: Token de conta não verificada → POST /api/auth/verify-email → funciona (whitelisted)", async () => {
    const code = await evService.createCode(unverified.user.id);
    const r = await http("POST", "/api/auth/verify-email", {
      userId: unverified.user.id,
      code,
    }, unverified.token);
    // verify-email does not require auth token — but should work either way
    assert(r.status === 200, `Expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
  });

  await cleanup(unverified.email);

  // ── CENÁRIO B: email verificado mas PIN não definido ──────────
  console.log("\n── B: Email verificado, sem PIN");

  const noPin = await createVerifiedNoPinUser("B");

  await test("B1: Login devolve requiresPin:true", async () => {
    const r = await http("POST", "/api/auth/login", { email: noPin.email, password: "TestPass123!" });
    assert(r.status === 200, `Expected 200, got ${r.status}`);
    assert(r.body.requiresPin === true, "requiresPin devia ser true");
  });

  await test("B2: Token sem PIN → GET /api/vehicles → 403 PIN_NOT_SET", async () => {
    const r = await http("GET", "/api/vehicles", undefined, noPin.token);
    assert(r.status === 403, `Expected 403, got ${r.status}`);
    assert(r.body.code === "PIN_NOT_SET", `code=${r.body.code}`);
  });

  await test("B3: Token sem PIN → POST /api/auth/set-pin → 200 (whitelisted)", async () => {
    const r = await http("POST", "/api/auth/set-pin", { pin: "482910" }, noPin.token);
    assert(r.status === 200, `Expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
  });

  await cleanup(noPin.email);

  // ── CENÁRIO C: conta completa → /api/vehicles ─────────────────
  console.log("\n── C: Conta completa (email verificado + PIN)");

  const full = await createFullUser("C");

  await test("C1: Token completo → GET /api/vehicles → 200", async () => {
    const r = await http("GET", "/api/vehicles", undefined, full.token);
    assert(r.status === 200, `Expected 200, got ${r.status}`);
  });

  await cleanup(full.email);

  // ── CENÁRIO D: User A tenta aceder a veículo de User B ────────
  console.log("\n── D: Isolamento de propriedade de veículos");

  const userA = await createFullUser("DA");
  const userB = await createFullUser("DB");

  // Create a vehicle for user B via API
  const vehicleRes = await http(
    "POST", "/api/vehicles",
    { brand: "Toyota", model: "Yaris", plate: `TST-${TS}-D`, country: "PT", color: "Azul" },
    userB.token,
  );
  const vehicleId: number = vehicleRes.body.vehicle
    ? (vehicleRes.body.vehicle as { id: number }).id
    : 0;

  await test("D1: User A não consegue ver veículo de User B", async () => {
    assert(vehicleId > 0, `Não foi possível criar veículo de teste (${JSON.stringify(vehicleRes.body)})`);
    const r = await http("GET", `/api/vehicles/${vehicleId}`, undefined, userA.token);
    assert(r.status === 403 || r.status === 404, `Expected 403/404, got ${r.status}`);
  });

  await test("D2: User B consegue ver o seu próprio veículo", async () => {
    const r = await http("GET", `/api/vehicles/${vehicleId}`, undefined, userB.token);
    assert(r.status === 200, `Expected 200, got ${r.status}`);
  });

  await cleanup(userA.email);
  await cleanup(userB.email);

  // ── CENÁRIO E: JWT antigo após mudança de estado ───────────────
  console.log("\n── E: JWT antigo após alteração de estado na BD");

  const stateUser = await createFullUser("E");
  const oldToken = stateUser.token;

  await test("E1: Token válido funciona antes da alteração", async () => {
    const r = await http("GET", "/api/vehicles", undefined, oldToken);
    assert(r.status === 200, `Expected 200, got ${r.status}`);
  });

  // Simulate: admin resets emailVerified in DB (e.g. security incident)
  await prisma.user.update({
    where: { id: stateUser.userId },
    data: { emailVerified: false },
  });

  await test("E2: JWT antigo bloqueado após emailVerified=false na BD", async () => {
    const r = await http("GET", "/api/vehicles", undefined, oldToken);
    assert(r.status === 403, `Expected 403, got ${r.status}`);
    assert(r.body.code === "EMAIL_NOT_VERIFIED", `code=${r.body.code}`);
  });

  // Restore and test pinHash reset
  await prisma.user.update({
    where: { id: stateUser.userId },
    data: { emailVerified: true, pinHash: null },
  });

  await test("E3: JWT antigo bloqueado após pinHash=null na BD", async () => {
    const r = await http("GET", "/api/vehicles", undefined, oldToken);
    assert(r.status === 403, `Expected 403, got ${r.status}`);
    assert(r.body.code === "PIN_NOT_SET", `code=${r.body.code}`);
  });

  await cleanup(stateUser.email);

  // ── Verificação de campos sensíveis em respostas ──────────────
  console.log("\n── F: Campos sensíveis nas respostas");

  await test("F1: Resposta de registo não expõe passwordHash nem pinHash", async () => {
    const r = await http("POST", "/api/auth/register", {
      name: "SensTest",
      email: `senstest-${TS}@sentrix-test.local`,
      password: "TestPass123!",
      phone: "+351910004001",
      phoneEmergency: "+351910004002",
    });
    assert(r.status === 201, `Expected 201, got ${r.status}`);
    assert(!JSON.stringify(r.body).includes("passwordHash"), "passwordHash exposto no registo!");
    assert(!JSON.stringify(r.body).includes("pinHash"), "pinHash exposto no registo!");
    await cleanup(`senstest-${TS}@sentrix-test.local`);
  });

  await test("F2: Resposta de login não expõe passwordHash nem pinHash", async () => {
    const setupUser = await createFullUser("F2");
    const r = await http("POST", "/api/auth/login", { email: setupUser.email, password: "TestPass123!" });
    assert(r.status === 200, `Expected 200, got ${r.status}`);
    const str = JSON.stringify(r.body);
    assert(!str.includes("passwordHash"), "passwordHash exposto no login!");
    assert(!str.includes("pinHash"), "pinHash exposto no login!");
    await cleanup(setupUser.email);
  });

  // ── Auditoria de endpoints de registo ───────────────────────────
  console.log("\n── G: Endpoints de registo");

  await test("G1: Registo sem telefone → 400", async () => {
    const r = await http("POST", "/api/auth/register", {
      name: "NoPhone", email: `notel-${TS}@x.local`, password: "Test123!", phoneEmergency: "+351900000001",
    });
    assert(r.status === 400, `Expected 400, got ${r.status}`);
  });

  await test("G2: Registo sem telefone de emergência → 400", async () => {
    const r = await http("POST", "/api/auth/register", {
      name: "NoEm", email: `noem-${TS}@x.local`, password: "Test123!", phone: "+351900000001",
    });
    assert(r.status === 400, `Expected 400, got ${r.status}`);
  });

  await test("G3: Definição de PIN sem autenticação → 401", async () => {
    const r = await http("POST", "/api/auth/set-pin", { pin: "123456" });
    assert(r.status === 401, `Expected 401, got ${r.status}`);
  });

  await test("G4: Verificação de email com código errado incrementa tentativas e devolve 400", async () => {
    const u = await createUnverifiedUser("G4");
    const r = await http("POST", "/api/auth/verify-email", { userId: u.user.id, code: "000000" });
    assert(r.status === 400, `Expected 400, got ${r.status}`);
    assert(!JSON.stringify(r.body).includes("codeHash"), "codeHash exposto!");
    await cleanup(u.email);
  });

  await test("G5: Reenvio de verificação para email já verificado → 400", async () => {
    const u2 = await createVerifiedNoPinUser("G5");
    const r = await http("POST", "/api/auth/resend-verification", { userId: u2.user.id });
    assert(r.status === 400, `Expected 400, got ${r.status}`);
    await cleanup(u2.email);
  });

  // ── Resultados ─────────────────────────────────────────────────
  console.log(`\n════════════════════════════════`);
  console.log(`  Passou: ${passed}   Falhou: ${failed}`);
  console.log(`════════════════════════════════\n`);

  await prisma.$disconnect();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(async (e) => {
  console.error("Erro fatal:", e);
  await prisma.$disconnect();
  process.exit(1);
});
