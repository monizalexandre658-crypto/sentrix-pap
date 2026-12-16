// V3: sessões com prazo absoluto de 7 dias e uso único do token expirado no desbloqueio.
// A API corre em sentrix_test (helpers.ts). Algumas verificações usam uma segunda instância num processo separado.
process.env.UNLOCK_RATE_LIMIT = "1000";

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
  expiredSessionToken,
  httpRequest,
  reexpireToken,
  startServer,
  stopServer,
  testPrisma,
  writeTestSession,
} from "./helpers.js";
import { getRedis } from "../../src/lib/redis.js";
import { pinAttemptKey } from "../../src/lib/pin-attempts.js";
import { readTokenForUnlock } from "../../src/lib/jwt.js";
import {
  SESSION_CREATE_LUA,
  SESSION_MAX_MS,
  SESSION_ROTATE_LUA,
  SessionStoreUnavailableError,
  createSessionToken,
  peekSession,
  prepareUnlockToken,
  rotateSessionJti,
  sessionKey,
} from "../../src/lib/session-tokens.js";

const STAMP = Date.now().toString().slice(-7);
const PIN = "482910";
const WRONG = "135792";
const PASSWORD = `Sessao#Teste-${STAMP}`;
const emails: string[] = [];
const children: ChildProcess[] = [];
let baseUrl = "";

interface Claims { userId: number; sid: string; jti: string; authTime: number; iat: number; exp: number }
const claimsOf = (token: string) => jwt.decode(token) as Claims;
const sign = (claims: object) => jwt.sign(claims, process.env.JWT_SECRET!, { algorithm: "HS256" });
const secondsAgo = (s: number) => Math.floor(Date.now() / 1000) - s;
const expiredClaims = (c: Omit<Claims, "iat" | "exp">) => sign({ ...c, iat: secondsAgo(3700), exp: secondsAgo(60) });

async function newUser(tag: string) {
  const user = await createActiveTestUser(`${tag}${STAMP}`, PIN);
  emails.push(user.email);
  return user;
}

async function unlock(token: string, pin = PIN, url = baseUrl) {
  const res = await httpRequest({ method: "POST", path: "/api/auth/unlock", headers: authHeader(token), body: { pin }, baseUrl: url });
  const body = res.body as { token?: string; code?: string; message?: string };
  return { status: res.status, token: body.token, code: body.code, message: body.message };
}

const session = (sid: string) => getRedis().hgetall(sessionKey(sid));
const expireTime = (sid: string) => getRedis().call("PEXPIRETIME", sessionKey(sid)) as Promise<number>;

async function spawnInstance() {
  const child = spawn(process.execPath, ["--import", "tsx", "tests/integration/support/app-instance.ts"], {
    cwd: process.cwd(),
    env: { ...process.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("a segunda instância não arrancou em 30 s")), 30_000);
    let output = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/READY (http:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`a segunda instância terminou (código ${code})`)); });
  });
  const stop = () => new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill();
  });
  return { url, stop };
}

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  baseUrl = await startServer();
});

after(async () => {
  for (const child of children) if (child.exitCode === null) child.kill();
  await clearTestRedisKeys().catch(() => {});
  for (const email of emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("1. criação da sessão e campos do JWT", () => {
  test("login real: sessão no Redis, iat/exp explícitos e prazo exato de 7 dias", async () => {
    const user = await newUser("vs1");
    await testPrisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(PASSWORD, 4) } });

    const res = await httpRequest({ method: "POST", path: "/api/auth/login", body: { email: user.email, password: PASSWORD } });
    assert.equal(res.status, 200);
    const token = (res.body as { token: string }).token;
    const decoded = jwt.decode(token, { complete: true }) as { header: { alg: string }; payload: Claims };
    assert.equal(decoded.header.alg, "HS256");
    const c = decoded.payload;
    assert.deepEqual(Object.keys(c).sort(), ["authTime", "exp", "iat", "jti", "sid", "userId"]);
    assert.equal(c.userId, user.id);
    assert.equal(c.iat, Math.floor(c.authTime / 1000));
    assert.equal(c.exp - c.iat, 3600);

    const stored = await session(c.sid);
    assert.deepEqual(stored, { userId: String(user.id), authTime: String(c.authTime), currentJti: c.jti });
    assert.equal(await expireTime(c.sid), c.authTime + SESSION_MAX_MS);
    const ttl = await getRedis().pttl(sessionKey(c.sid));
    assert.ok(ttl <= SESSION_MAX_MS && ttl > SESSION_MAX_MS - 60_000, `PTTL inesperado: ${ttl}`);
  });
});

