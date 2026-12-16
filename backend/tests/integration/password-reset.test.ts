// Recuperação de conta (palavra-passe esquecida), de ponta a ponta pelo HTTP, na sentrix_test.
// O envio de email é substituído (nenhum email real sai); o Redis e a base de dados são os reais de teste.
import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcrypt";
import { startServer, stopServer, testPrisma, httpRequest } from "./helpers.js";
import { EmailService } from "../../src/services/email.service.js";
import { SmtpDeliveryError } from "../../src/errors/smtp-delivery-error.js";
import { getRedis } from "../../src/lib/redis.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { RESET_MAX_SENDS_PER_HOUR } from "../../src/services/password-reset.service.js";

const SUFFIX = "pwr-" + Date.now();
const OLD_PASSWORD = "Antiga-Pass-123";
const NEW_PASSWORD = "Nova-Pass-456";
const emails = {
  main: `main-${SUFFIX}@sentrix-test.local`,
  google: `google-${SUFFIX}@sentrix-test.local`,
  attempts: `attempts-${SUFFIX}@sentrix-test.local`,
  limit: `limit-${SUFFIX}@sentrix-test.local`,
  smtp: `smtp-${SUFFIX}@sentrix-test.local`,
  race: `race-${SUFFIX}@sentrix-test.local`,
};
const userIds: Record<string, number> = {};
// Emails "enviados": destinatário → últimos códigos
const sent: { to: string; code: string }[] = [];
let smtpMode: "ok" | "definitive" | "uncertain" = "ok";
const prevLimits = { req: process.env.PWRESET_REQUEST_RATE_LIMIT, conf: process.env.PWRESET_CONFIRM_RATE_LIMIT };

const lastCode = (to: string) => [...sent].reverse().find((s) => s.to === to)?.code;
const codeKey = (userId: number) => `${redisNamespace()}:auth_pwreset:code:${userId}`;
const reqReset = (email: unknown) => httpRequest({ method: "POST", path: "/api/auth/password-reset/request", body: { email } });
const confirm = (email: string, code: string, newPassword: string) =>
  httpRequest({ method: "POST", path: "/api/auth/password-reset/confirm", body: { email, code, newPassword } });
const login = (email: string, password: string) => httpRequest({ method: "POST", path: "/api/auth/login", body: { email, password } });

before(async () => {
  // Todos os pedidos saem do mesmo IP: os limites por IP são alargados aqui (há um teste próprio para o 429).
  process.env.PWRESET_REQUEST_RATE_LIMIT = "1000";
  process.env.PWRESET_CONFIRM_RATE_LIMIT = "1000";
  mock.method(EmailService.prototype, "hasTransportOverride", () => true);
  mock.method(EmailService.prototype, "sendPasswordResetCode", async (to: string, _name: string, code: string) => {
    if (smtpMode === "definitive") throw new SmtpDeliveryError("rejeitado", false, "EENVELOPE");
    if (smtpMode === "uncertain") throw new SmtpDeliveryError("incerto", true, "ETIMEDOUT");
    sent.push({ to, code });
  });
  await startServer();
  const hash = await bcrypt.hash(OLD_PASSWORD, 4);
  for (const [k, email] of Object.entries(emails)) {
    const u = await testPrisma.user.create({
      data: k === "google"
        ? { name: `Google ${k}`, email, googleId: `g-${SUFFIX}`, authProvider: "google", emailVerified: true }
        : { name: `Teste ${k}`, email, passwordHash: hash, emailVerified: k !== "main" },
    });
    userIds[k] = u.id;
  }
});

after(async () => {
  mock.restoreAll();
  process.env.PWRESET_REQUEST_RATE_LIMIT = prevLimits.req;
  process.env.PWRESET_CONFIRM_RATE_LIMIT = prevLimits.conf;
  if (prevLimits.req === undefined) delete process.env.PWRESET_REQUEST_RATE_LIMIT;
  if (prevLimits.conf === undefined) delete process.env.PWRESET_CONFIRM_RATE_LIMIT;
  const ids = Object.values(userIds);
  await testPrisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await testPrisma.user.deleteMany({ where: { id: { in: ids } } });
  await stopServer();
});

