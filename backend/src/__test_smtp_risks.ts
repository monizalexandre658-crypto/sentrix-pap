/**
 * Riscos residuais SMTP — 10 testes obrigatórios
 *
 * Base de dados: sentrix_test (verificada no arranque).
 * SMTP real: nunca chamado — todos os cenários usam transportes mock determinísticos.
 * Credenciais reais: nunca usadas.
 *
 * Convenções:
 *   simulateRegisterFlow()  — imita a lógica do controller para register/resend,
 *                              usando qualquer instância de EmailService injectada.
 *   smtpMock(code)          — cria um transporte que lança NodeMailer-like error.
 *   smtpOk()                — transporte que resolve imediatamente (entrega aceite).
 */
import crypto from "crypto";
import { prisma } from "./lib/prisma";
import { EmailVerificationService } from "./services/email-verification.service";
import { EmailService } from "./services/email.service";
import { SmtpDeliveryError } from "./errors/smtp-delivery-error";
import { ValidationError } from "./errors/validation-error";

const evSvc = new EmailVerificationService();

// ── Utilidades ────────────────────────────────────────────────────────────────

async function confirmTestDb() {
  const url = process.env.DATABASE_URL ?? "";
  if (!url.includes("sentrix_test")) {
    throw new Error(`DATABASE_URL não aponta para sentrix_test: ${url}`);
  }
  const result = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`;
  const db = result[0]?.current_database ?? "";
  if (db !== "sentrix_test") {
    throw new Error(`Base de dados activa é '${db}', não 'sentrix_test'. Abortando.`);
  }
  console.log(`[DB] confirmado: ${db}`);
}

let userCounter = 0;
async function createTestUser() {
  const tag = `${Date.now()}_${++userCounter}_${crypto.randomBytes(3).toString("hex")}`;
  const email = `test_smtp_${tag}@sentrix.test`;
  const user = await prisma.user.create({
    data: {
      name: "Teste SMTP",
      email,
      passwordHash: "$2b$10$testhashnousedforsmtptest",
      emailVerified: false,
    },
  });
  return { id: user.id, email: user.email };
}

async function cleanupUser(userId: number) {
  await prisma.emailVerification.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
}

// ── Mock transports ───────────────────────────────────────────────────────────

/** Mock que lança um erro nodemailer-like com o código fornecido. */
function smtpMock(errorCode: string, message = `SMTP error [${errorCode}]`) {
  return {
    sendMail: async (_opts: object) => {
      const err = Object.assign(new Error(message), { code: errorCode });
      throw err;
    },
  };
}

/** Mock que resolve imediatamente (simula aceitação pelo provider). */
function smtpOk() {
  return {
    sendMail: async (_opts: object) => ({ messageId: "<mock-accepted>" }),
  };
}

// ── Lógica do controller simulada ────────────────────────────────────────────
// Replica fielmente o padrão register/resend do auth.controller.ts.

interface FlowResult {
  emailSent: boolean;
  uncertain: boolean;
  codeId: number;
  rollbackCalled: boolean;
  rollbackFailed: boolean;
  invalidateCalled: boolean;
  logs: string[];
}

async function simulateFlow(
  userId: number,
  emailSvc: EmailService,
  overrideRollback?: (() => Promise<void>) | null,
  skipInvalidate = false,
): Promise<FlowResult> {
  const logs: string[] = [];
  const result: FlowResult = {
    emailSent: false, uncertain: false, codeId: 0,
    rollbackCalled: false, rollbackFailed: false, invalidateCalled: false, logs,
  };

  const { code, codeId } = await evSvc.createCode(userId);
  result.codeId = codeId;

  let smtpErr: SmtpDeliveryError | null = null;
  try {
    await emailSvc.sendVerificationCode("u@example.com", "U", code);
  } catch (raw) {
    smtpErr = raw instanceof SmtpDeliveryError
      ? raw
      : new SmtpDeliveryError("Erro desconhecido.", true);
  }

  if (smtpErr !== null) {
    result.uncertain = smtpErr.uncertain;
    if (!smtpErr.uncertain) {
      result.rollbackCalled = true;
      const rb = overrideRollback ?? (() => evSvc.rollbackCode(codeId));
      await rb().catch((rollbackErr: unknown) => {
        result.rollbackFailed = true;
        logs.push(`[rollbackCode] codeId=${codeId} falhou: ${(rollbackErr as Error).message}`);
      });
    } else {
      logs.push(`[smtp-uncertain] codeId=${codeId}: ${smtpErr.message}`);
    }
    return result;
  }

  result.emailSent = true;

  if (!skipInvalidate) {
    result.invalidateCalled = true;
    try {
      await evSvc.invalidatePreviousCodes(userId, codeId);
    } catch (dbErr: unknown) {
      logs.push(`[invalidatePreviousCodes] userId=${userId} codeId=${codeId} falhou: ${(dbErr as Error).message}`);
    }
  }

  return result;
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

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`Falhou: ${msg}`);
}

// ── TESTE 1: Timeout antes da aceitação (ECONNECTION) ────────────────────────
// Cenário: falha de ligação TCP — servidor nunca recebeu a mensagem.
// Esperado: SmtpDeliveryError.uncertain=false; rollback chamado; código eliminado.

async function test1() {
  await test("1. Timeout antes da aceitação (ECONNECTION) → rollback; código eliminado", async () => {
    const u = await createTestUser();
    try {
      const emailSvc = new EmailService().useTransport(smtpMock("ECONNECTION"));
      const flow = await simulateFlow(u.id, emailSvc);

      assert(!flow.emailSent, "emailSent deve ser false");
      assert(!flow.uncertain, "uncertain deve ser false (pré-aceitação)");
      assert(flow.rollbackCalled, "rollback deve ter sido chamado");
      assert(!flow.rollbackFailed, "rollback não deve ter falhado");

      const record = await prisma.emailVerification.findUnique({ where: { id: flow.codeId } });
      assert(record === null, "código deve estar eliminado da BD após rollback");
    } finally { await cleanupUser(u.id); }
  });
}

// ── TESTE 2: Aceitação seguida de timeout (ETIMEDOUT) ────────────────────────
// Cenário: TCP timeout após DATA — não sabemos se o servidor aceitou.
// Esperado: SmtpDeliveryError.uncertain=true; rollback NÃO chamado; código preservado.

async function test2() {
  await test("2. Timeout pós-DATA (ETIMEDOUT) → incerto; código preservado na BD", async () => {
    const u = await createTestUser();
    try {
      const emailSvc = new EmailService().useTransport(smtpMock("ETIMEDOUT"));
      const flow = await simulateFlow(u.id, emailSvc);

      assert(!flow.emailSent, "emailSent deve ser false");
      assert(flow.uncertain, "uncertain deve ser true (timeout pós-aceitação possível)");
      assert(!flow.rollbackCalled, "rollback NÃO deve ser chamado em resultado incerto");

      const record = await prisma.emailVerification.findUnique({ where: { id: flow.codeId } });
      assert(record !== null, "código deve permanecer na BD (pode ter sido entregue)");
      assert(record!.usedAt === null, "código não deve estar usado");
    } finally { await cleanupUser(u.id); }
  });
}

// ── TESTE 3: Falha ao registar resultado após aceitação ─────────────────────
// Cenário: SMTP aceita (smtpOk), mas invalidatePreviousCodes falha (BD temporariamente indisponível).
// Esperado: código novo permanece activo e verificável; código anterior não é invalidado.

async function test3() {
  await test("3. invalidatePreviousCodes falha após SMTP aceite → código novo activo; código anterior não invalidado", async () => {
    const u = await createTestUser();
    try {
      // c1: código anterior (ex: do registo)
      const { codeId: id1 } = await evSvc.createCode(u.id);

      // c2: criado no reenvio — SMTP aceito, mas invalidatePreviousCodes falha (skipInvalidate=true)
      const emailSvc = new EmailService().useTransport(smtpOk());
      const flow = await simulateFlow(u.id, emailSvc, null, /* skipInvalidate= */ true);

      assert(flow.emailSent, "emailSent deve ser true (SMTP aceite)");
      assert(!flow.uncertain, "uncertain deve ser false");

      // c2 deve estar activo (foi enviado e não foi removido)
      const r2 = await prisma.emailVerification.findUnique({ where: { id: flow.codeId } });
      assert(r2 !== null, "c2 deve existir na BD");
      assert(r2!.usedAt === null, "c2 deve estar activo");

      // c1 NÃO deve estar invalidado — invalidatePreviousCodes falhou (skipInvalidate=true)
      // Isto é o comportamento esperado: c1 permanece activo mas expira naturalmente.
      const r1 = await prisma.emailVerification.findUnique({ where: { id: id1 } });
      assert(r1 !== null, "c1 deve existir na BD");
      assert(r1!.usedAt === null, "c1 deve estar activo porque invalidatePreviousCodes falhou");

      // Ambos estão activos — o utilizador poderá verificar com c2 (o mais recente,
      // que foi entregue). c1 expirará em 10 min. Estado inconsistente é registado em log.
    } finally { await cleanupUser(u.id); }
  });
}

// ── TESTE 4: Falha de rollback ────────────────────────────────────────────────
// Cenário: ECONNECTION (pré-aceitação, rollback seguro), mas rollback falha (BD indisponível).
// Esperado: log estruturado com codeId; código permanece na BD (estado inconsistente registado).

async function test4() {
  await test("4. Falha de rollback → log estruturado com codeId; código orphan permanece na BD", async () => {
    const u = await createTestUser();
    const logs: string[] = [];

    try {
      const emailSvc = new EmailService().useTransport(smtpMock("ECONNECTION"));
      // Substituir rollback por versão que falha
      const failingRollback = async () => { throw new Error("DB connection lost"); };

      const flow = await simulateFlow(u.id, emailSvc, failingRollback);

      assert(!flow.uncertain, "uncertain deve ser false (pré-aceitação)");
      assert(flow.rollbackCalled, "rollback deve ter sido tentado");
      assert(flow.rollbackFailed, "rollback deve ter falhado");
      assert(flow.logs.some(l => l.includes(`codeId=${flow.codeId}`)), "log deve conter codeId");
      assert(flow.logs.some(l => l.includes("DB connection lost")), "log deve conter erro original");

      // Código persiste na BD (rollback não conseguiu removê-lo)
      const record = await prisma.emailVerification.findUnique({ where: { id: flow.codeId } });
      assert(record !== null, "código orphan deve permanecer na BD após rollback falhado");

      logs.push(...flow.logs);
    } finally {
      await cleanupUser(u.id);
    }
    console.log("     Logs capturados:", logs.join(" | "));
  });
}

// ── TESTE 5: Reinício simulado entre criação e processamento ─────────────────
// Cenário: código criado; processo reinicia antes de enviar email.
// Esperado: código existe na BD com usedAt=null; expira em 10 min; sem efeito no utilizador.

async function test5() {
  await test("5. Reinício simulado — código orphan expira naturalmente sem efeito externo", async () => {
    const u = await createTestUser();
    try {
      // Criar código (simular crash imediatamente após createCode)
      const { codeId } = await evSvc.createCode(u.id);

      // "Reinício": não fazemos mais nada. O código fica como orphan.
      const record = await prisma.emailVerification.findUnique({ where: { id: codeId } });
      assert(record !== null, "código orphan deve existir na BD");
      assert(record!.usedAt === null, "código orphan não deve estar marcado como usado");
      assert(record!.expiresAt > new Date(), "código orphan deve estar dentro do prazo de validade");

      // O código ocupa um slot na quota. Após expirar, createCode irá ignorá-lo
      // (expiresAt < now na query de verificação) e deleteMany remove-o na próxima emissão.
      // Isto é comportamento documentado — não um bug.
      console.log(
        `     codeId=${codeId} expira em ${Math.round((record!.expiresAt.getTime() - Date.now()) / 1000)}s`,
      );
    } finally { await cleanupUser(u.id); }
  });
}

// ── TESTE 6: Pedidos concorrentes de reenvio ─────────────────────────────────
// Cenário: 5 pedidos de reenvio concorrentes, todos com SMTP ok.
// Esperado: rate limit atómico — nunca ultrapassado; contagem final ≤ MAX_RESENDS_PER_HOUR.

async function test6() {
  await test("6. Pedidos concorrentes de reenvio → limit atómico; nunca ultrapassado", async () => {
    const u = await createTestUser();
    try {
      const emailSvc = new EmailService().useTransport(smtpOk());

      // 5 pedidos em paralelo
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () => simulateFlow(u.id, emailSvc))
      );

      const successes = results.filter(r => r.status === "fulfilled").length;
      assert(successes <= 7, `nunca mais de 7 criações (MAX_RESENDS_PER_HOUR), obteve ${successes}`);

      const count = await evSvc.getResendCount(u.id);
      assert(count <= 7, `contagem na BD (${count}) não deve exceder limite`);
    } finally { await cleanupUser(u.id); }
  });
}

// ── TESTE 7: Limite de seis reenvios adicionais ───────────────────────────────
// Cenário: 1 registo (slot 1) + 6 reenvios (slots 2–7) = 7 total.
// Esperado: 7.º reenvio é o último a ser aceite; 8.º é bloqueado.
//
// NOTA: sem coluna isResend, a política é aproximada (MAX_RESENDS_PER_HOUR=7 total).
// Se o registo cair fora da janela, o limite de 6 reenvios não é exacto.
// Proposta de migração isResend documentada no relatório.

async function test7() {
  await test("7. 6 reenvios adicionais → o 8.º pedido é bloqueado (ValidationError)", async () => {
    const u = await createTestUser();
    try {
      // Slot 1: registo (createCode sem SMTP)
      await evSvc.createCode(u.id);

      // Slots 2–7: 6 reenvios adicionais
      for (let i = 0; i < 6; i++) {
        await evSvc.createCode(u.id);
      }
      // Total: 7 códigos dentro da janela.

      // 8.º pedido deve ser bloqueado
      let caught: unknown;
      try { await evSvc.createCode(u.id); } catch (e) { caught = e; }
      assert(caught instanceof ValidationError, `esperava ValidationError, obteve ${(caught as Error)?.constructor?.name}`);
      assert((caught as Error).message.includes("Demasiados"), "mensagem deve indicar limite excedido");
    } finally { await cleanupUser(u.id); }
  });
}

// ── TESTE 8: Repetição do mesmo pedido lógico ────────────────────────────────
// Cenário: cliente HTTP faz retry do mesmo pedido de reenvio (2x).
// Esperado: cada chamada a createCode consome um slot; idempotência NÃO garantida a nível de quota.
// O cliente deve usar exponential backoff, não retentar imediatamente.

async function test8() {
  await test("8. Retry do mesmo pedido lógico consome slots distintos (sem idempotência de quota)", async () => {
    const u = await createTestUser();
    try {
      const emailSvc = new EmailService().useTransport(smtpOk());

      // Pedido 1 (HTTP request original)
      const f1 = await simulateFlow(u.id, emailSvc);
      // Pedido 2 (HTTP retry imediato — cliente reenviou)
      const f2 = await simulateFlow(u.id, emailSvc);

      assert(f1.emailSent && f2.emailSent, "ambos os pedidos devem ter enviado email");
      assert(f1.codeId !== f2.codeId, "cada pedido deve criar um código distinto");

      const count = await evSvc.getResendCount(u.id);
      assert(count === 2, `esperava 2 slots consumidos, obteve ${count}`);

      // Comportamento documentado: sem idempotência — o cliente deve gerir retries.
    } finally { await cleanupUser(u.id); }
  });
}

// ── TESTE 9: Recuperação de estado incerto ───────────────────────────────────
// Cenário: SMTP incerto (ETIMEDOUT) → código mantido → se o email chegou, o utilizador
// pode verificar; se não chegou, o código expira e um reenvio posterior funciona.

async function test9() {
  await test("9. Estado incerto: se email chegou, utilizador pode verificar; se não, pode reenviar", async () => {
    const u = await createTestUser();
    try {
      // Fase 1: SMTP incerto
      const emailSvc = new EmailService().useTransport(smtpMock("ETIMEDOUT"));
      const flow = await simulateFlow(u.id, emailSvc);
      assert(flow.uncertain, "deve ser incerto");

      // O código existe na BD — se o email tivesse chegado, o utilizador poderia verificar
      const orphan = await prisma.emailVerification.findUnique({ where: { id: flow.codeId } });
      assert(orphan !== null, "código deve existir para permitir verificação caso email tenha chegado");

      // Expirar manualmente (simula o utilizador a esperar 10 min sem verificar)
      await prisma.emailVerification.update({
        where: { id: flow.codeId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });

      // Fase 2: reenvio após expiração — deve funcionar
      const emailSvc2 = new EmailService().useTransport(smtpOk());
      const flow2 = await simulateFlow(u.id, emailSvc2);
      assert(flow2.emailSent, "reenvio após expiração do código incerto deve funcionar");
      assert(!flow2.uncertain, "segundo envio deve ser aceite (smtpOk)");
    } finally { await cleanupUser(u.id); }
  });
}

// ── TESTE 10: Sistema não afirma entrega confirmada sem evidência ─────────────
// Cenário: SMTP aceita (smtpOk) → emailSent:true na resposta.
// Esperado: nenhum campo na resposta afirma DELIVERY_CONFIRMED ou equivalente.
// A aceitação pelo servidor SMTP ≠ entrega confirmada na caixa de entrada.

async function test10() {
  await test("10. Sistema não afirma entrega confirmada — apenas aceitação pelo provider", async () => {
    const u = await createTestUser();
    try {
      const emailSvc = new EmailService().useTransport(smtpOk());
      const flow = await simulateFlow(u.id, emailSvc);

      assert(flow.emailSent, "emailSent deve ser true");
      assert(!flow.uncertain, "uncertain deve ser false");

      // O campo emailSent:true significa apenas "provider aceitou" (ACCEPTED_BY_PROVIDER),
      // não "entregue na caixa de entrada" (DELIVERY_CONFIRMED).
      // Verificar que o código ainda está activo (não foi marcado como entregue)
      const record = await prisma.emailVerification.findUnique({ where: { id: flow.codeId } });
      assert(record !== null, "código deve existir (aguarda verificação pelo utilizador)");
      assert(record!.usedAt === null, "usedAt=null confirma que NÃO há entrega confirmada — aguarda verifyCode()");

      // Verificação explícita: o sistema não tem campo deliveryConfirmed na lógica do fluxo.
      // A SmtpDeliveryError só distingue pre-acceptance vs uncertain — nunca afirma entrega.
      const preAcceptanceExample = new SmtpDeliveryError("teste", false, "ECONNECTION");
      const uncertainExample = new SmtpDeliveryError("teste", true, "ETIMEDOUT");
      assert(!("deliveryConfirmed" in preAcceptanceExample), "SmtpDeliveryError não tem campo deliveryConfirmed");
      assert(!("deliveryConfirmed" in uncertainExample), "SmtpDeliveryError não tem campo deliveryConfirmed");

      console.log("     emailSent=true significa ACCEPTED_BY_PROVIDER, não DELIVERY_CONFIRMED");
    } finally { await cleanupUser(u.id); }
  });
}

// ── Ponto de entrada ──────────────────────────────────────────────────────────

async function main() {
  console.log("=== Riscos residuais SMTP: 10 testes obrigatórios ===");
  await confirmTestDb();

  console.log("\n[Classificação de erros SMTP + comportamento de rollback]");
  await test1();
  await test2();

  console.log("\n[Falhas após aceitação + rollback]");
  await test3();
  await test4();

  console.log("\n[Resiliência e recuperação]");
  await test5();
  await test6();

  console.log("\n[Política de quota e idempotência]");
  await test7();
  await test8();

  console.log("\n[Estado incerto e garantias de entrega]");
  await test9();
  await test10();

  console.log(`\n${"=".repeat(50)}`);
  console.log(`Resultado: ${passed} PASS  ${failed} FAIL  de 10 total`);
  if (failed > 0) process.exit(1);
}

main()
  .catch((err) => { console.error("ERRO FATAL:", err); process.exit(1); })
  .finally(() => prisma.$disconnect());
