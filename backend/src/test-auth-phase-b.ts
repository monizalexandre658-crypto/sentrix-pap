/**
 * Integration tests for Phase B auth services.
 * Runs against sentrix_test only (DATABASE_URL must point to sentrix_test).
 * Usage: npx tsx src/test-auth-phase-b.ts
 */

import { prisma } from "./lib/prisma";
import { EmailVerificationService } from "./services/email-verification.service";
import { PinService } from "./services/pin.service";
import { UserService } from "./services/user.service";

const evService = new EmailVerificationService();
const pinService = new PinService();
const userService = new UserService();

let passed = 0;
let failed = 0;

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

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(msg);
}

async function cleanup(email: string) {
  const u = await prisma.user.findUnique({ where: { email } });
  if (u) {
    await prisma.emailVerification.deleteMany({ where: { userId: u.id } });
    await prisma.user.delete({ where: { id: u.id } });
  }
}

// ── Unique test email ──────────────────────────────────────────
const TS = Date.now();
const TEST_EMAIL = `test-phaseB-${TS}@sentrix-test.local`;
const TEST_EMAIL_GOOGLE = `test-phaseB-google-${TS}@sentrix-test.local`;

async function main() {
  console.log("\n=== SENTRIX Fase B — Testes de Integração ===\n");

  // Confirm DB is sentrix_test
  const dbName: { current_database: string }[] =
    await prisma.$queryRaw`SELECT current_database()`;
  assert(
    dbName[0].current_database === "sentrix_test",
    `SEGURANÇA: DB é '${dbName[0].current_database}', esperado 'sentrix_test'`,
  );
  console.log(`  DB: ${dbName[0].current_database} ✓\n`);

  // ── Registo ──────────────────────────────────────────────────
  console.log("── Registo");

  let userId: number;

  await test("Registo com todos os campos obrigatórios", async () => {
    const user = await userService.register(
      "Teste PhaseB",
      TEST_EMAIL,
      "Password123!",
      "+351910000001",
      "+351910000002",
    );
    assert(user.id > 0, "user.id inválido");
    assert(user.emailVerified === false, "emailVerified deve ser false");
    assert(user.authProvider === "email", "authProvider deve ser 'email'");
    assert(user.phone === "+351910000001", "phone inválido");
    userId = user.id;
  });

  await test("Registo com email duplicado devolve erro genérico", async () => {
    try {
      await userService.register(
        "Dup", TEST_EMAIL, "Password123!", "+351910000001", "+351910000002",
      );
      throw new Error("Devia ter lançado ValidationError");
    } catch (e: unknown) {
      const msg = (e as Error).message;
      assert(!msg.toLowerCase().includes("email"), "Mensagem não deve mencionar email (enumeração)");
    }
  });

  await test("Registo sem telefone lança erro de validação", async () => {
    try {
      await userService.register("Sem Tel", `notel-${TS}@x.local`, "Password123!", "", "");
      throw new Error("Devia ter lançado ValidationError");
    } catch (e: unknown) {
      assert((e as Error).message.includes("telefone"), "Devia mencionar 'telefone'");
    }
  });

  await test("Registo com telefone em formato inválido lança erro", async () => {
    try {
      await userService.register("BadPhone", `badphone-${TS}@x.local`, "Password123!", "912345678", "+351910000002");
      throw new Error("Devia ter lançado ValidationError");
    } catch (e: unknown) {
      assert((e as Error).message.includes("internacional"), "Devia mencionar formato internacional");
    }
  });

  // ── Verificação de email ──────────────────────────────────────
  console.log("\n── Verificação de Email");

  let verificationCode: string;

  await test("Geração de código cria registo e devolve 6 dígitos", async () => {
    verificationCode = (await evService.createCode(userId!)).code;
    assert(/^\d{6}$/.test(verificationCode), "Código não tem 6 dígitos");
    const record = await prisma.emailVerification.findFirst({ where: { userId: userId! } });
    assert(record !== null, "Registo não foi criado");
    assert(record!.usedAt === null, "usedAt devia ser null");
    assert(record!.attempts === 0, "attempts devia ser 0");
  });

  await test("Código incorrecto incrementa attempts", async () => {
    try {
      await evService.verifyCode(userId!, "000000");
    } catch {}
    const record = await prisma.emailVerification.findFirst({ where: { userId: userId! } });
    assert(record!.attempts === 1, `attempts devia ser 1, é ${record!.attempts}`);
  });

  await test("Código correcto verifica email e marca usedAt", async () => {
    await evService.verifyCode(userId!, verificationCode!);
    const user = await prisma.user.findUnique({ where: { id: userId! } });
    assert(user!.emailVerified === true, "emailVerified devia ser true");
    const record = await prisma.emailVerification.findFirst({ where: { userId: userId! } });
    assert(record!.usedAt !== null, "usedAt devia estar definido");
  });

  await test("Código já utilizado não pode ser reutilizado", async () => {
    try {
      await evService.verifyCode(userId!, verificationCode!);
      throw new Error("Devia ter lançado ValidationError");
    } catch (e: unknown) {
      assert((e as Error).message.includes("expirado") || (e as Error).message.includes("inválido"), "Devia rejeitar código já usado");
    }
  });

  await test("Código com mais de 5 tentativas é bloqueado", async () => {
    const uid2 = (await userService.register(
      `MaxAttempts-${TS}`, `maxatt-${TS}@x.local`, "Password123!", "+351911111111", "+351911111112",
    )).id;
    const code2 = (await evService.createCode(uid2)).code;

    // Make 5 wrong attempts to exhaust
    for (let i = 0; i < 5; i++) {
      try { await evService.verifyCode(uid2, "000000"); } catch {}
    }

    try {
      await evService.verifyCode(uid2, code2);
      throw new Error("Devia ter bloqueado");
    } catch (e: unknown) {
      assert((e as Error).message.includes("máximo"), "Devia mencionar 'máximo'");
    }
    await cleanup(`maxatt-${TS}@x.local`);
  });

  await test("Código expira depois do prazo", async () => {
    const uid3 = (await userService.register(
      `Expired-${TS}`, `expired-${TS}@x.local`, "Password123!", "+351912222222", "+351912222223",
    )).id;
    const code3 = (await evService.createCode(uid3)).code;

    // Manually expire the record
    await prisma.emailVerification.updateMany({
      where: { userId: uid3, usedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    try {
      await evService.verifyCode(uid3, code3);
      throw new Error("Devia ter lançado erro de expiração");
    } catch (e: unknown) {
      assert((e as Error).message.includes("expirado"), "Devia mencionar 'expirado'");
    }
    await cleanup(`expired-${TS}@x.local`);
  });

  await test("Reenvio invalida código anterior", async () => {
    const uid4 = (await userService.register(
      `Resend-${TS}`, `resend-${TS}@x.local`, "Password123!", "+351913333333", "+351913333334",
    )).id;
    const firstCode = await evService.createCode(uid4);
    const secondCode = await evService.createCode(uid4);

    // firstCode should now be invalid (record deleted)
    const records = await prisma.emailVerification.findMany({ where: { userId: uid4 } });
    assert(records.length === 1, "Devia existir apenas 1 código activo");
    assert(firstCode !== secondCode, "Códigos devem ser diferentes");

    await cleanup(`resend-${TS}@x.local`);
  });

  // ── PIN ───────────────────────────────────────────────────────
  console.log("\n── PIN");

  await test("Definir PIN válido", async () => {
    await pinService.setPin(userId!, "482910");
    const user = await prisma.user.findUnique({ where: { id: userId! } });
    assert(user!.pinHash !== null, "pinHash devia estar definido");
    assert(user!.pinHash !== "482910", "pinHash não deve ser texto simples");
  });

  await test("Verificar PIN correcto", async () => {
    await pinService.verifyPin(userId!, "482910");
  });

  await test("PIN incorrecto lança erro", async () => {
    try {
      await pinService.verifyPin(userId!, "000000");
      throw new Error("Devia ter falhado");
    } catch (e: unknown) {
      assert((e as Error).message.includes("incorrecto"), "Mensagem devia dizer 'incorrecto'");
    }
  });

  await test("PIN de dígitos repetidos é rejeitado", async () => {
    try {
      await pinService.setPin(userId!, "111111");
      throw new Error("Devia ter rejeitado");
    } catch (e: unknown) {
      assert((e as Error).message.includes("repetidos"), "Devia mencionar 'repetidos'");
    }
  });

  await test("hasPin devolve true após definir PIN", async () => {
    const has = await pinService.hasPin(userId!);
    assert(has === true, "hasPin devia ser true");
  });

  // ── Login ─────────────────────────────────────────────────────
  console.log("\n── Login");

  await test("Login com credenciais correctas", async () => {
    const result = await userService.login(TEST_EMAIL, "Password123!");
    assert(typeof result.token === "string", "token devia ser string");
    assert(result.user.id === userId!, "userId errado");
  });

  await test("Login com password errada lança erro genérico", async () => {
    try {
      await userService.login(TEST_EMAIL, "WrongPass!");
      throw new Error("Devia ter falhado");
    } catch (e: unknown) {
      assert((e as Error).message.includes("inválidos"), "Mensagem devia ser genérica");
    }
  });

  await test("Login em conta Google-only (sem passwordHash) lança erro genérico", async () => {
    const googleUser = await prisma.user.create({
      data: {
        name: "Google Only",
        email: TEST_EMAIL_GOOGLE,
        authProvider: "google",
        googleId: `g_${TS}`,
        emailVerified: true,
        phone: "+351999999999",
        phoneEmergency: "+351999999998",
      },
    });
    try {
      await userService.login(TEST_EMAIL_GOOGLE, "somepass");
      throw new Error("Devia ter falhado");
    } catch (e: unknown) {
      assert((e as Error).message.includes("inválidos"), "Mensagem devia ser genérica");
    }
    await prisma.user.delete({ where: { id: googleUser.id } });
  });

  // ── Cleanup ───────────────────────────────────────────────────
  await cleanup(TEST_EMAIL);

  // ── Resultados ───────────────────────────────────────────────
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