describe("2-3. prazo absoluto, sem renovação", () => {
  test("perto do fim: o token novo nunca passa de authTime + 7 dias", async () => {
    const user = await newUser("vs2");
    const sid = randomUUID();
    const jti = randomUUID();
    const authTime = Date.now() - SESSION_MAX_MS + 10 * 60_000; // faltam 10 minutos
    await writeTestSession({ sid, userId: user.id, authTime, currentJti: jti, expireAtMs: authTime + SESSION_MAX_MS });

    const result = await unlock(expiredClaims({ userId: user.id, sid, jti, authTime }));
    assert.equal(result.status, 200);
    const c = claimsOf(result.token!);
    assert.equal(c.exp, Math.floor((authTime + SESSION_MAX_MS) / 1000));
    assert.ok(c.exp * 1000 <= authTime + SESSION_MAX_MS);
    assert.equal(c.authTime, authTime);
  });

  test("nos últimos milissegundos: ou é recusado, ou o exp fica dentro do prazo", async () => {
    const user = await newUser("vs2b");
    const sid = randomUUID();
    const jti = randomUUID();
    const authTime = Date.now() - SESSION_MAX_MS + 400;
    await writeTestSession({ sid, userId: user.id, authTime, currentJti: jti, expireAtMs: authTime + SESSION_MAX_MS });
    const result = await unlock(expiredClaims({ userId: user.id, sid, jti, authTime }));
    if (result.status === 200) {
      assert.ok(claimsOf(result.token!).exp * 1000 <= authTime + SESSION_MAX_MS);
    } else {
      assert.equal(result.status, 401);
    }
  });

  test("sessão para além do prazo: recusada sem verificar o PIN", async () => {
    const user = await newUser("vs2c");
    const sid = randomUUID();
    const jti = randomUUID();
    const authTime = Date.now() - SESSION_MAX_MS - 1000;
    await writeTestSession({ sid, userId: user.id, authTime, currentJti: jti, expireAtMs: authTime + SESSION_MAX_MS });
    const result = await unlock(expiredClaims({ userId: user.id, sid, jti, authTime }));
    assert.equal(result.status, 401);
    assert.equal(result.token, undefined);
    assert.equal(await getRedis().zcard(pinAttemptKey(user.id)), 0, "nenhuma tentativa de PIN gasta");
  });

  test("desbloqueios sucessivos não renovam o prazo nem mudam a sessão", async () => {
    const user = await newUser("vs3");
    let token = await expiredSessionToken(user.id);
    const first = claimsOf(token);
    const deadline = await expireTime(first.sid);
    assert.equal(deadline, first.authTime + SESSION_MAX_MS);

    const jtis = new Set([first.jti]);
    let previousTtl = await getRedis().pttl(sessionKey(first.sid));
    for (let round = 0; round < 3; round++) {
      const result = await unlock(token);
      assert.equal(result.status, 200, `ronda ${round}`);
      const c = claimsOf(result.token!);
      assert.equal(c.sid, first.sid);
      assert.equal(c.authTime, first.authTime);
      assert.ok(!jtis.has(c.jti), "jti novo em cada desbloqueio");
      jtis.add(c.jti);
      assert.ok(c.exp * 1000 <= deadline);
      assert.equal(await expireTime(first.sid), deadline, "o prazo absoluto não muda");
      const ttl = await getRedis().pttl(sessionKey(first.sid));
      assert.ok(ttl <= previousTtl, "o TTL só diminui");
      previousTtl = ttl;
      assert.equal((await session(first.sid)).authTime, String(first.authTime));
      token = await reexpireToken(result.token!);
    }
  });
});