describe("Recuperação de conta", () => {
  test("PR1: email sem conta, conta só Google e conta real recebem exatamente a mesma resposta", async () => {
    const none = await reqReset(`ninguem-${SUFFIX}@sentrix-test.local`);
    const google = await reqReset(emails.google);
    const real = await reqReset(emails.main);
    assert.equal(none.status, 200);
    assert.deepEqual(google, { ...google, status: 200 });
    assert.deepEqual(none.body, real.body, "a resposta não pode revelar se a conta existe");
    assert.deepEqual(google.body, real.body);
    assert.equal(sent.filter((s) => s.to === emails.google).length, 0, "conta só Google: nenhum código");
    assert.match(lastCode(emails.main) ?? "", /^\d{6}$/);
    assert.equal(await testPrisma.auditLog.count({ where: { userId: userIds.main, action: "PASSWORD_RESET_REQUESTED" } }), 1);
  });

  test("PR2: formato de email inválido → 400", async () => {
    assert.equal((await reqReset("isto-nao-e-email")).status, 400);
    assert.equal((await reqReset(undefined)).status, 400);
  });

  test("PR3: o código é guardado só como hash, com expiração de 15 minutos", async () => {
    const redis = getRedis();
    const h = await redis.hgetall(codeKey(userIds.main));
    const ttl = await redis.ttl(codeKey(userIds.main));
    assert.ok(h.hash && h.hash.length === 64 && h.hash !== lastCode(emails.main));
    assert.equal(h.attempts, "0");
    assert.ok(ttl > 840 && ttl <= 900, `ttl=${ttl}`);
  });

  test("PR4: palavra-passe fraca é recusada sem gastar o código", async () => {
    const r = await confirm(emails.main, lastCode(emails.main)!, "curta");
    assert.equal(r.status, 400);
    assert.equal((await getRedis().hget(codeKey(userIds.main), "attempts")), "0");
  });

  test("PR4b: palavra-passe óbvia ou com o próprio email é recusada sem gastar o código", async () => {
    for (const weak of ["Password123", "12345678", "aaaaaaaaaa", `${emails.main.split("@")[0]}!2026`]) {
      const r = await confirm(emails.main, lastCode(emails.main)!, weak);
      assert.equal(r.status, 400, weak);
      assert.match((r.body as { message: string }).message, /fácil de adivinhar/);
    }
    assert.equal((await getRedis().hget(codeKey(userIds.main), "attempts")), "0");
  });

  test("PR5: código errado → 400 com tentativas restantes; a palavra-passe não muda", async () => {
    const wrong = lastCode(emails.main) === "000000" ? "111111" : "000000";
    const r = await confirm(emails.main, wrong, NEW_PASSWORD);
    assert.equal(r.status, 400);
    assert.match((r.body as { message: string }).message, /4 tentativa/);
    assert.equal((await login(emails.main, OLD_PASSWORD)).status, 200);
  });

  test("PR6: código certo → palavra-passe nova, email verificado, sessões revogadas, código consumido", async () => {
    const before = await login(emails.main, OLD_PASSWORD);
    assert.equal(before.status, 200);
    const redis = getRedis();
    const sessionsOf = async () => {
      let cursor = "0", n = 0;
      do {
        const [next, keys] = await redis.scan(cursor, "MATCH", `${redisNamespace()}:session:*`, "COUNT", 500);
        cursor = next;
        for (const k of keys) if ((await redis.hget(k, "userId")) === String(userIds.main)) n++;
      } while (cursor !== "0");
      return n;
    };
    assert.ok((await sessionsOf()) >= 1, "há sessões antes da recuperação");
    const code = lastCode(emails.main)!;
    const r = await confirm(emails.main, code, NEW_PASSWORD);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await sessionsOf(), 0, "todas as sessões da conta foram apagadas");
    assert.equal((await login(emails.main, OLD_PASSWORD)).status, 401);
    assert.equal((await login(emails.main, NEW_PASSWORD)).status, 200);
    const u = await testPrisma.user.findUnique({ where: { id: userIds.main } });
    assert.equal(u?.emailVerified, true);
    assert.equal(await redis.exists(codeKey(userIds.main)), 0);
    assert.equal((await confirm(emails.main, code, "Outra-Pass-789")).status, 400, "o mesmo código não serve duas vezes");
    assert.equal(await testPrisma.auditLog.count({ where: { userId: userIds.main, action: "PASSWORD_RESET", outcome: "SUCCESS" } }), 1);
    // O token da sessão anterior deixa de servir, mesmo antes de expirar; o novo serve.
    const me = (token: string) => httpRequest({ method: "GET", path: "/api/auth/me", headers: { Authorization: `Bearer ${token}` } });
    const old = await me((before.body as { token: string }).token);
    assert.equal(old.status, 401);
    assert.equal((old.body as { code: string }).code, "SESSION_REVOKED");
    assert.equal((await me(((await login(emails.main, NEW_PASSWORD)).body as { token: string }).token)).status, 200);
    // O dono da conta é sempre avisado por email.
    const mail = await testPrisma.outboxEmail.findFirst({ where: { userId: userIds.main, subject: { contains: "palavra-passe" } }, orderBy: { id: "desc" } });
    assert.ok(mail, "aviso de alteração na fila de email");
    assert.match(mail!.htmlBody, /Não foi você/);
  });

  test("PR7: 5 tentativas erradas invalidam o código (o certo deixa de servir)", async () => {
    await reqReset(emails.attempts);
    const code = lastCode(emails.attempts)!;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) assert.equal((await confirm(emails.attempts, wrong, NEW_PASSWORD)).status, 400);
    const r = await confirm(emails.attempts, code, NEW_PASSWORD);
    assert.equal(r.status, 400);
    assert.equal((await login(emails.attempts, OLD_PASSWORD)).status, 200, "palavra-passe antiga mantém-se");
  });

  test(`PR8: no máximo ${RESET_MAX_SENDS_PER_HOUR} códigos por conta e por hora; depois a resposta é igual mas nada é enviado`, async () => {
    for (let i = 0; i < RESET_MAX_SENDS_PER_HOUR; i++) assert.equal((await reqReset(emails.limit)).status, 200);
    const count = sent.filter((s) => s.to === emails.limit).length;
    const extra = await reqReset(emails.limit);
    assert.equal(extra.status, 200);
    assert.equal(sent.filter((s) => s.to === emails.limit).length, count, "nenhum envio acima do limite");
    assert.equal(count, RESET_MAX_SENDS_PER_HOUR);
  });

  test("PR9: um código novo substitui o anterior", async () => {
    await reqReset(emails.race);
    const first = lastCode(emails.race)!;
    await reqReset(emails.race);
    const second = lastCode(emails.race)!;
    if (first !== second) assert.equal((await confirm(emails.race, first, NEW_PASSWORD)).status, 400);
  });

  test("PR10: dois pedidos simultâneos com o código certo → só um altera a palavra-passe", async () => {
    await reqReset(emails.race);
    const code = lastCode(emails.race)!;
    const [a, b] = await Promise.all([confirm(emails.race, code, "Paralela-A-111"), confirm(emails.race, code, "Paralela-B-222")]);
    assert.deepEqual([a.status, b.status].sort(), [200, 400]);
    const winner = a.status === 200 ? "Paralela-A-111" : "Paralela-B-222";
    assert.equal((await login(emails.race, winner)).status, 200);
  });

  test("PR11: falha definitiva do email → 503 e o código não fica válido; falha incerta mantém o código", async () => {
    smtpMode = "definitive";
    const r = await reqReset(emails.smtp);
    assert.equal(r.status, 503);
    assert.equal(await getRedis().exists(codeKey(userIds.smtp)), 0);
    smtpMode = "uncertain";
    assert.equal((await reqReset(emails.smtp)).status, 503);
    assert.equal(await getRedis().exists(codeKey(userIds.smtp)), 1, "pode ter chegado: o código continua válido até expirar");
    smtpMode = "ok";
  });

  test("PR12: conta inexistente ou só Google no confirm → mesma mensagem que um código expirado", async () => {
    const a = await confirm(`ninguem-${SUFFIX}@sentrix-test.local`, "123456", NEW_PASSWORD);
    const b = await confirm(emails.google, "123456", NEW_PASSWORD);
    const c = await confirm(emails.attempts, "123456", NEW_PASSWORD);
    assert.equal(a.status, 400);
    assert.deepEqual(a.body, b.body);
    assert.deepEqual(a.body, c.body);
  });

  test("PR13: limite por IP nos pedidos de código → 429", async () => {
    process.env.PWRESET_REQUEST_RATE_LIMIT = "1";
    const r = await reqReset(`ninguem2-${SUFFIX}@sentrix-test.local`);
    process.env.PWRESET_REQUEST_RATE_LIMIT = "1000";
    assert.equal(r.status, 429);
  });
});
