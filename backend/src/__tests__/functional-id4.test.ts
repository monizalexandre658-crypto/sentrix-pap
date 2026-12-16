/**
 * SENTRIX — Testes Funcionais da Conta Técnica ID 4
 *
 * 12 testes funcionais HTTP contra sentrix_test.
 * Execução: npm run test:functional-id4
 *
 * Requisitos: sentrix_test acessível, Redis disponível em localhost:6379.
 */

import assert from "node:assert/strict";
import { describe, it, before, after } from "node:test";
import http from "node:http";
import bcrypt from "bcrypt";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";

// ---------------------------------------------------------------------------
// Guardar de falhar se não for sentrix_test
// ---------------------------------------------------------------------------
const DB_URL = process.env.DATABASE_URL ?? "";
if (!DB_URL.includes("sentrix_test")) {
  console.error(
    `[ABORT] DATABASE_URL não aponta para sentrix_test.\n  URL: ${DB_URL.replace(/:[^:@]+@/, ":***@")}`,
  );
  process.exit(1);
}

const testPrisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: DB_URL }),
});

// ---------------------------------------------------------------------------
// Variáveis de estado partilhadas entre testes
// ---------------------------------------------------------------------------
const TEST_PASSWORD = "SentriXTest@2026!";
const TEST_PIN = "123456"; // definido pelo bootstrap script
let server: http.Server;
let baseUrl: string;
let tokenId4: string;
let tokenOtherUser: number; // userId de outro utilizador de teste
let tokenOther: string;

// ---------------------------------------------------------------------------
// Utilitário: fazer pedidos HTTP ao servidor de testes
// ---------------------------------------------------------------------------
async function api(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; data: unknown }> {
  const url = `${baseUrl}${path}`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

// ---------------------------------------------------------------------------
// Setup: iniciar servidor e preparar dados
// ---------------------------------------------------------------------------
before(async () => {
  // 1. Confirmar DB real
  const dbCheck = await testPrisma.$queryRaw<[{ current_database: string }]>`
    SELECT current_database()
  `;
  assert.equal(dbCheck[0]?.current_database, "sentrix_test", "Deve estar ligado a sentrix_test");

  // 2. Garantir que o utilizador ID 4 existe com emailVerified=true e pinHash definido
  const user4 = await testPrisma.user.findUnique({ where: { id: 4 } });
  assert.ok(user4, "Utilizador ID 4 deve existir em sentrix_test");
  assert.equal(user4!.emailVerified, true, "emailVerified deve ser true após bootstrap");
  assert.ok(user4!.pinHash, "pinHash deve estar definido após bootstrap");

  // 3. Definir password de teste válida para o utilizador ID 4
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
  await testPrisma.user.update({
    where: { id: 4 },
    data: { passwordHash, updatedAt: new Date() },
  });

  // 4. Criar utilizador de teste adicional (conta normal não verificada) para testes de isolamento
  const otherUser = await testPrisma.user.create({
    data: {
      name: "Outro Utilizador Teste",
      email: `outro.${Date.now()}@sentrix-test.local`,
      passwordHash: await bcrypt.hash("OutroPassword@2026!", 10),
      emailVerified: false,
      phone: "+351910000099",
      phoneEmergency: "+351910000090",
    },
  });
  tokenOtherUser = otherUser.id;

  // 5. Conectar Redis antes de importar o app (igual ao server.ts)
  const { getRedis } = await import("../lib/redis");
  const redis = getRedis();
  if (redis.status !== "ready") {
    await new Promise<void>((resolve, reject) => {
      const TIMEOUT_MS = 5000;
      const timer = setTimeout(() => {
        reject(new Error("Redis não ficou pronto dentro do tempo limite (5s)"));
      }, TIMEOUT_MS);
      redis.once("ready", () => { clearTimeout(timer); resolve(); });
      redis.once("error", (err) => { clearTimeout(timer); reject(err); });
      if (redis.status === "wait") {
        redis.connect().catch(() => {});
      }
    });
  }

  // 6. Iniciar servidor Express na porta aleatória
  const { default: app } = await import("../app");
  await new Promise<void>((resolve, reject) => {
    server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => resolve());
    server.on("error", reject);
  });

  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  console.log(`[INFO] Servidor de testes em ${baseUrl}`);
});

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------
after(async () => {
  // Fechar servidor
  await new Promise<void>((resolve) => server.close(() => resolve()));

  // Limpar utilizador temporário
  await testPrisma.vehicle.deleteMany({ where: { userId: tokenOtherUser } });
  await testPrisma.emailVerification.deleteMany({ where: { userId: tokenOtherUser } });
  await testPrisma.user.deleteMany({ where: { id: tokenOtherUser } });

  await testPrisma.$disconnect();

  // Fechar o Redis aberto no before(): sem isto o processo do node:test não termina.
  const { getRedis } = await import("../lib/redis");
  const redis = getRedis();
  if (redis.status === "ready" || redis.status === "connect") {
    await redis.quit().catch(() => {});
  }
});

// ===========================================================================
// TESTES FUNCIONAIS
// ===========================================================================

