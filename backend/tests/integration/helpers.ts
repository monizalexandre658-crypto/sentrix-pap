// Integration test helpers — sets up sentrix_test DB and Express app
import { config as dotenvConfig } from "dotenv";
import { resolve } from "path";
// Load .env.test (contains DATABASE_URL→sentrix_test, REDIS_URL, JWT_SECRET)
dotenvConfig({ path: resolve(process.cwd(), ".env.test"), override: true });
import { createHash, randomBytes } from "crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { getRedis } from "../../src/lib/redis.js";
import { redisNamespace, verifyRuntimeEnvironment } from "../../src/lib/redis-namespace.js";

// ── Build sentrix_test URL from current DATABASE_URL ─────────────────────────
// DATABASE_URL from .env may point to sentrix (prod) or sentrix_test.
// We ALWAYS redirect to sentrix_test for integration tests.
const rawUrl = process.env.DATABASE_URL;
if (!rawUrl) {
  console.error("ABORT: DATABASE_URL is not set.");
  process.exit(1);
}

let TEST_DB_URL: string;
try {
  const dbUrl = new URL(rawUrl);
  dbUrl.pathname = "/sentrix_test";
  TEST_DB_URL = dbUrl.toString();
  // Final safety check
  const testName = new URL(TEST_DB_URL).pathname.replace(/^\//, "");
  if (testName !== "sentrix_test") {
    console.error(`ABORT: Could not construct sentrix_test URL (got "${testName}").`);
    process.exit(1);
  }
} catch (e) {
  console.error("ABORT: Cannot parse DATABASE_URL:", e instanceof Error ? e.message : String(e));
  process.exit(1);
}

// Override so that all subsequent imports (prisma.ts etc.) use sentrix_test
process.env.DATABASE_URL = TEST_DB_URL;

export { TEST_DB_URL };

// ── Prisma client for sentrix_test ───────────────────────────────────────────
const adapter = new PrismaPg({ connectionString: TEST_DB_URL });
export const testPrisma = new PrismaClient({ adapter });

// ── App server ────────────────────────────────────────────────────────────────
// Import app after setting DATABASE_URL so prisma.ts picks up the test URL
process.env.DATABASE_URL = TEST_DB_URL;

// We also need JWT_SECRET and REDIS_URL for app to load
if (!process.env.JWT_SECRET) process.env.JWT_SECRET = "test-jwt-secret-for-integration-tests";
// Os dois fatores do /admin são obrigatórios em produção; os testes antigos entram só com palavra-passe e o
// teste próprio (admin-mfa.test.ts) liga-os.
if (process.env.ADMIN_MFA_REQUIRED === undefined) process.env.ADMIN_MFA_REQUIRED = "false";

// Todos os testes saem do mesmo IP; o limite por IP de produção (60/min) é apenas alargado aqui.
process.env.VEHICLE_RATE_LIMIT_PER_MIN = "100000";
process.env.OCR_EXTRACT_RATE_LIMIT = "100000";
// Os testes nunca enviam emails reais nem consultam serviços externos.
process.env.REPORT_IMMEDIATE_DELIVERY = "off";
process.env.NEARBY_LOOKUP = "off";

let _app: Express.Application | null = null;
let _server: Server | null = null;
let _baseUrl: string = "";

export async function getApp() {
  if (_app) return _app;
  const { default: app } = await import("../../src/app.js");
  _app = app;
  return app;
}

// clearRedis: false só para uma segunda instância que se junta a um teste já em curso (não pode apagar o seu estado).
export async function startServer({ clearRedis = true }: { clearRedis?: boolean } = {}): Promise<string> {
  if (_baseUrl) return _baseUrl;

  // Connect Redis (same pattern as server.ts) so rate limiters work
  const redis = getRedis();
  if (redis.status === "wait") {
    await redis.connect();
  }
  // Wait up to 3 s for Redis ready
  if (redis.status !== "ready") {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Redis not ready after 3s")), 3000);
      redis.once("ready", () => { clearTimeout(t); resolve(); });
      redis.once("error", (e) => { clearTimeout(t); reject(e); });
    });
  }

  if (clearRedis) await clearTestRedisKeys();

  const app = await getApp();
  return new Promise((resolve, reject) => {
    _server = createServer(app as any);
    _server.listen(0, "127.0.0.1", () => {
      const addr = _server!.address() as AddressInfo;
      _baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve(_baseUrl);
    });
    _server.once("error", reject);
  });
}

// Fecha as ligações à base e ao Redis para o processo do node:test poder terminar. Para os ficheiros que
// chamam serviços diretamente (ex.: runWatchdog, que lê o Redis) sem startServer/stopServer.
export async function closeTestConnections(): Promise<void> {
  await testPrisma.$disconnect().catch(() => {});
  try {
    const redis = getRedis();
    if (redis.status === "ready" || redis.status === "connect") await redis.quit();
    else if (redis.status !== "end") redis.disconnect();
  } catch { /* sem Redis configurado ou já fechado */ }
}

