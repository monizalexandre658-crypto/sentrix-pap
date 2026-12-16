// V2: tentativas de PIN no Redis (reservas num ZSET), limites de autenticação no Redis e isolamento por ambiente.
// A API corre em sentrix_test (helpers.ts). Algumas verificações usam uma segunda instância num processo separado.
process.env.UNLOCK_RATE_LIMIT = "1000";
process.env.PIN_CHANGE_RATE_LIMIT = "1000";

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import {
  TEST_DB_URL,
  authHeader,
  cleanupTestUser,
  clearTestRedisKeys,
  createActiveTestUser,
  createTestVehicle,
  expiredSessionToken,
  httpRequest,
  startServer,
  stopServer,
  testPrisma,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { getRedis } from "../../src/lib/redis.js";
import { databaseNameFromUrl, redisNamespace, verifyRuntimeEnvironment } from "../../src/lib/redis-namespace.js";
import { PIN_MAX_ATTEMPTS, pinAttemptKey, reservePinAttempt } from "../../src/lib/pin-attempts.js";
import { PinService, PinCheckUnavailableError } from "../../src/services/pin.service.js";

const STAMP = Date.now().toString().slice(-7);
const PIN = "482910";
const WRONG = "135792";
const emails: string[] = [];
const userIds: number[] = [];
const children: ChildProcess[] = [];
let baseUrl = "";

async function newUser(tag: string) {
  const user = await createActiveTestUser(`${tag}${STAMP}`, PIN);
  emails.push(user.email);
  userIds.push(user.id);
  return user;
}

// Token de sessão real e expirado (V3): cada chamada cria uma sessão própria.
const expiredToken = (userId: number) => expiredSessionToken(userId);

type Outcome = "ok" | "wrong" | "locked" | "other";

async function unlock(userId: number, pin: string, url = baseUrl) {
  const res = await httpRequest({
    method: "POST",
    path: "/api/auth/unlock",
    headers: authHeader(await expiredToken(userId)),
    body: { pin },
    baseUrl: url,
  });
  const body = res.body as { token?: string; message?: string };
  const outcome: Outcome =
    res.status === 200 ? "ok"
      : body.message === "PIN incorrecto." ? "wrong"
        : body.message?.startsWith("Demasiadas tentativas") ? "locked"
          : "other";
  return { status: res.status, outcome, token: body.token };
}

const count = (outcomes: Outcome[], kind: Outcome) => outcomes.filter((outcome) => outcome === kind).length;
const reservations = (userId: number) => getRedis().zcard(pinAttemptKey(userId));

// Segunda instância da API, num processo próprio, com o mesmo Redis e a mesma base de testes.
async function spawnInstance(extraEnv: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", "tests/integration/support/app-instance.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("a segunda instância não arrancou em 30 s")), 30_000);
    let output = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/READY (http:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`a segunda instância terminou (código ${code})`));
    });
  });
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.kill();
    });
  return { url, stop };
}

// Conta as chamadas ao bcrypt.compare (e permite atrasá-las), para provar quando o PIN é ou não comparado.
// Com compareGate ativo, cada comparação fica presa até o teste a libertar: a ordem passa a ser
// controlada pelo teste, e não pela velocidade do computador.
const originalCompare = bcrypt.compare;
let compareCalls = 0;
let compareDelayMs = 0;
let compareGate = false;
const heldCompares: Array<{ pin: string; release: () => void }> = [];
(bcrypt as unknown as { compare: typeof bcrypt.compare }).compare = (async (data: string, hash: string) => {
  compareCalls += 1;
  if (compareGate) await new Promise<void>((release) => heldCompares.push({ pin: data, release }));
  if (compareDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, compareDelayMs));
  return originalCompare(data, hash);
}) as typeof bcrypt.compare;

function releaseHeld(pin?: string) {
  const index = pin === undefined ? 0 : heldCompares.findIndex((held) => held.pin === pin);
  assert.ok(index >= 0, "não há nenhuma comparação presa com esse PIN");
  heldCompares.splice(index, 1)[0].release();
}

// Espera por um estado (não por um tempo fixo).
async function waitFor(condition: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 1000; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`não foi atingido: ${what}`);
}

// Pedido de desbloqueio com um token já criado: assim todos os pedidos podem sair ao mesmo tempo.
function unlockWithToken(token: string, pin: string) {
  return httpRequest({ method: "POST", path: "/api/auth/unlock", headers: authHeader(token), body: { pin } }).then((res) => {
    const body = res.body as { message?: string };
    const outcome: Outcome =
      res.status === 200 ? "ok"
        : body.message === "PIN incorrecto." ? "wrong"
          : body.message?.startsWith("Demasiadas tentativas") ? "locked"
            : "other";
    return outcome;
  });
}