describe("4-8. uso único e identidade", () => {
  test("4. o token só serve uma vez; o anterior é recusado", async () => {
    const user = await newUser("vs4");
    const token = await expiredSessionToken(user.id);
    const first = await unlock(token);
    assert.equal(first.status, 200);
    assert.equal((await session(claimsOf(token).sid)).currentJti, claimsOf(first.token!).jti);

    const reuse = await unlock(token);
    assert.equal(reuse.status, 401);
    assert.equal(reuse.code, "UNLOCK_UNAVAILABLE");
    assert.equal(reuse.token, undefined);
  });

  test("5. PIN errado não consome o token", async () => {
    const user = await newUser("vs5");
    const token = await expiredSessionToken(user.id);
    const before = (await session(claimsOf(token).sid)).currentJti;
    assert.equal((await unlock(token, WRONG)).status, 400);
    assert.equal((await session(claimsOf(token).sid)).currentJti, before);
    assert.equal((await unlock(token, PIN)).status, 200);
  });

  test("6. token ainda válido é recusado no desbloqueio, e a sessão fica igual", async () => {
    const user = await newUser("vs6");
    const valid = await createSessionToken(user.id);
    const c = claimsOf(valid);
    const result = await unlock(valid);
    assert.equal(result.status, 401);
    assert.equal((await session(c.sid)).currentJti, c.jti);
    assert.throws(() => readTokenForUnlock(valid), /sessão/);
  });

  test("6b. token sem campos de sessão, ou assinado com outro algoritmo, é recusado", async () => {
    const user = await newUser("vs6b");
    const legacy = jwt.sign({ userId: user.id }, process.env.JWT_SECRET!, { expiresIn: -60 });
    assert.equal((await unlock(legacy)).status, 401);
    const c = claimsOf(await expiredSessionToken(user.id));
    const hs512 = jwt.sign({ ...c }, process.env.JWT_SECRET!, { algorithm: "HS512" });
    assert.equal((await unlock(hs512)).status, 401);
  });

  test("7. sessão inexistente ou apagada", async () => {
    const user = await newUser("vs7");
    const ghost = expiredClaims({ userId: user.id, sid: randomUUID(), jti: randomUUID(), authTime: Date.now() - 60_000 });
    assert.equal((await unlock(ghost)).status, 401);

    const token = await expiredSessionToken(user.id);
    await getRedis().unlink(sessionKey(claimsOf(token).sid));
    assert.equal((await unlock(token)).status, 401);
  });

  test("8. mesmo sid com outro userId: recusado sem verificar o PIN do outro utilizador", async () => {
    const owner = await newUser("vs8a");
    const other = await newUser("vs8b");
    const c = claimsOf(await expiredSessionToken(owner.id));
    const before = await session(c.sid);
    const forged = expiredClaims({ userId: other.id, sid: c.sid, jti: c.jti, authTime: c.authTime });
    assert.equal((await unlock(forged)).status, 401);
    assert.equal(await getRedis().zcard(pinAttemptKey(other.id)), 0);
    assert.deepEqual(await session(c.sid), before);
  });

  test("8b. mesmo sid com outro authTime: recusado", async () => {
    const user = await newUser("vs8c");
    const c = claimsOf(await expiredSessionToken(user.id));
    const forged = expiredClaims({ userId: user.id, sid: c.sid, jti: c.jti, authTime: c.authTime - 1000 });
    assert.equal((await unlock(forged)).status, 401);
    assert.equal((await session(c.sid)).currentJti, c.jti);
  });
});

