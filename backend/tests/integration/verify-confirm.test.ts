// Confirmação automática da conta: botão do email (#confirmar=<conta>.<código>) e ecrã de espera.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, stopServer, testPrisma, httpRequest } from "./helpers.js";
import { EmailService } from "../../src/services/email.service.js";
import { EmailVerificationService } from "../../src/services/email-verification.service.js";
import { createVerifyWaitToken, readVerifyWaitToken } from "../../src/lib/verify-wait.js";

const SUFFIX = "vc-" + Date.now();
let userId = 0;
let waitToken = "";

before(async () => { await startServer(); });
after(async () => {
  for (const u of await testPrisma.user.findMany({ where: { email: { contains: SUFFIX } } })) {
    await testPrisma.emailVerification.deleteMany({ where: { userId: u.id } });
    await testPrisma.user.delete({ where: { id: u.id } });
  }
  await stopServer();
});

const status = (body: unknown) => httpRequest({ method: "POST", path: "/api/auth/verification-status", body });

describe("Confirmação automática da conta", () => {
  test("o registo devolve a senha de espera, sem o código", async () => {
    const res = await httpRequest({
      method: "POST", path: "/api/auth/register",
      body: {
        name: `Teste ${SUFFIX}`, email: `test-${SUFFIX}@sentrix-test.local`, password: "TestPass123!",
        phone: "+351910000001", phoneEmergency: "+351910000002", emergencyEmail: `contacto-${SUFFIX}@sentrix-test.local`,
      },
    });
    assert.equal(res.status, 201);
    const body = res.body as Record<string, unknown>;
    userId = body.userId as number;
    waitToken = body.waitToken as string;
    assert.equal(readVerifyWaitToken(waitToken), userId);
    assert.equal("code" in body, false);
  });

  test("antes de confirmar: verified=false", async () => {
    const res = await status({ waitToken });
    assert.equal(res.status, 200);
    assert.equal((res.body as Record<string, unknown>).verified, false);
  });

  test("senha adulterada, de outra conta, expirada ou em falta: 400", async () => {
    const other = waitToken.replace(/^\d+/, String(userId + 1));
    const expired = createVerifyWaitToken(userId, Date.now() - 2 * 60 * 60 * 1000);
    for (const bad of [other, expired, waitToken.slice(0, -2) + "AA", "", undefined, { a: 1 }, userId]) {
      assert.equal((await status({ waitToken: bad })).status, 400, String(bad));
    }
  });

  test("a senha de espera não serve de sessão", async () => {
    const res = await httpRequest({ method: "GET", path: "/api/auth/me", headers: { Authorization: `Bearer ${waitToken}` } });
    assert.equal(res.status, 401);
  });

  test("o código do link confirma a conta e o ecrã de espera percebe", async () => {
    const { code } = await new EmailVerificationService().createCode(userId);
    const ok = await httpRequest({ method: "POST", path: "/api/auth/verify-email", body: { userId, code } });
    assert.equal(ok.status, 200);
    assert.equal(((await status({ waitToken })).body as Record<string, unknown>).verified, true);
    const again = await httpRequest({ method: "POST", path: "/api/auth/verify-email", body: { userId, code } });
    assert.equal(again.status, 400, "o link só serve uma vez");
  });

  test("o email leva o botão com o link e o código", async () => {
    const sent: Record<string, string>[] = [];
    const email = new EmailService().useTransport({ sendMail: async (o: object) => { sent.push(o as Record<string, string>); return { messageId: "<m@t>" }; } });
    await email.sendVerificationCode("a@sentrix-test.local", "Ana", "123456", "https://app.sentrixguard.pt/#confirmar=7.123456");
    assert.match(sent[0]!.html!, /href="https:\/\/app\.sentrixguard\.pt\/#confirmar=7\.123456"/);
    assert.match(sent[0]!.html!, />123456</);
  });
});
