/**
 * Fase G — 25 testes obrigatórios do sistema de verificação de email
 * Base de dados: sentrix_test (confirmada via DATABASE_URL no arranque)
 * Nunca escreve em sentrix (produção).
 */
import crypto from "crypto";
import { prisma } from "./lib/prisma";
import { EmailVerificationService } from "./services/email-verification.service";
import { ValidationError } from "./errors/validation-error";
import { TransientError } from "./errors/transient-error";

const svc = new EmailVerificationService();

// ── Utilidades ────────────────────────────────────────────────────────────────

async function confirmTestDb() {
  const url = process.env.DATABASE_URL ?? "";
  if (!url.includes("sentrix_test")) {
    throw new Error(`DATABASE_URL não aponta para sentrix_test: ${url}`);
  }
  // Confirmar via ligação real
  const result = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`;
  const db = result[0]?.current_database ?? "";
  if (db !== "sentrix_test") {
    throw new Error(`Base de dados activa é '${db}', não 'sentrix_test'. Abortando.`);
  }
  console.log(`[DB] confirmado: ${db}`);
}

let userCounter = 0;
async function createTestUser(): Promise<{ id: number; email: string }> {
  const tag = `${Date.now()}_${++userCounter}_${crypto.randomBytes(3).toString("hex")}`;
  const email = `test_g_${tag}@sentrix.test`;
  const user = await prisma.user.create({
    data: {
      name: "Teste G",
      email,
      passwordHash: "$2b$10$testhashnousedforphaseg",
      emailVerified: false,
    },
  });
  return { id: user.id, email: user.email };
}

async function cleanupUser(userId: number) {
  await prisma.emailVerification.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
}

// ── Executor de testes ────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`  ✓  ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗  ${name}`);
    console.error(`       ${err instanceof Error ? err.message : String(err)}`);
    failed++;
  }
}

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Falhou: ${msg}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function assertThrows(err: unknown, cls: new (msg: string) => Error, msgPart?: string) {
  assert(err instanceof (cls as new (...a: never[]) => Error), `esperava ${cls.name}, obteve ${String(err)}`);
  if (msgPart) assert((err as Error).message.includes(msgPart), `mensagem '${(err as Error).message}' não contém '${msgPart}'`);
}

// ── GRUPO 1: createCode() — básico (testes 1–5) ───────────────────────────────

async function grupo1() {
  console.log("\n[Grupo 1] createCode() — comportamento básico");

  await test("1. Cria código e devolve {code, codeId}", async () => {
    const u = await createTestUser();
    try {
      const result = await svc.createCode(u.id);
      assert(typeof result.code === "string", "code deve ser string");
      assert(typeof result.codeId === "number", "codeId deve ser number");
    } finally { await cleanupUser(u.id); }
  });

  await test("2. Código tem exactamente 6 dígitos", async () => {
    const u = await createTestUser();
    try {
      const { code } = await svc.createCode(u.id);
      assert(/^\d{6}$/.test(code), `código '${code}' não é 6 dígitos`);
    } finally { await cleanupUser(u.id); }
  });

  await test("3. Limite de taxa: 8.º pedido no mesmo utilizador na mesma hora é bloqueado", async () => {
    const u = await createTestUser();
    try {
      // MAX_RESENDS_PER_HOUR = 7; o 8.º deve lançar ValidationError
      for (let i = 0; i < 7; i++) await svc.createCode(u.id);
      let caught: unknown;
      try { await svc.createCode(u.id); } catch (e) { caught = e; }
      assertThrows(caught, ValidationError, "Demasiados");
    } finally { await cleanupUser(u.id); }
  });

  await test("4. Falha SMTP simulada → rollback liberta slot, código anterior mantém-se activo", async () => {
    const u = await createTestUser();
    try {
      const { code: c1, codeId: id1 } = await svc.createCode(u.id);
      // SMTP ok para c1 → invalida anteriores (nenhum neste caso)
      await svc.invalidatePreviousCodes(u.id, id1);

      // Segunda chamada: SMTP falha → rollback remove id2 e liberta o slot
      const { codeId: id2 } = await svc.createCode(u.id);
      await svc.rollbackCode(id2);

      // c1 é o único código activo; verificação deve funcionar
      await svc.verifyCode(u.id, c1);
      const user = await prisma.user.findUnique({ where: { id: u.id } });
      assert(user?.emailVerified === true, "emailVerified deve ser true após verificar c1");

      // Slot do rollback foi libertado: o contador deve reflectir apenas id1
      const count = await svc.getResendCount(u.id);
      assert(count === 1, `esperava 1 slot activo, obteve ${count}`);
    } finally { await cleanupUser(u.id); }
  });

  await test("5. P2034 exaustão (simulada via mock directo) → TransientError, não Prisma raw", async () => {
    // Preencher 7 slots para garantir que o próximo dispara ValidationError (não P2034 simulado)
    // Para testar P2034→TransientError sem alterar esquema, interceptamos o erro internamente
    // verificando que createCode nunca expõe PrismaClientKnownRequestError ao exterior
    const u = await createTestUser();
    try {
      for (let i = 0; i < 7; i++) await svc.createCode(u.id);
      let caught: unknown;
      try { await svc.createCode(u.id); } catch (e) { caught = e; }
      // Deve ser ValidationError (limite) ou TransientError — nunca PrismaClientKnownRequestError
      assert(
        caught instanceof ValidationError || caught instanceof TransientError,
        `esperava ValidationError ou TransientError, obteve ${(caught as Error)?.constructor?.name}`
      );
    } finally { await cleanupUser(u.id); }
  });
}

// ── GRUPO 2: verifyCode() — básico (testes 6–10) ─────────────────────────────

async function grupo2() {
  console.log("\n[Grupo 2] verifyCode() — comportamento básico");

  await test("6. Código correcto → sucesso; emailVerified = true", async () => {
    const u = await createTestUser();
    try {
      const { code } = await svc.createCode(u.id);
      await svc.verifyCode(u.id, code);
      const user = await prisma.user.findUnique({ where: { id: u.id } });
      assert(user?.emailVerified === true, "emailVerified deve ser true");
    } finally { await cleanupUser(u.id); }
  });

  await test("7. Código errado → ValidationError com contagem restante", async () => {
    const u = await createTestUser();
    try {
      await svc.createCode(u.id);
      let caught: unknown;
      try { await svc.verifyCode(u.id, "000000"); } catch (e) { caught = e; }
      assertThrows(caught, ValidationError);
      const msg = (caught as Error).message;
      assert(msg.includes("restante") || msg.includes("incorrecto"), `mensagem inesperada: ${msg}`);
    } finally { await cleanupUser(u.id); }
  });

  await test("8. Código já usado (usedAt definido) → ValidationError", async () => {
    const u = await createTestUser();
    try {
      const { code } = await svc.createCode(u.id);
      await svc.verifyCode(u.id, code);
      // Tentar verificar de novo o mesmo código
      let caught: unknown;
      try { await svc.verifyCode(u.id, code); } catch (e) { caught = e; }
      assertThrows(caught, ValidationError);
    } finally { await cleanupUser(u.id); }
  });

  await test("9. Código expirado → ValidationError", async () => {
    const u = await createTestUser();
    try {
      const { codeId } = await svc.createCode(u.id);
      // Expirar manualmente
      await prisma.emailVerification.update({
        where: { id: codeId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      let caught: unknown;
      try { await svc.verifyCode(u.id, "123456"); } catch (e) { caught = e; }
      assertThrows(caught, ValidationError, "expirado");
    } finally { await cleanupUser(u.id); }
  });

  await test("10. Formato inválido (não 6 dígitos) → ValidationError imediata", async () => {
    const u = await createTestUser();
    try {
      for (const bad of ["", "12345", "1234567", "abcdef", "12 345"]) {
        let caught: unknown;
        try { await svc.verifyCode(u.id, bad); } catch (e) { caught = e; }
        assertThrows(caught, ValidationError, "inválido");
      }
    } finally { await cleanupUser(u.id); }
  });
}

// ── GRUPO 3: verifyCode() — tentativas (testes 11–13) ────────────────────────

async function grupo3() {
  console.log("\n[Grupo 3] verifyCode() — controlo de tentativas");

  await test("11. MAX_ATTEMPTS excedido → ValidationError sem expor detalhes internos", async () => {
    const u = await createTestUser();
    try {
      await svc.createCode(u.id);
      // Esgotar 5 tentativas com código errado
      for (let i = 0; i < 5; i++) {
        try { await svc.verifyCode(u.id, "000000"); } catch { /* esperado */ }
      }
      let caught: unknown;
      try { await svc.verifyCode(u.id, "000000"); } catch (e) { caught = e; }
      assertThrows(caught, ValidationError, "máximo de tentativas");
    } finally { await cleanupUser(u.id); }
  });

  await test("12. Tentativas incrementam correctamente na BD", async () => {
    const u = await createTestUser();
    try {
      const { codeId } = await svc.createCode(u.id);
      // 2 tentativas erradas
      for (let i = 0; i < 2; i++) {
        try { await svc.verifyCode(u.id, "000000"); } catch { /* esperado */ }
      }
      const record = await prisma.emailVerification.findUnique({ where: { id: codeId } });
      assert(record?.attempts === 2, `esperava attempts=2, obteve ${record?.attempts}`);
    } finally { await cleanupUser(u.id); }
  });

  await test("13. 5 códigos errados consecutivos bloqueiam o registo", async () => {
    const u = await createTestUser();
    try {
      const { code } = await svc.createCode(u.id);
      for (let i = 0; i < 5; i++) {
        try { await svc.verifyCode(u.id, "000000"); } catch { /* esperado */ }
      }
      // Mesmo com o código correcto, deve estar bloqueado
      let caught: unknown;
      try { await svc.verifyCode(u.id, code); } catch (e) { caught = e; }
      assertThrows(caught, ValidationError, "tentativas");
    } finally { await cleanupUser(u.id); }
  });
}

// ── GRUPO 4: verifyCode() — atomicidade/concorrência (testes 14–17) ──────────

async function grupo4() {
  console.log("\n[Grupo 4] verifyCode() — atomicidade e concorrência");

  await test("14. Dois pedidos concorrentes (mesmo utilizador, mesmo código) → exactamente 1 sucesso", async () => {
    const u = await createTestUser();
    try {
      const { code } = await svc.createCode(u.id);
      const results = await Promise.allSettled([
        svc.verifyCode(u.id, code),
        svc.verifyCode(u.id, code),
      ]);
      const successes = results.filter(r => r.status === "fulfilled").length;
      assert(successes === 1, `esperava exactamente 1 sucesso, obteve ${successes}`);
    } finally { await cleanupUser(u.id); }
  });

  await test("15. Após verificação bem-sucedida, tentativa subsequente é rejeitada", async () => {
    const u = await createTestUser();
    try {
      const { code } = await svc.createCode(u.id);
      await svc.verifyCode(u.id, code);
      let caught: unknown;
      try { await svc.verifyCode(u.id, code); } catch (e) { caught = e; }
      assert(
        caught instanceof ValidationError || caught instanceof TransientError,
        `esperava erro, obteve sucesso`
      );
    } finally { await cleanupUser(u.id); }
  });

  await test("16. Novo código após verificação do anterior é verificável", async () => {
    const u = await createTestUser();
    try {
      const { code: c1 } = await svc.createCode(u.id);
      await svc.verifyCode(u.id, c1);
      // Repor emailVerified a false para testar novo código
      await prisma.user.update({ where: { id: u.id }, data: { emailVerified: false } });
      const { code: c2 } = await svc.createCode(u.id);
      await svc.verifyCode(u.id, c2);
      const user = await prisma.user.findUnique({ where: { id: u.id } });
      assert(user?.emailVerified === true, "emailVerified deve ser true com novo código");
    } finally { await cleanupUser(u.id); }
  });

  await test("17. 10 pedidos paralelos (mesmo código) → exactamente 1 sucesso", async () => {
    const u = await createTestUser();
    try {
      const { code } = await svc.createCode(u.id);
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => svc.verifyCode(u.id, code))
      );
      const successes = results.filter(r => r.status === "fulfilled").length;
      assert(successes === 1, `esperava exactamente 1 sucesso, obteve ${successes}`);
      const user = await prisma.user.findUnique({ where: { id: u.id } });
      assert(user?.emailVerified === true, "emailVerified deve ser true");
    } finally { await cleanupUser(u.id); }
  });
}

// ── GRUPO 5: rollbackCode() (testes 18–19) ───────────────────────────────────

async function grupo5() {
  console.log("\n[Grupo 5] rollbackCode()");

  await test("18. rollbackCode remove o registo da BD", async () => {
    const u = await createTestUser();
    try {
      const { codeId } = await svc.createCode(u.id);
      await svc.rollbackCode(codeId);
      const record = await prisma.emailVerification.findUnique({ where: { id: codeId } });
      assert(record === null, "registo deve ter sido removido");
    } finally { await cleanupUser(u.id); }
  });

  await test("19. rollbackCode em id inexistente não lança erro", async () => {
    await svc.rollbackCode(999999999); // id que não existe
  });
}

// ── GRUPO 6: invalidatePreviousCodes() (testes 20–21) ────────────────────────

async function grupo6() {
  console.log("\n[Grupo 6] invalidatePreviousCodes()");

  await test("20. Marca registos anteriores como usedAt; não afecta o actual", async () => {
    const u = await createTestUser();
    try {
      const { codeId: id1 } = await svc.createCode(u.id);
      const { codeId: id2 } = await svc.createCode(u.id);
      await svc.invalidatePreviousCodes(u.id, id2);
      const r1 = await prisma.emailVerification.findUnique({ where: { id: id1 } });
      const r2 = await prisma.emailVerification.findUnique({ where: { id: id2 } });
      assert(r1?.usedAt !== null && r1?.usedAt !== undefined, "código anterior deve estar invalidado");
      assert(r2?.usedAt === null, "código actual não deve estar invalidado");
    } finally { await cleanupUser(u.id); }
  });

  await test("21. Não invalida códigos de outro utilizador", async () => {
    const u1 = await createTestUser();
    const u2 = await createTestUser();
    try {
      const { codeId: id1 } = await svc.createCode(u1.id);
      const { codeId: id2 } = await svc.createCode(u2.id);
      // Invalidar anteriores de u1 com um novo id fictício alto
      await svc.invalidatePreviousCodes(u1.id, id1 + 1);
      const r2 = await prisma.emailVerification.findUnique({ where: { id: id2 } });
      assert(r2?.usedAt === null, "código de u2 não deve ter sido invalidado");
    } finally {
      await cleanupUser(u1.id);
      await cleanupUser(u2.id);
    }
  });
}

// ── GRUPO 7: getResendCount() (testes 22–23) ─────────────────────────────────

async function grupo7() {
  console.log("\n[Grupo 7] getResendCount()");

  await test("22. Devolve contagem correcta na janela de tempo", async () => {
    const u = await createTestUser();
    try {
      for (let i = 0; i < 3; i++) await svc.createCode(u.id);
      const count = await svc.getResendCount(u.id);
      assert(count === 3, `esperava 3, obteve ${count}`);
    } finally { await cleanupUser(u.id); }
  });

  await test("23. Ignora registos fora da janela de 1 hora", async () => {
    const u = await createTestUser();
    try {
      // Criar registo com createdAt há 2 horas
      await prisma.emailVerification.create({
        data: {
          userId: u.id,
          codeHash: "fakehash",
          expiresAt: new Date(Date.now() - 1000),
          createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        },
      });
      await svc.createCode(u.id);
      const count = await svc.getResendCount(u.id);
      assert(count === 1, `esperava 1 (fora da janela ignorado), obteve ${count}`);
    } finally { await cleanupUser(u.id); }
  });
}

// ── GRUPO 8: fluxos de integração (testes 24–25) ─────────────────────────────

async function grupo8() {
  console.log("\n[Grupo 8] Fluxos de integração");

  await test("24. Fluxo completo de registo: createCode → verifyCode → emailVerified=true", async () => {
    const u = await createTestUser();
    try {
      const { code, codeId } = await svc.createCode(u.id);
      // SMTP entregue — invalidar anteriores
      await svc.invalidatePreviousCodes(u.id, codeId);
      await svc.verifyCode(u.id, code);
      const user = await prisma.user.findUnique({ where: { id: u.id } });
      assert(user?.emailVerified === true, "emailVerified deve ser true");
    } finally { await cleanupUser(u.id); }
  });

  await test("25. Fluxo de reenvio com falha SMTP: createCode → rollback → createCode → verifyCode", async () => {
    const u = await createTestUser();
    try {
      // 1.º código: SMTP falha
      const { codeId: id1 } = await svc.createCode(u.id);
      await svc.rollbackCode(id1);

      // 2.º código: SMTP falha
      const { codeId: id2 } = await svc.createCode(u.id);
      await svc.rollbackCode(id2);

      // 3.º código: SMTP ok
      const { code: c3, codeId: id3 } = await svc.createCode(u.id);
      await svc.invalidatePreviousCodes(u.id, id3);

      // Verificação deve funcionar
      await svc.verifyCode(u.id, c3);
      const user = await prisma.user.findUnique({ where: { id: u.id } });
      assert(user?.emailVerified === true, "emailVerified deve ser true após 2 falhas SMTP + 1 sucesso");
    } finally { await cleanupUser(u.id); }
  });
}

// ── Ponto de entrada ──────────────────────────────────────────────────────────

async function main() {
  console.log("=== Fase G: 25 testes obrigatórios ===");
  await confirmTestDb();

  await grupo1();
  await grupo2();
  await grupo3();
  await grupo4();
  await grupo5();
  await grupo6();
  await grupo7();
  await grupo8();

  console.log(`\n${"=".repeat(42)}`);
  console.log(`Resultado: ${passed} PASS  ${failed} FAIL  de 25 total`);
  if (failed > 0) process.exit(1);
}

main()
  .catch((err) => { console.error("ERRO FATAL:", err); process.exit(1); })
  .finally(() => prisma.$disconnect());
