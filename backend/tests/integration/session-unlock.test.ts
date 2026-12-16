// A API corre em sentrix_test (helpers.ts).
process.env.UNLOCK_RATE_LIMIT = "100";

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import {
  TEST_DB_URL,
  authHeader,
  cleanupTestUser,
  createActiveTestUser,
  expiredSessionToken,
  httpRequest,
  startServer,
  stopServer,
  writeTestSession,
} from "./helpers.js";
import { SESSION_MAX_MS } from "../../src/lib/session-tokens.js";

const STAMP = Date.now().toString().slice(-7);
const PIN = "482910";
const emails: string[] = [];
let userId = 0;
let lockedUserId = 0;

// Token de sessão real, já expirado. Com outro segredo, a assinatura deixa de ser válida.
async function expiredToken(id: number, secret?: string) {
  const token = await expiredSessionToken(id);
  if (!secret) return token;
  const claims = jwt.decode(token) as Record<string, unknown>;
  return jwt.sign(claims, secret);
}

function unlock(token: string | null, pin: unknown) {
  return httpRequest({
    method: "POST",
    path: "/api/auth/unlock",
    headers: token ? authHeader(token) : {},
    body: { pin },
  });
}

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  await startServer();
  const user = await createActiveTestUser(`unl${STAMP}`, PIN);
  const locked = await createActiveTestUser(`unlk${STAMP}`, PIN);
  emails.push(user.email, locked.email);
  userId = user.id;
  lockedUserId = locked.id;
});

after(async () => {
  for (const email of emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("continuar a sessão com o PIN", () => {
  test("PIN certo numa sessão expirada há pouco: devolve um token novo que funciona", async () => {
    const { status, body } = await unlock(await expiredToken(userId), PIN);
    assert.equal(status, 200);
    const token = (body as { token: string }).token;
    assert.ok(token);

    const me = await httpRequest({ method: "GET", path: "/api/auth/me", headers: authHeader(token) });
    assert.equal(me.status, 200);
  });

  test("PIN errado: recusa, sem token", async () => {
    const { status, body } = await unlock(await expiredToken(userId), "135792");
    assert.equal(status, 400);
    assert.equal((body as { token?: string }).token, undefined);
  });

  test("PIN com formato inválido ou em falta", async () => {
    assert.equal((await unlock(await expiredToken(userId), "12")).status, 400);
    assert.equal((await unlock(await expiredToken(userId), undefined)).status, 400);
  });
});

describe("quando é preciso entrar com email e palavra-passe", () => {
  test("sessão para além dos 7 dias desde o login", async () => {
    // Sessão escrita como se o login tivesse sido há 7 dias e 1 minuto (o Redis já a teria apagado).
    const sid = randomUUID();
    const jti = randomUUID();
    const authTime = Date.now() - SESSION_MAX_MS - 60_000;
    await writeTestSession({ sid, userId, authTime, currentJti: jti, expireAtMs: authTime + SESSION_MAX_MS });
    const now = Math.floor(Date.now() / 1000);
    const old = jwt.sign({ userId, sid, jti, authTime, iat: now - 3700, exp: now - 60 }, process.env.JWT_SECRET!);
    const { status, body } = await unlock(old, PIN);
    assert.equal(status, 401);
    assert.equal((body as { code: string }).code, "UNLOCK_UNAVAILABLE");
  });

  test("sem token, ou com um token assinado por outra chave", async () => {
    assert.equal((await unlock(null, PIN)).status, 401);
    assert.equal((await unlock(await expiredToken(userId, "outra-chave-qualquer"), PIN)).status, 401);
    assert.equal((await unlock("nao.e.um.token", PIN)).status, 401);
  });

  test("utilizador que já não existe", async () => {
    assert.equal((await unlock(await expiredToken(999_999_999), PIN)).status, 401);
  });

  test("depois de 5 PIN errados fica bloqueado, mesmo com o PIN certo", async () => {
    const token = await expiredToken(lockedUserId);
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await unlock(token, "135792")).status, 400);
    }
    const { status, body } = await unlock(token, PIN);
    assert.equal(status, 400);
    assert.match((body as { message: string }).message, /Demasiadas tentativas/);
  });
});
