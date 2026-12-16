// Fase 1 (V1): o primeiro PIN só se configura uma vez, e alterá-lo exige o PIN atual.
// A API corre em sentrix_test (helpers.ts).
process.env.UNLOCK_RATE_LIMIT = "1000";
process.env.PIN_CHANGE_RATE_LIMIT = "1000";

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import {
  TEST_DB_URL,
  authHeader,
  cleanupTestUser,
  createActiveTestUser,
  createTestUser,
  expiredSessionToken,
  httpRequest,
  startServer,
  stopServer,
  testPrisma,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";

const STAMP = Date.now().toString().slice(-7);
const PIN = "482910";
const NEW_PIN = "731596";
const WRONG = "135792";
const emails: string[] = [];
const userIds: number[] = [];

async function activeUser(tag: string) {
  const user = await createActiveTestUser(`${tag}${STAMP}`, PIN);
  emails.push(user.email);
  userIds.push(user.id);
  return { user, token: generateToken(user.id) };
}

// Utilizador com email verificado mas ainda sem PIN, como depois do registo.
async function userWithoutPin(tag: string) {
  const user = await createTestUser(`${tag}${STAMP}`);
  await testPrisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
  emails.push(user.email);
  userIds.push(user.id);
  return { user, token: generateToken(user.id) };
}

function changePin(token: string | null, body: unknown) {
  return httpRequest({ method: "POST", path: "/api/auth/change-pin", headers: token ? authHeader(token) : {}, body });
}

function setPin(token: string, pin: string) {
  return httpRequest({ method: "POST", path: "/api/auth/set-pin", headers: authHeader(token), body: { pin } });
}

// Verifica um PIN pelo desbloqueio de sessão, que usa a mesma verificação do backend.
async function unlockWith(userId: number, pin: string) {
  const expired = await expiredSessionToken(userId);
  return httpRequest({ method: "POST", path: "/api/auth/unlock", headers: authHeader(expired), body: { pin } });
}

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  await startServer();
});