export async function stopServer(): Promise<void> {
  await new Promise<void>((resolve) => {
    if (!_server) { resolve(); return; }
    _server.close(() => resolve());
    _server = null;
    _baseUrl = "";
    _app = null;
  });
  // Disconnect Prisma and Redis so node:test process can exit cleanly
  await testPrisma.$disconnect().catch(() => {});
  try {
    const redis = getRedis();
    if (redis.status === "ready" || redis.status === "connect") {
      await redis.quit();
    }
  } catch { /* already disconnected */ }
}

// ── Test data helpers ──────────────────────────────────────────────────────────

export async function createTestUser(suffix: string) {
  return testPrisma.user.create({
    data: {
      name: `TestUser-${suffix}`,
      email: `test-${suffix}@sentrix-test.local`,
      passwordHash: "irrelevant-hash",
    },
  });
}

export async function createTestVehicle(userId: number, suffix: string) {
  // Build a unique plate ≤10 chars — remove non-alphanumeric chars and take
  // the LAST 8 chars so that suffixes like "…-b" differ from the base suffix.
  const key = suffix.replace(/\W/g, "").slice(-8).toUpperCase();
  return testPrisma.vehicle.create({
    data: {
      brand: "TestBrand",
      model: "TestModel",
      plate: `T${key}`.substring(0, 10),
      userId,
    },
  });
}

export async function createTestDevice(vehicleId: number, serial: string) {
  return testPrisma.device.create({
    data: { serial, vehicleId },
  });
}

export async function createUnassociatedDevice(serial: string) {
  return testPrisma.device.create({
    data: { serial },
  });
}

export async function createClaimableDevice(
  serial: string,
  opts: { expiresAt?: Date } = {},
): Promise<{ serial: string; code: string }> {
  const { generateClaimCode, hashClaimCode, normalizeClaimCode } = await import("../../src/lib/claim-code.js");
  const code = generateClaimCode();
  await testPrisma.device.create({
    data: {
      serial,
      claimCodeHash: hashClaimCode(normalizeClaimCode(code)!),
      claimCodeIssuedAt: new Date(),
      claimCodeExpiresAt: opts.expiresAt,
    },
  });
  return { serial, code };
}

export async function createActiveTestUser(suffix: string, pin = "482910") {
  const { default: bcrypt } = await import("bcrypt");
  return testPrisma.user.create({
    data: {
      name: `TestUser-${suffix}`,
      email: `test-${suffix}@sentrix-test.local`,
      passwordHash: "irrelevant-hash",
      emailVerified: true,
      pinHash: await bcrypt.hash(pin, 4),
    },
  });
}

export async function cleanupAuditLogs(where: { userIds: number[] }) {
  await testPrisma.auditLog.deleteMany({ where: { userId: { in: where.userIds } } });
}

export async function provisionDevice(deviceId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await testPrisma.device.update({
    where: { id: deviceId },
    data: { tokenHash },
  });
  return token;
}

export function authHeader(token: string) {
  return { Authorization: `Bearer ${token}` };
}

// ── Cleanup helpers ───────────────────────────────────────────────────────────
// Delete only records created by tests (identified by suffix/serial patterns)

export async function cleanupTestDevice(serial: string) {
  const device = await testPrisma.device.findUnique({ where: { serial } });
  if (device) {
    await testPrisma.vehicleLocation.deleteMany({ where: { deviceId: device.id } });
    await testPrisma.device.delete({ where: { id: device.id } });
  }
}

export async function cleanupTestVehicle(vehicleId: number) {
  await testPrisma.vehicleEvent.deleteMany({ where: { vehicleId } });
  await testPrisma.vehicleLocation.deleteMany({ where: { vehicleId } });
  await testPrisma.vehicle.delete({ where: { id: vehicleId } });
}

export async function cleanupTestUser(email: string) {
  const user = await testPrisma.user.findUnique({ where: { email } });
  if (user) {
    const vehicles = await testPrisma.vehicle.findMany({ where: { userId: user.id } });
    for (const v of vehicles) {
      const device = await testPrisma.device.findUnique({ where: { vehicleId: v.id } });
      if (device) {
        await testPrisma.vehicleLocation.deleteMany({ where: { deviceId: device.id } });
        await testPrisma.device.delete({ where: { id: device.id } });
      }
      await testPrisma.vehicleEvent.deleteMany({ where: { vehicleId: v.id } });
      await testPrisma.vehicleLocation.deleteMany({ where: { vehicleId: v.id } });
      await testPrisma.vehicle.delete({ where: { id: v.id } });
    }
    await testPrisma.user.delete({ where: { id: user.id } });
  }
}