// Acompanha quantos pedidos já responderam.
function tracked(requests: Array<Promise<Outcome>>) {
  const done: Outcome[] = [];
  requests.forEach((request) => request.then((outcome) => done.push(outcome)));
  return done;
}

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  baseUrl = await startServer();
});

after(async () => {
  (bcrypt as unknown as { compare: typeof bcrypt.compare }).compare = originalCompare;
  for (const child of children) if (child.exitCode === null) child.kill();
  await clearTestRedisKeys().catch(() => {});
  await testPrisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
  for (const email of emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("limite de 5 verificações por utilizador", () => {
  test("5 erros: a 6.ª tentativa é recusada sem comparar o PIN, mesmo certo", async () => {
    const user = await newUser("ra1");
    for (let attempt = 0; attempt < 5; attempt++) assert.equal((await unlock(user.id, WRONG)).outcome, "wrong");

    const before = compareCalls;
    const sixth = await unlock(user.id, PIN);
    assert.equal(sixth.outcome, "locked");
    assert.equal(sixth.token, undefined);
    assert.equal(compareCalls, before, "o bcrypt não devia ter corrido");

    assert.equal(await reservations(user.id), 5);
    const ttl = await getRedis().pttl(pinAttemptKey(user.id));
    assert.ok(ttl > 0 && ttl <= 15 * 60 * 1000, `TTL inesperado: ${ttl}`);
  });

  test("PIN certo entre pedidos simultâneos: só liberta a sua reserva", async () => {
    const user = await newUser("ra2");
    const results = await Promise.all([
      unlock(user.id, WRONG), unlock(user.id, WRONG), unlock(user.id, PIN), unlock(user.id, WRONG), unlock(user.id, WRONG),
    ]);
    const outcomes = results.map((result) => result.outcome);
    assert.equal(count(outcomes, "ok"), 1, outcomes.join(","));
    assert.equal(count(outcomes, "wrong"), 4, outcomes.join(","));
    assert.equal(await reservations(user.id), 4, "os 4 erros continuam a contar");

    assert.equal((await unlock(user.id, WRONG)).outcome, "wrong");
    assert.equal((await unlock(user.id, PIN)).outcome, "locked");
  });

  test("10 pedidos errados simultâneos: exatamente 5 comparados, 5 recusados", async () => {
    const user = await newUser("ra3");
    const before = compareCalls;
    const outcomes = (await Promise.all(Array.from({ length: 10 }, () => unlock(user.id, WRONG)))).map((r) => r.outcome);
    assert.equal(count(outcomes, "wrong"), 5, outcomes.join(","));
    assert.equal(count(outcomes, "locked"), 5, outcomes.join(","));
    assert.equal(compareCalls - before, 5, "só 5 comparações de PIN");
    assert.equal(await reservations(user.id), 5);
  });

  // Regra aprovada (V2, solução C): nunca mais de 5 reservas ao mesmo tempo e nunca mais de 5 PINs errados
  // na janela. Um PIN certo liberta só a sua reserva, por isso não gasta tentativas.
  test("10 pedidos simultâneos com um PIN certo: nunca mais de 5 reservas nem mais de 5 PINs errados", async () => {
    const user = await newUser("ra4");
    const pins = Array.from({ length: 10 }, (_, index) => (index === 3 ? PIN : WRONG));
    const tokens = await Promise.all(pins.map(() => expiredToken(user.id)));
    let maxReservations = 0;
    const sample = async () => {
      const current = await reservations(user.id);
      maxReservations = Math.max(maxReservations, current);
      return current;
    };

    compareGate = true;
    try {
      const requests = pins.map((pin, index) => unlockWithToken(tokens[index], pin));
      const done = tracked(requests);
      // Cada pedido ou reservou (e está preso no bcrypt), ou já foi recusado.
      await waitFor(() => heldCompares.length + done.length === 10, "10 pedidos reservados ou recusados");
      assert.ok((await sample()) <= PIN_MAX_ATTEMPTS);
      assert.equal(await sample(), heldCompares.length, "uma reserva por comparação em curso");

      // Liberta as comparações uma a uma e confirma o limite depois de cada uma.
      while (heldCompares.length > 0) {
        const finished = done.length;
        releaseHeld();
        await waitFor(() => done.length === finished + 1, "o pedido libertado respondeu");
        assert.ok((await sample()) <= PIN_MAX_ATTEMPTS);
      }

      const outcomes = await Promise.all(requests);
      assert.equal(count(outcomes, "other"), 0, outcomes.join(","));
      assert.ok(maxReservations <= PIN_MAX_ATTEMPTS, `máximo de reservas: ${maxReservations}`);
      assert.ok(count(outcomes, "wrong") <= PIN_MAX_ATTEMPTS, outcomes.join(","));
      // Só os erros ficam a contar: o PIN certo (se chegou a ser comparado) libertou a sua reserva.
      assert.equal(await reservations(user.id), count(outcomes, "wrong"), outcomes.join(","));
    } finally {
      compareGate = false;
      while (heldCompares.length > 0) releaseHeld();
    }
  });

  test("5 PINs errados e 1 certo: permitido pela regra — o certo liberta só a sua vaga", async () => {
    const user = await newUser("ra4b");
    const pins = [WRONG, WRONG, PIN, WRONG, WRONG];
    const tokens = await Promise.all([...pins, WRONG, WRONG, WRONG].map(() => expiredToken(user.id)));
    const key = pinAttemptKey(user.id);

    compareGate = true;
    try {
      // 4 errados + 1 certo ocupam as 5 vagas.
      const first = pins.map((pin, index) => unlockWithToken(tokens[index], pin));
      await waitFor(() => heldCompares.length === 5, "5 comparações presas");
      const before = new Set(await getRedis().zrange(key, 0, -1));
      assert.equal(before.size, 5);

      // Com as vagas cheias, outro pedido é recusado sem comparar o PIN.
      assert.equal(await unlockWithToken(tokens[5], WRONG), "locked");
      assert.equal(heldCompares.length, 5);

      // O PIN certo termina: só a sua reserva sai, as outras 4 ficam.
      releaseHeld(PIN);
      assert.equal(await first[2], "ok");
      const after = await getRedis().zrange(key, 0, -1);
      assert.equal(after.length, 4);
      assert.ok(after.every((member) => before.has(member)), "as 4 reservas restantes são as anteriores");

      // A vaga livre é usada por um novo pedido; o seguinte volta a ser recusado.
      const late = unlockWithToken(tokens[6], WRONG);
      await waitFor(() => heldCompares.length === 5, "nova tentativa reservou a vaga livre");
      assert.equal(await reservations(user.id), 5);
      assert.equal(await unlockWithToken(tokens[7], WRONG), "locked");

      while (heldCompares.length > 0) releaseHeld();
      const outcomes = await Promise.all([first[0], first[1], first[3], first[4], late]);
      assert.deepEqual(outcomes, ["wrong", "wrong", "wrong", "wrong", "wrong"]);
      // 6 verificações (5 errados + 1 certo), mas nunca mais de 5 PINs errados nem mais de 5 reservas.
      assert.equal(await reservations(user.id), 5);
    } finally {
      compareGate = false;
      while (heldCompares.length > 0) releaseHeld();
    }
  });

  test("um PIN certo não apaga os erros anteriores", async () => {
    const user = await newUser("ra5");
    for (let attempt = 0; attempt < 3; attempt++) await unlock(user.id, WRONG);
    assert.equal((await unlock(user.id, PIN)).outcome, "ok");
    assert.equal((await unlock(user.id, WRONG)).outcome, "wrong");
    assert.equal((await unlock(user.id, WRONG)).outcome, "wrong");
    assert.equal((await unlock(user.id, PIN)).outcome, "locked");
  });

  test("verificação demorada: a vaga conta enquanto decorre", async () => {
    const user = await newUser("ra6");
    compareDelayMs = 800;
    try {
      const slow = Array.from({ length: 5 }, () => unlock(user.id, WRONG));
      await new Promise((resolve) => setTimeout(resolve, 200));
      const started = Date.now();
      const extra = await unlock(user.id, PIN);
      assert.equal(extra.outcome, "locked", "com 5 verificações em curso, a 6.ª é recusada");
      assert.ok(Date.now() - started < 700, "recusada sem esperar pelas verificações lentas");
      const outcomes = (await Promise.all(slow)).map((r) => r.outcome);
      assert.equal(count(outcomes, "wrong"), 5);
    } finally {
      compareDelayMs = 0;
    }
  });

  test("pedido interrompido: a reserva sem resposta conta até expirar", async () => {
    const user = await newUser("ra7");
    const orphan = await reservePinAttempt(user.id);
    assert.equal(orphan.allowed, true);
    for (let attempt = 0; attempt < 4; attempt++) assert.equal((await unlock(user.id, WRONG)).outcome, "wrong");
    assert.equal((await unlock(user.id, PIN)).outcome, "locked");
  });

  test("expiração da janela (encurtada só para o teste): as vagas voltam", async () => {
    const user = await newUser("ra8");
    process.env.PIN_ATTEMPT_WINDOW_MS = "1500";
    try {
      for (let attempt = 0; attempt < 5; attempt++) await unlock(user.id, WRONG);
      assert.equal((await unlock(user.id, PIN)).outcome, "locked");
      await new Promise((resolve) => setTimeout(resolve, 1700));
      assert.equal((await unlock(user.id, PIN)).outcome, "ok");
    } finally {
      delete process.env.PIN_ATTEMPT_WINDOW_MS;
    }
  });
});

describe("contador partilhado", () => {
  test("desbloqueio, alteração do PIN, imobilizador e fim de roubo usam o mesmo contador", async () => {
    const user = await newUser("rs1");
    const vehicle = await createTestVehicle(user.id, `rs1${STAMP}`);
    const token = generateToken(user.id);
    const post = (path: string, body: unknown) =>
      httpRequest({ method: "POST", path, headers: authHeader(token), body });

    assert.equal((await post("/api/auth/change-pin", { currentPin: WRONG, newPin: "731596" })).status, 403);
    assert.equal((await post("/api/auth/change-pin", { currentPin: WRONG, newPin: "731596" })).status, 403);
    assert.equal((await unlock(user.id, WRONG)).outcome, "wrong");
    assert.equal((await post(`/api/vehicles/${vehicle.id}/theft-declaration/clear`, { pin: WRONG })).status, 403);
    assert.equal((await post(`/api/vehicles/${vehicle.id}/immobilizer/lock`, { pin: WRONG })).status, 403);

    assert.equal((await unlock(user.id, PIN)).outcome, "locked");
    const change = await post("/api/auth/change-pin", { currentPin: PIN, newPin: "731596" });
    assert.equal(change.status, 403);
    assert.match((change.body as { message: string }).message, /Demasiadas tentativas/);

    await testPrisma.vehicle.delete({ where: { id: vehicle.id } });
  });
});

describe("várias instâncias e reinício", () => {
  test("duas instâncias (processos diferentes) partilham o limite de 5", async () => {
    const user = await newUser("ri1");
    const second = await spawnInstance();
    try {
      const outcomes = (
        await Promise.all(Array.from({ length: 10 }, (_, index) => unlock(user.id, WRONG, index % 2 ? second.url : baseUrl)))
      ).map((r) => r.outcome);
      assert.equal(count(outcomes, "wrong"), 5, outcomes.join(","));
      assert.equal(count(outcomes, "locked"), 5, outcomes.join(","));
    } finally {
      await second.stop();
    }
  });

  test("reinício do servidor durante o bloqueio: continua bloqueado", async () => {
    const user = await newUser("ri2");
    const first = await spawnInstance();
    for (let attempt = 0; attempt < 5; attempt++) assert.equal((await unlock(user.id, WRONG, first.url)).outcome, "wrong");
    await first.stop();

    const restarted = await spawnInstance();
    try {
      const result = await unlock(user.id, PIN, restarted.url);
      assert.equal(result.outcome, "locked");
      assert.equal(result.token, undefined);
    } finally {
      await restarted.stop();
    }
  });

  test("limites por IP partilhados entre instâncias (desbloqueio)", async () => {
    await clearTestRedisKeys();
    const second = await spawnInstance({ UNLOCK_RATE_LIMIT: "4" });
    process.env.UNLOCK_RATE_LIMIT = "4";
    try {
      const send = (url: string) =>
        httpRequest({ method: "POST", path: "/api/auth/unlock", headers: authHeader("x.y.z"), body: { pin: PIN }, baseUrl: url });
      const statuses = [
        (await send(baseUrl)).status, (await send(second.url)).status,
        (await send(baseUrl)).status, (await send(second.url)).status,
      ];
      assert.deepEqual(statuses, [401, 401, 401, 401]);
      assert.equal((await send(baseUrl)).status, 429);
      assert.equal((await send(second.url)).status, 429);
    } finally {
      process.env.UNLOCK_RATE_LIMIT = "1000";
      await second.stop();
      await clearTestRedisKeys();
    }
  });
});

describe("Redis indisponível: falha fechada", () => {
  test("sem Redis: 503, sem comparar o PIN e sem token; depois volta a funcionar", async () => {
    const user = await newUser("rf1");
    const token = generateToken(user.id);
    const expired = await expiredToken(user.id);
    const redis = getRedis();
    redis.disconnect();
    try {
      const before = compareCalls;
      await assert.rejects(new PinService().verifyPin(user.id, PIN), PinCheckUnavailableError);
      assert.equal(compareCalls, before, "o bcrypt não devia ter corrido");

      const unlockRes = await httpRequest({ method: "POST", path: "/api/auth/unlock", headers: authHeader(expired), body: { pin: PIN } });
      assert.equal(unlockRes.status, 503);
      assert.equal((unlockRes.body as { token?: string }).token, undefined);

      const changeRes = await httpRequest({ method: "POST", path: "/api/auth/change-pin", headers: authHeader(token), body: { currentPin: PIN, newPin: "731596" } });
      assert.equal(changeRes.status, 503);
      assert.equal(compareCalls, before, "nenhum PIN comparado durante a falha");
    } finally {
      await redis.connect();
    }
    assert.equal((await unlock(user.id, PIN)).outcome, "ok");
  });
});

describe("isolamento por ambiente", () => {
  test("prefixos: sentrix e sentrix_test diferentes; base desconhecida ou ausente é recusada", async () => {
    const url = new URL(TEST_DB_URL);
    url.pathname = "/sentrix";
    assert.equal(redisNamespace(url.toString()), "sentrix");
    assert.equal(redisNamespace(TEST_DB_URL), "sentrix_test");
    url.pathname = "/outra_base";
    assert.throws(() => redisNamespace(url.toString()), /lista autorizada/);
    assert.throws(() => databaseNameFromUrl(undefined), /DATABASE_URL/);
    await assert.rejects(verifyRuntimeEnvironment(async () => "sentrix", TEST_DB_URL), /base ligada/);
  });

  test("as chaves de teste ficam em sentrix_test:, nunca em sentrix:", async () => {
    const user = await newUser("rp1");
    await unlock(user.id, WRONG);
    assert.equal(pinAttemptKey(user.id), `sentrix_test:pin_fail:${user.id}`);
    assert.equal(await getRedis().exists(`sentrix_test:pin_fail:${user.id}`), 1);
    assert.equal(await getRedis().exists(`sentrix:pin_fail:${user.id}`), 0);
    const scanAll = async (pattern: string) => {
      const found: string[] = [];
      let cursor = "0";
      do {
        const [next, keys] = await getRedis().scan(cursor, "MATCH", pattern, "COUNT", 500);
        cursor = next;
        found.push(...keys);
      } while (cursor !== "0");
      return found;
    };
    assert.ok((await scanAll("sentrix_test:auth_unlock:*")).length >= 1, "o limite por IP do desbloqueio usa o prefixo de teste");
    assert.equal((await scanAll(`pin_fail:${user.id}`)).length, 0, "nenhuma chave de PIN sem prefixo de ambiente");
    assert.equal((await scanAll("auth_unlock:*")).length, 0, "nenhuma chave de limite sem prefixo de ambiente");
  });
});

describe("segurança da limpeza", () => {
  test("só apaga sentrix_test:auth_* e sentrix_test:pin_fail:*", async () => {
    const user = await newUser("rc1");
    await unlock(user.id, WRONG);
    const control = `sentrix_test:controlo:${STAMP}`;
    await getRedis().set(control, "1", "PX", 60_000); // expira sozinha; a limpeza não a pode apagar

    await clearTestRedisKeys();
    assert.equal(await getRedis().exists(pinAttemptKey(user.id)), 0, "a chave de PIN de teste foi apagada");
    assert.equal(await getRedis().exists(control), 1, "outras chaves de sentrix_test ficam");
  });

  test("recusa-se a correr fora de sentrix_test, antes de apagar qualquer chave", async () => {
    const user = await newUser("rc2");
    await unlock(user.id, WRONG);
    const original = process.env.DATABASE_URL;
    const url = new URL(TEST_DB_URL);
    url.pathname = "/sentrix";
    process.env.DATABASE_URL = url.toString();
    try {
      await assert.rejects(clearTestRedisKeys(), /ABORT/);
    } finally {
      process.env.DATABASE_URL = original;
    }
    assert.equal(await getRedis().exists(pinAttemptKey(user.id)), 1, "nada foi apagado");
  });

  test("nenhum ficheiro do backend executa FLUSHDB ou FLUSHALL", () => {
    // Procura chamadas ao método ou o comando como texto entre aspas, não a palavra solta em comentários.
    const forbidden = new RegExp("\\.flush" + "(db|all)\\s*\\(|[\"'`]flush" + "(db|all)[\"'`]", "i");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "generated") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|js|mjs)$/.test(name) && forbidden.test(readFileSync(path, "utf8"))) offenders.push(path);
      }
    };
    walk("src");
    walk("tests");
    assert.deepEqual(offenders, []);
  });
});