describe("TF01 — Login com palavra-passe correta", () => {
  it("deve devolver token e dados do utilizador", async () => {
    const r = await api("POST", "/api/auth/login", {
      email: "terceirotilizador@sentrix.local",
      password: TEST_PASSWORD,
    });
    assert.equal(r.status, 200, `Esperado 200, obtido ${r.status}: ${JSON.stringify(r.data)}`);
    const d = r.data as Record<string, unknown>;
    assert.equal(d.success, true);
    assert.ok(typeof d.token === "string" && d.token.length > 0, "token deve estar presente");
    tokenId4 = d.token as string;

    // Confirmar que não expõe hashes
    const user = d.user as Record<string, unknown>;
    assert.equal(user.passwordHash, undefined, "passwordHash não deve ser exposto");
    assert.equal(user.pinHash, undefined, "pinHash não deve ser exposto");
  });
});

describe("TF02 — Login com palavra-passe incorreta", () => {
  it("deve devolver 401", async () => {
    const r = await api("POST", "/api/auth/login", {
      email: "terceirotilizador@sentrix.local",
      password: "PalavraPasseErrada!",
    });
    assert.equal(r.status, 401, `Esperado 401, obtido ${r.status}`);
    const d = r.data as Record<string, unknown>;
    assert.equal(d.success, false);
  });
});

describe("TF03 — GET /api/auth/me", () => {
  it("deve devolver os dados do utilizador ID 4", async () => {
    assert.ok(tokenId4, "Token deve estar disponível (TF01 deve ter corrido primeiro)");
    const r = await api("GET", "/api/auth/me", undefined, tokenId4);
    assert.equal(r.status, 200, `Esperado 200, obtido ${r.status}: ${JSON.stringify(r.data)}`);
    const d = r.data as Record<string, unknown>;
    const user = d.user as Record<string, unknown>;
    assert.equal(user.id, 4);
    assert.equal(user.email, "terceirotilizador@sentrix.local");
    assert.equal(user.emailVerified, true);
    // Não deve expor hashes
    assert.equal(user.passwordHash, undefined);
    assert.equal(user.pinHash, undefined);
  });
});

describe("TF04 — Definição e validação do PIN", () => {
  it("deve recusar redefinir o PIN pelo set-pin quando já está definido (409)", async () => {
    assert.ok(tokenId4, "Token necessário");
    const r = await api("POST", "/api/auth/set-pin", { pin: TEST_PIN }, tokenId4);
    // PIN já está definido: set-pin só configura o primeiro PIN (alterar exige /change-pin com o PIN atual)
    assert.equal(r.status, 409, `Status inesperado: ${r.status}`);
    const d = r.data as Record<string, unknown>;
    assert.equal(d.code, "PIN_ALREADY_SET");
  });
});

describe("TF05 — GET /api/vehicles (lista de veículos)", () => {
  it("deve devolver os veículos do utilizador ID 4", async () => {
    assert.ok(tokenId4, "Token necessário");
    const r = await api("GET", "/api/vehicles", undefined, tokenId4);
    assert.equal(r.status, 200, `Esperado 200, obtido ${r.status}: ${JSON.stringify(r.data)}`);
    const d = r.data as Record<string, unknown>;
    assert.equal(d.success, true);
    const vehicles = d.vehicles as unknown[];
    assert.ok(Array.isArray(vehicles), "vehicles deve ser array");
    assert.ok(vehicles.length >= 6, `Esperados >= 6 veículos, obtidos ${vehicles.length}`);
  });
});

describe("TF06 — Confirmar os 6 veículos do utilizador ID 4", () => {
  it("todos os 6 veículos devem aparecer na lista", async () => {
    assert.ok(tokenId4, "Token necessário");
    const r = await api("GET", "/api/vehicles", undefined, tokenId4);
    assert.equal(r.status, 200);
    const d = r.data as Record<string, unknown>;
    const vehicles = (d.vehicles as Record<string, unknown>[]) ?? [];

    const plates = vehicles.map((v) => v.plate as string);
    const expected = ["AA-00-AA", "BB-11-BB", "CC-22-CC", "AA-24-CA", "AZ-01-32", "BC-32-BB"];
    for (const plate of expected) {
      assert.ok(plates.includes(plate), `Matrícula ${plate} não encontrada na lista`);
    }
  });
});

describe("TF07 — GET BMW 320d, matrícula CC-22-CC, ID 14", () => {
  it("deve devolver os detalhes do veículo #14", async () => {
    assert.ok(tokenId4, "Token necessário");
    const r = await api("GET", "/api/vehicles/14", undefined, tokenId4);
    assert.equal(r.status, 200, `Esperado 200, obtido ${r.status}: ${JSON.stringify(r.data)}`);
    const d = r.data as Record<string, unknown>;
    const vehicle = (d.vehicle ?? d.data ?? d) as Record<string, unknown>;
    // Verificar campos relevantes
    const plate = vehicle.plate ?? (d as Record<string, unknown>).plate;
    const brand = vehicle.brand ?? (d as Record<string, unknown>).brand;
    assert.equal(plate, "CC-22-CC", `Matrícula esperada CC-22-CC, obtida ${plate}`);
    assert.equal(brand, "BMW", `Marca esperada BMW, obtida ${brand}`);
  });
});