after(async () => {
  await testPrisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
  for (const email of emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("alterar o PIN (change-pin)", () => {
  test("1. PIN atual certo: alteração feita; o antigo deixa de funcionar e o novo passa a funcionar", async () => {
    const { user, token } = await activeUser("pc1");
    const res = await changePin(token, { currentPin: PIN, newPin: NEW_PIN });
    assert.equal(res.status, 200);

    assert.equal((await unlockWith(user.id, PIN)).status, 400, "o PIN antigo devia ser recusado");
    assert.equal((await unlockWith(user.id, NEW_PIN)).status, 200, "o PIN novo devia ser aceite");
  });

  test("2. PIN atual errado: recusado (403) e o PIN mantém-se", async () => {
    const { user, token } = await activeUser("pc2");
    const before = await testPrisma.user.findUnique({ where: { id: user.id }, select: { pinHash: true } });

    const res = await changePin(token, { currentPin: WRONG, newPin: NEW_PIN });
    assert.equal(res.status, 403);
    assert.equal((res.body as { code: string }).code, "PIN_REJECTED");

    const afterChange = await testPrisma.user.findUnique({ where: { id: user.id }, select: { pinHash: true } });
    assert.equal(afterChange?.pinHash, before?.pinHash);
  });

  test("3. PIN atual em falta: 400", async () => {
    const { token } = await activeUser("pc3");
    assert.equal((await changePin(token, { newPin: NEW_PIN })).status, 400);
  });

  test("4. Sem autenticação ou com token expirado: 401", async () => {
    const { user } = await activeUser("pc4");
    assert.equal((await changePin(null, { currentPin: PIN, newPin: NEW_PIN })).status, 401);

    const exp = Math.floor(Date.now() / 1000) - 60;
    const expired = jwt.sign({ userId: user.id, iat: exp - 3600, exp }, process.env.JWT_SECRET!);
    assert.equal((await changePin(expired, { currentPin: PIN, newPin: NEW_PIN })).status, 401);
  });

  test("5. Limite por utilizador: depois de 5 erros, nem o PIN certo serve — também no desbloqueio", async () => {
    const { user, token } = await activeUser("pc5");
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal((await changePin(token, { currentPin: WRONG, newPin: NEW_PIN })).status, 403);
    }
    const blocked = await changePin(token, { currentPin: PIN, newPin: NEW_PIN });
    assert.equal(blocked.status, 403);
    assert.match((blocked.body as { message: string }).message, /Demasiadas tentativas/);

    // O contador é partilhado: mudar de rota não dá tentativas novas.
    const unlock = await unlockWith(user.id, PIN);
    assert.equal(unlock.status, 400);
    assert.match((unlock.body as { message: string }).message, /Demasiadas tentativas/);
  });

  test("7. Novo PIN inválido (formato, dígitos iguais, igual ao atual): 400", async () => {
    const { token } = await activeUser("pc7");
    assert.equal((await changePin(token, { currentPin: PIN, newPin: "12" })).status, 400);
    assert.equal((await changePin(token, { currentPin: PIN, newPin: "777777" })).status, 400);
    assert.equal((await changePin(token, { currentPin: PIN, newPin: PIN })).status, 400);
  });

  test("10. Conta sem email verificado, ou ainda sem PIN: 403", async () => {
    const unverified = await createActiveTestUser(`pc10u${STAMP}`, PIN);
    await testPrisma.user.update({ where: { id: unverified.id }, data: { emailVerified: false } });
    emails.push(unverified.email);
    userIds.push(unverified.id);
    const res = await changePin(generateToken(unverified.id), { currentPin: PIN, newPin: NEW_PIN });
    assert.equal(res.status, 403);
    assert.equal((res.body as { code: string }).code, "EMAIL_NOT_VERIFIED");

    const { token } = await userWithoutPin("pc10p");
    const noPin = await changePin(token, { currentPin: PIN, newPin: NEW_PIN });
    assert.equal(noPin.status, 403);
    assert.equal((noPin.body as { code: string }).code, "PIN_NOT_SET");
  });

  test("11. Auditoria PIN_CHANGED de sucesso e de recusa, sem PINs nem hashes", async () => {
    const { user, token } = await activeUser("pc11");
    await changePin(token, { currentPin: WRONG, newPin: NEW_PIN });
    await changePin(token, { currentPin: PIN, newPin: NEW_PIN });
    await setPin(token, "246813");

    const logs = await testPrisma.auditLog.findMany({
      where: { userId: user.id, action: "PIN_CHANGED" },
      orderBy: { id: "asc" },
    });
    assert.deepEqual(logs.map((log) => log.outcome), ["REJECTED", "OK", "REJECTED"]);

    const stored = await testPrisma.user.findUnique({ where: { id: user.id }, select: { pinHash: true } });
    const serialized = JSON.stringify(logs);
    for (const secret of [PIN, NEW_PIN, WRONG, "246813", stored!.pinHash!, "$2b$"]) {
      assert.ok(!serialized.includes(secret), "a auditoria não pode conter PINs nem hashes");
    }
  });

  test("Alterações simultâneas com o PIN certo: só uma é gravada", async () => {
    const { user, token } = await activeUser("pcsim");
    const [a, b] = await Promise.all([
      changePin(token, { currentPin: PIN, newPin: "314159" }),
      changePin(token, { currentPin: PIN, newPin: "271828" }),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.equal(statuses.filter((status) => status === 200).length, 1, `respostas: ${statuses.join(", ")}`);
    assert.ok(statuses.every((status) => [200, 403, 409].includes(status)), `respostas: ${statuses.join(", ")}`);

    const winner = a.status === 200 ? "314159" : "271828";
    assert.equal((await unlockWith(user.id, winner)).status, 200);
  });
});

describe("configurar o primeiro PIN (set-pin)", () => {
  test("8. PIN já configurado: 409 PIN_ALREADY_SET e o hash não muda", async () => {
    const { user, token } = await activeUser("pc8");
    const before = await testPrisma.user.findUnique({ where: { id: user.id }, select: { pinHash: true } });

    const res = await setPin(token, NEW_PIN);
    assert.equal(res.status, 409);
    assert.equal((res.body as { code: string }).code, "PIN_ALREADY_SET");

    const afterSet = await testPrisma.user.findUnique({ where: { id: user.id }, select: { pinHash: true } });
    assert.equal(afterSet?.pinHash, before?.pinHash);
    assert.equal((await unlockWith(user.id, PIN)).status, 200, "o PIN original continua a funcionar");
  });

  test("9. Primeiro PIN: 200, como no registo", async () => {
    const { user, token } = await userWithoutPin("pc9");
    assert.equal((await setPin(token, PIN)).status, 200);
    assert.equal((await unlockWith(user.id, PIN)).status, 200);
  });

  test("10b. Primeiro PIN com email por verificar: 403", async () => {
    const user = await createTestUser(`pc10b${STAMP}`);
    emails.push(user.email);
    userIds.push(user.id);
    assert.equal((await setPin(generateToken(user.id), PIN)).status, 403);
  });

  test("12. Dois pedidos simultâneos de configuração inicial: um 200 e um 409", async () => {
    const { user, token } = await userWithoutPin("pc12");
    const [a, b] = await Promise.all([setPin(token, "314159"), setPin(token, "271828")]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);

    const winner = a.status === 200 ? "314159" : "271828";
    const loser = a.status === 200 ? "271828" : "314159";
    assert.equal((await unlockWith(user.id, winner)).status, 200);
    assert.equal((await unlockWith(user.id, loser)).status, 400);
  });
});

describe("limite por IP (fica no fim: esgota o limite deste processo)", () => {
  test("6. Limite por IP no change-pin: 429, independente do utilizador", async () => {
    const { token } = await activeUser("pc6");
    process.env.PIN_CHANGE_RATE_LIMIT = "2";
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      statuses.push((await changePin(token, { currentPin: WRONG, newPin: NEW_PIN })).status);
    }
    assert.equal(statuses[statuses.length - 1], 429, `respostas: ${statuses.join(", ")}`);

    // Sem token também conta: o limite está antes da autenticação.
    assert.equal((await changePin(null, { currentPin: PIN, newPin: NEW_PIN })).status, 429);
    process.env.PIN_CHANGE_RATE_LIMIT = "1000";
  });
});