// ── Registo de veículos ───────────────────────────────────────────────────────
// O registo exige um PDF. Por omissão gera um que coincide com os dados pedidos;
// passar document: null envia o pedido sem ficheiro.
export async function registerVehicle(opts: {
  body: Record<string, unknown>;
  headers?: Record<string, string>;
  document?: Buffer | null;
}): Promise<{ status: number; body: unknown }> {
  const { textPdf } = await import("../fixtures/pdf-builder.js");
  const { body } = opts;
  const document =
    opts.document === undefined
      ? textPdf([[
          "CERTIFICADO DE TESTE DO AUTOMOVEL",
          `Matricula: ${body.plate}`,
          `Marca: ${body.brand}`,
          `Modelo: ${body.model}`,
        ]])
      : opts.document;

  const form = new FormData();
  for (const [key, value] of Object.entries(body)) {
    if (value !== undefined && value !== null) form.append(key, String(value));
  }
  if (document) {
    form.append("document", new Blob([new Uint8Array(document)], { type: "application/pdf" }), "documento.pdf");
  }

  const response = await fetch(_baseUrl + "/api/vehicles", {
    method: "POST",
    headers: opts.headers ?? {},
    body: form,
  });
  return { status: response.status, body: await response.json() };
}

// ── HTTP helper ───────────────────────────────────────────────────────────────
export async function httpRequest(opts: {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  baseUrl?: string;
}): Promise<{ status: number; body: unknown; headers: Record<string, string> }> {
  const base = opts.baseUrl ?? _baseUrl;
  const url = base + opts.path;

  const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...opts.headers,
  };

  const response = await fetch(url, {
    method: opts.method,
    headers,
    body: bodyStr,
  });

  let responseBody: unknown;
  const ct = response.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    responseBody = await response.json();
  } else {
    responseBody = await response.text();
  }

  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((v, k) => { responseHeaders[k] = v; });

  return { status: response.status, body: responseBody, headers: responseHeaders };
}

// Apaga só as chaves de teste dos limites de autenticação, das tentativas de PIN e das sessões.
// Recusa-se a correr se o ambiente não for, sem dúvida, sentrix_test. Nunca usa FLUSHDB nem FLUSHALL.
const TEST_REDIS_PATTERNS = ["sentrix_test:auth_*", "sentrix_test:pin_fail:*", "sentrix_test:session:*"] as const;

export async function clearTestRedisKeys(): Promise<number> {
  if (redisNamespace() !== "sentrix_test") {
    throw new Error("ABORT: limpeza Redis recusada — o ambiente não é sentrix_test.");
  }
  if (new URL(process.env.DATABASE_URL ?? "").pathname !== "/sentrix_test") {
    throw new Error("ABORT: limpeza Redis recusada — DATABASE_URL não aponta para sentrix_test.");
  }
  await verifyRuntimeEnvironment(async () => {
    const rows = await testPrisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    return rows[0].db;
  });

  const redis = getRedis();
  let removed = 0;
  for (const pattern of TEST_REDIS_PATTERNS) {
    if (!pattern.startsWith("sentrix_test:")) throw new Error("ABORT: padrão de limpeza fora de sentrix_test.");
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 200);
      cursor = next;
      // Confirmação por chave: só apaga o que começa exatamente pelo prefixo autorizado.
      const safe = keys.filter((key) => key.startsWith(pattern.slice(0, -1)));
      if (safe.length > 0) removed += await redis.unlink(...safe);
    } while (cursor !== "0");
  }
  return removed;
}

// Token de sessão real (sessão criada no Redis como num login), mas já expirado: o que o desbloqueio recebe.
export async function expiredSessionToken(userId: number): Promise<string> {
  const { createSessionToken } = await import("../../src/lib/session-tokens.js");
  const { default: jwt } = await import("jsonwebtoken");
  const claims = jwt.decode(await createSessionToken(userId)) as Record<string, number | string>;
  return reexpire(claims);
}

// Mesmos campos de sessão, com iat/exp no passado (só para testes: simula a passagem de 1 hora).
export async function reexpireToken(token: string): Promise<string> {
  const { default: jwt } = await import("jsonwebtoken");
  return reexpire(jwt.decode(token) as Record<string, number | string>);
}

async function reexpire(claims: Record<string, number | string>): Promise<string> {
  const { default: jwt } = await import("jsonwebtoken");
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({ ...claims, iat: now - 3700, exp: now - 60 }, process.env.JWT_SECRET!, { algorithm: "HS256" });
}

// Escreve uma sessão à mão, só em sentrix_test, para testar prazos e TTL que um login real não produz.
// expireAtMs: null deixa a chave sem prazo (para provar que é recusada).
export async function writeTestSession(opts: {
  sid: string;
  userId: number;
  authTime: number;
  currentJti: string;
  expireAtMs: number | null;
}): Promise<string> {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: writeTestSession só em sentrix_test.");
  const key = `sentrix_test:session:${opts.sid}`;
  const redis = getRedis();
  await redis.hset(key, { userId: String(opts.userId), authTime: String(opts.authTime), currentJti: opts.currentJti });
  if (opts.expireAtMs !== null) await redis.pexpireat(key, opts.expireAtMs);
  return key;
}