describe("TF08 — Acesso a veículo de outro utilizador deve ser recusado", () => {
  it("deve devolver 403 ou 404 sem fuga de informação", async () => {
    assert.ok(tokenId4, "Token necessário");
    // Procurar um veículo que NÃO pertença ao utilizador ID 4
    // Os IDs 1,3,14,18,22,31 pertencem ao ID 4 — tentar com um ID que não existe para ID 4
    // Primeiro criar um veículo para outro utilizador
    const otherVehicle = await testPrisma.vehicle.create({
      data: {
        brand: "Toyota",
        model: "Yaris",
        plate: `TF-TEST-${Date.now()}`,
        userId: tokenOtherUser,
        updatedAt: new Date(),
      },
    });

    try {
      const r = await api("GET", `/api/vehicles/${otherVehicle.id}`, undefined, tokenId4);
      assert.ok(
        r.status === 403 || r.status === 404,
        `Esperado 403 ou 404, obtido ${r.status}. Resposta: ${JSON.stringify(r.data)}`,
      );
      // Não deve vazar dados do veículo
      const d = r.data as Record<string, unknown>;
      assert.equal(d.success, false);
    } finally {
      // Limpar
      await testPrisma.vehicle.delete({ where: { id: otherVehicle.id } }).catch(() => {});
    }
  });
});

describe("TF09 — Conta não verificada está bloqueada em rotas protegidas", () => {
  it("GET /api/vehicles deve devolver 403 para conta com emailVerified=false", async () => {
    // Fazer login com o utilizador não verificado (sem pinHash)
    // Injectamos token directamente via JWT sem passar pelo login (não tem emailVerified)
    // Em vez disso, geramos um token manualmente para o utilizador não verificado
    const { generateToken } = await import("../lib/jwt");
    const tokenUnverified = generateToken(tokenOtherUser);

    const r = await api("GET", "/api/vehicles", undefined, tokenUnverified);
    assert.equal(r.status, 403, `Esperado 403, obtido ${r.status}`);
    const d = r.data as Record<string, unknown>;
    assert.equal(d.code, "EMAIL_NOT_VERIFIED");
  });
});

describe("TF10 — Conta normal obrigada a completar verificação de email", () => {
  it("POST /api/auth/me está disponível mesmo sem emailVerified (rota de registo)", async () => {
    const { generateToken } = await import("../lib/jwt");
    const tokenUnverified = generateToken(tokenOtherUser);

    // /api/auth/me é rota de registo — deve ser acessível
    const r = await api("GET", "/api/auth/me", undefined, tokenUnverified);
    assert.ok(r.status === 200, `Esperado 200 em /api/auth/me, obtido ${r.status}`);
  });
});

describe("TF11 — Conta normal obrigada a definir PIN", () => {
  it("veículos bloqueados para utilizador sem pinHash mas com email verificado", async () => {
    // Criar utilizador com email verificado mas sem PIN
    const userNoPinId = (await testPrisma.user.create({
      data: {
        name: "Sem PIN",
        email: `nopin.${Date.now()}@sentrix-test.local`,
        passwordHash: await bcrypt.hash("NoPin@2026!", 10),
        emailVerified: true, // verificado mas sem PIN
        phone: "+351910000088",
        phoneEmergency: "+351910000080",
      },
    })).id;

    try {
      const { generateToken } = await import("../lib/jwt");
      const tokenNoPin = generateToken(userNoPinId);

      const r = await api("GET", "/api/vehicles", undefined, tokenNoPin);
      assert.equal(r.status, 403, `Esperado 403 (PIN_NOT_SET), obtido ${r.status}`);
      const d = r.data as Record<string, unknown>;
      assert.equal(d.code, "PIN_NOT_SET");
    } finally {
      await testPrisma.user.delete({ where: { id: userNoPinId } }).catch(() => {});
    }
  });
});

describe("TF12 — Bootstrap administrativo não pode ser acionado por utilizador comum", () => {
  it("script bootstrap não deve estar exposto por HTTP", async () => {
    // Verificar que não existe nenhum endpoint HTTP que permita bootstrap
    const attempts = [
      api("POST", "/api/auth/bootstrap", { userId: 4 }, tokenId4),
      api("POST", "/api/admin/bootstrap", { userId: 4 }, tokenId4),
      api("POST", "/api/auth/admin/activate", { userId: 4 }, tokenId4),
    ];
    const results = await Promise.all(attempts);
    // Fora de /api/admin a rota não existe (404). Dentro de /api/admin, a autenticação de administrador responde
    // primeiro (401) a quem não é administrador, de propósito: não revela que rotas existem. Em ambos os casos o
    // pedido é recusado; o que nunca pode acontecer é um 2xx.
    for (const r of results) {
      assert.ok(
        r.status === 404 || r.status === 401 || r.status === 403,
        `Um utilizador comum não pode chegar a um bootstrap. Status: ${r.status}`,
      );
    }
  });
});