describe("9. TTL e argumentos dos scripts", () => {
  async function manualSession(userId: number, expireAtMs: (deadline: number) => number | null) {
    const sid = randomUUID();
    const jti = randomUUID();
    const authTime = Date.now() - 60_000;
    const deadline = authTime + SESSION_MAX_MS;
    await writeTestSession({ sid, userId, authTime, currentJti: jti, expireAtMs: expireAtMs(deadline) });
    return { sid, jti, authTime, deadline };
  }

  test("sessão sem TTL: recusada, e a troca não escreve", async () => {
    const user = await newUser("vs9a");
    const s = await manualSession(user.id, () => null);
    assert.equal(await getRedis().pttl(sessionKey(s.sid)), -1);
    assert.equal((await unlock(expiredClaims({ userId: user.id, ...s }))).status, 401);

    const reply = await getRedis().eval(SESSION_ROTATE_LUA, 1, sessionKey(s.sid),
      String(user.id), String(s.authTime), s.jti, randomUUID(), String(SESSION_MAX_MS), String(s.deadline - 1000));
    assert.deepEqual(reply, ["TTL_INVALID"]);
    assert.equal((await session(s.sid)).currentJti, s.jti);
    await getRedis().unlink(sessionKey(s.sid));
  });

  test("TTL superior (ou diferente) do prazo absoluto: recusado", async () => {
    const user = await newUser("vs9b");
    const longer = await manualSession(user.id, (deadline) => deadline + 5000);
    assert.equal((await unlock(expiredClaims({ userId: user.id, ...longer }))).status, 401);
    const shorter = await manualSession(user.id, (deadline) => deadline - 5000);
    assert.equal((await unlock(expiredClaims({ userId: user.id, ...shorter }))).status, 401);
    assert.equal((await session(longer.sid)).currentJti, longer.jti);
  });

  test("argumentos inválidos: BAD_ARGS e nada é escrito", async () => {
    const redis = getRedis();
    const sid = randomUUID();
    const key = sessionKey(sid);
    assert.deepEqual(await redis.eval(SESSION_CREATE_LUA, 1, key, "abc", randomUUID(), String(SESSION_MAX_MS)), ["BAD_ARGS"]);
    assert.deepEqual(await redis.eval(SESSION_CREATE_LUA, 1, key, "5", "nao-uuid", String(SESSION_MAX_MS)), ["BAD_ARGS"]);
    assert.deepEqual(await redis.eval(SESSION_CREATE_LUA, 1, key, "5", randomUUID(), String(SESSION_MAX_MS + 1)), ["BAD_ARGS"]);
    assert.deepEqual(await redis.eval(SESSION_CREATE_LUA, 1, `session:${sid}`, "5", randomUUID(), String(SESSION_MAX_MS)), ["BAD_ARGS"]);
    assert.equal(await redis.exists(key), 0);

    const user = await newUser("vs9c");
    const c = claimsOf(await expiredSessionToken(user.id));
    const same = await redis.eval(SESSION_ROTATE_LUA, 1, sessionKey(c.sid),
      String(user.id), String(c.authTime), c.jti, c.jti, String(SESSION_MAX_MS), String(c.authTime + 1000));
    assert.deepEqual(same, ["BAD_ARGS"]);
    const badExp = await redis.eval(SESSION_ROTATE_LUA, 1, sessionKey(c.sid),
      String(user.id), String(c.authTime), c.jti, randomUUID(), String(SESSION_MAX_MS), "agora");
    assert.deepEqual(badExp, ["BAD_ARGS"]);
    const pastDeadline = await redis.eval(SESSION_ROTATE_LUA, 1, sessionKey(c.sid),
      String(user.id), String(c.authTime), c.jti, randomUUID(), String(SESSION_MAX_MS), String(c.authTime + SESSION_MAX_MS + 1));
    assert.deepEqual(pastDeadline, ["EXP_INVALID"]);
    assert.equal((await session(c.sid)).currentJti, c.jti, "nenhuma troca aconteceu");
  });
});

describe("10-12. concorrência e reinício", () => {
  test("10. dois desbloqueios simultâneos no mesmo processo: um 200 e um 401", async () => {
    const user = await newUser("vs10");
    const token = await expiredSessionToken(user.id);
    const results = await Promise.all([unlock(token), unlock(token)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  });

  test("11. dois processos backend com o mesmo token: um 200 e um 401", async () => {
    const user = await newUser("vs11");
    const second = await spawnInstance();
    try {
      for (let round = 0; round < 3; round++) {
        const token = await expiredSessionToken(user.id);
        const results = await Promise.all([unlock(token, PIN, baseUrl), unlock(token, PIN, second.url)]);
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 401], `ronda ${round}`);
      }
    } finally {
      await second.stop();
    }
  });

  test("12. reinício: o token antigo é recusado e o novo continua a funcionar", async () => {
    const user = await newUser("vs12");
    const token = await expiredSessionToken(user.id);
    const first = await spawnInstance();
    const result = await unlock(token, PIN, first.url);
    assert.equal(result.status, 200);
    await first.stop();

    const restarted = await spawnInstance();
    try {
      assert.equal((await unlock(token, PIN, restarted.url)).status, 401);
      const next = await unlock(await reexpireToken(result.token!), PIN, restarted.url);
      assert.equal(next.status, 200);
    } finally {
      await restarted.stop();
    }
  });
});

describe("13-14. falhas", () => {
  test("13. Redis indisponível: 503 sem token; a sessão fica igual", async () => {
    const user = await newUser("vs13");
    await testPrisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(PASSWORD, 4) } });
    const token = await expiredSessionToken(user.id);
    const c = claimsOf(token);
    const before = await session(c.sid);

    const redis = getRedis();
    redis.disconnect();
    try {
      const result = await unlock(token);
      assert.equal(result.status, 503);
      assert.equal(result.token, undefined);
      await assert.rejects(createSessionToken(user.id), SessionStoreUnavailableError);
      await assert.rejects(peekSession(readTokenForUnlock(token)), SessionStoreUnavailableError);
      const login = await httpRequest({ method: "POST", path: "/api/auth/login", body: { email: user.email, password: PASSWORD } });
      assert.equal(login.status, 503);
      assert.equal((login.body as { token?: string }).token, undefined);
    } finally {
      await redis.connect();
    }
    assert.deepEqual(await session(c.sid), before);
    assert.equal((await unlock(token)).status, 200);
  });

  test("14. troca feita mas resposta perdida: o token anterior já não serve", async () => {
    const user = await newUser("vs14");
    const token = await expiredSessionToken(user.id);
    const claims = readTokenForUnlock(token);
    const check = await peekSession(claims);
    assert.equal(check.ok, true);
    if (!check.ok) return;
    const prepared = prepareUnlockToken(claims, check)!;
    assert.equal(await rotateSessionJti(claims, prepared.jti, prepared.expMs), "OK");
    // O cliente nunca recebeu prepared.token; volta a tentar com o token antigo.
    assert.equal((await unlock(token)).status, 401);
  });
});

describe("15. isolamento e registos", () => {
  test("as sessões ficam em sentrix_test:session:, nunca sem prefixo nem em sentrix:", async () => {
    const user = await newUser("vs15");
    const c = claimsOf(await expiredSessionToken(user.id));
    assert.equal(sessionKey(c.sid), `sentrix_test:session:${c.sid}`);
    assert.equal(await getRedis().exists(`sentrix_test:session:${c.sid}`), 1);
    assert.equal(await getRedis().exists(`sentrix:session:${c.sid}`), 0);
    assert.equal(await getRedis().exists(`session:${c.sid}`), 0);

    const control = `sentrix_test:controlo:${STAMP}`;
    await getRedis().set(control, "1", "PX", 60_000);
    await clearTestRedisKeys();
    assert.equal(await getRedis().exists(`sentrix_test:session:${c.sid}`), 0, "a limpeza apaga as sessões de teste");
    assert.equal(await getRedis().exists(control), 1, "e só os padrões autorizados");
  });

  test("os registos do desbloqueio não contêm tokens nem PINs", async () => {
    const user = await newUser("vs15b");
    const token = await expiredSessionToken(user.id);
    const captured: string[] = [];
    const originals = { log: console.log, warn: console.warn, error: console.error };
    for (const level of ["log", "warn", "error"] as const) {
      console[level] = (...args: unknown[]) => { captured.push(args.map(String).join(" ")); };
    }
    let newToken = "";
    try {
      await unlock(token, WRONG);
      newToken = (await unlock(token)).token ?? "";
      await unlock(token);
    } finally {
      Object.assign(console, originals);
    }
    const text = captured.join("\n");
    assert.ok(captured.length > 0, "houve pelo menos um registo (recusa da reutilização)");
    for (const secret of [token, newToken, PIN, WRONG, process.env.JWT_SECRET!].filter(Boolean)) {
      assert.ok(!text.includes(secret), "um registo continha um valor sensível");
    }
  });

  test("nenhum código de produção emite JWT fora de src/lib", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (["generated", "__tests__", "lib"].includes(name)) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".ts") && !/^(test-|__test)/.test(name)) {
          const code = readFileSync(path, "utf8");
          if (/\bgenerateToken\s*\(|\bjwt\.sign\s*\(/.test(code)) offenders.push(path);
        }
      }
    };
    walk("src");
    assert.deepEqual(offenders, []);
  });
});
