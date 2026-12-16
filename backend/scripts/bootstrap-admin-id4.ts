/**
 * SENTRIX — Script administrativo de bootstrap da conta técnica ID 4
 *
 * Propósito: tornar a conta técnica ID 4 compatível com Auth v2 após as
 * migrações de schema. Equivale a uma ativação administrativa — NÃO é
 * verificação real de email (o endereço .local não recebe emails).
 *
 * REGRAS INEGOCIÁVEIS:
 *   - Só executa em sentrix_test (verificação explícita via ligação real).
 *   - Só ativa se DATABASE_URL contiver "sentrix_test" no nome da base de dados.
 *   - Verifica que o utilizador ID 4 existe e que o email corresponde ao esperado.
 *   - É idempotente: recusa uma segunda execução se a conta já estiver ativada,
 *     salvo com o flag --force (apenas para redefinir o PIN).
 *   - Nunca imprime hashes, passwords ou o PIN fornecido.
 *   - O PIN é passado via variável de ambiente BOOTSTRAP_PIN, não como argumento.
 *   - Para ativar em PRODUÇÃO, remover a verificação de "sentrix_test" e obter
 *     autorização explícita do responsável técnico.
 *
 * Execução (sentrix_test):
 *   DATABASE_URL="postgresql://..." BOOTSTRAP_PIN="XXXXXX" \
 *     npx tsx scripts/bootstrap-admin-id4.ts
 *
 * Para redefinir o PIN:
 *   DATABASE_URL="..." BOOTSTRAP_PIN="XXXXXX" \
 *     npx tsx scripts/bootstrap-admin-id4.ts --force
 */

import "dotenv/config";
import bcrypt from "bcrypt";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

const TARGET_USER_ID = 4;
const EXPECTED_EMAIL = "terceirotilizador@sentrix.local";
const BCRYPT_ROUNDS = 12;
const PIN_REGEX = /^\d{4,8}$/;

async function main() {
  // -------------------------------------------------------------------------
  // 1. Verificar DATABASE_URL
  // -------------------------------------------------------------------------
  const dbUrl = process.env.DATABASE_URL ?? "";
  if (!dbUrl) {
    console.error("[ABORT] DATABASE_URL não está definida.");
    process.exit(1);
  }

  // Extrair nome da base de dados do URL (entre o último '/' e '?')
  const dbNameMatch = dbUrl.match(/\/([^/?]+)(\?|$)/);
  const dbName = dbNameMatch?.[1] ?? "(desconhecido)";

  if (!dbUrl.includes("sentrix_test")) {
    console.error(`[ABORT] Base de dados não é sentrix_test. Detectado: "${dbName}".`);
    console.error("        Para produção, remova esta verificação com autorização explícita.");
    process.exit(1);
  }

  // -------------------------------------------------------------------------
  // 2. Verificar PIN
  // -------------------------------------------------------------------------
  const pin = process.env.BOOTSTRAP_PIN ?? "";
  if (!pin || !PIN_REGEX.test(pin)) {
    console.error("[ABORT] BOOTSTRAP_PIN não definido ou inválido (deve ser 4-8 dígitos).");
    process.exit(1);
  }

  const forceMode = process.argv.includes("--force");

  // -------------------------------------------------------------------------
  // 3. Ligar à base de dados e verificar via SELECT
  // -------------------------------------------------------------------------
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: dbUrl }),
  });

  try {
    // Confirmar a base de dados real via query
    const dbCheck = await prisma.$queryRaw<[{ current_database: string }]>`
      SELECT current_database()
    `;
    const realDb = dbCheck[0]?.current_database ?? "";
    if (realDb !== "sentrix_test") {
      console.error(`[ABORT] Ligação real aponta para "${realDb}", não sentrix_test.`);
      process.exit(1);
    }
    console.log(`[OK] Base de dados confirmada via ligação real: ${realDb}`);

    // -------------------------------------------------------------------------
    // 4. Verificar que o utilizador ID 4 existe e tem o email esperado
    // -------------------------------------------------------------------------
    const user = await prisma.user.findUnique({ where: { id: TARGET_USER_ID } });

    if (!user) {
      console.error(`[ABORT] Utilizador ID ${TARGET_USER_ID} não existe em ${realDb}.`);
      process.exit(1);
    }
    if (user.email !== EXPECTED_EMAIL) {
      console.error(
        `[ABORT] Email do utilizador ID ${TARGET_USER_ID} não corresponde ao esperado.\n` +
        `  Esperado: ${EXPECTED_EMAIL}\n  Obtido:   ${user.email}`,
      );
      process.exit(1);
    }
    console.log(`[OK] Utilizador ID 4 encontrado: "${user.name}" <${user.email}>`);

    // -------------------------------------------------------------------------
    // 5. Verificar idempotência
    // -------------------------------------------------------------------------
    if (user.emailVerified && user.pinHash) {
      if (!forceMode) {
        console.log(
          "[SKIP] Conta já está ativada (emailVerified=true, pinHash presente).\n" +
          "       Use --force para redefinir apenas o PIN.",
        );
        process.exit(0);
      }
      console.log("[WARN] Modo --force: apenas o PIN será redefinido.");
    }

    // -------------------------------------------------------------------------
    // 6. Verificar os 6 veículos
    // -------------------------------------------------------------------------
    const vehicles = await prisma.vehicle.findMany({
      where: { userId: TARGET_USER_ID },
      orderBy: { id: "asc" },
      select: { id: true, plate: true, brand: true, model: true },
    });
    console.log(`[OK] ${vehicles.length} veículo(s) associado(s):`);
    for (const v of vehicles) {
      console.log(`     #${v.id} — ${v.plate} (${v.brand} ${v.model})`);
    }
    if (vehicles.length !== 6) {
      console.warn(`[WARN] Esperados 6 veículos, encontrados ${vehicles.length}. Continuar com cautela.`);
    }

    // -------------------------------------------------------------------------
    // 7. Calcular hash do PIN (nunca imprimir o PIN em texto simples)
    // -------------------------------------------------------------------------
    const pinHash = await bcrypt.hash(pin, BCRYPT_ROUNDS);
    // Limpar o PIN da memória o mais depressa possível
    (process.env as Record<string, string | undefined>).BOOTSTRAP_PIN = undefined;

    // -------------------------------------------------------------------------
    // 8. Atualizar a conta
    // -------------------------------------------------------------------------
    const updateData: {
      pinHash: string;
      emailVerified?: boolean;
      authProvider?: string;
      updatedAt: Date;
    } = {
      pinHash,
      updatedAt: new Date(),
    };

    if (!user.emailVerified) {
      updateData.emailVerified = true;
      // NOTA: emailVerified=true para uma conta .local é uma ativação administrativa
      // explícita, não uma confirmação de entrega de email real.
    }
    if (!user.authProvider || user.authProvider !== "email") {
      updateData.authProvider = "email";
    }

    await prisma.user.update({
      where: { id: TARGET_USER_ID },
      data: updateData,
    });

    console.log("[OK] Conta técnica ID 4 atualizada:");
    console.log(`     emailVerified = true  (ativação administrativa — não é verificação de email real)`);
    console.log(`     authProvider  = email`);
    console.log(`     pinHash       = [BCRYPT — não exposto]`);

    // -------------------------------------------------------------------------
    // 9. Verificação final sem expor hashes
    // -------------------------------------------------------------------------
    const after = await prisma.user.findUnique({
      where: { id: TARGET_USER_ID },
      select: { id: true, name: true, email: true, emailVerified: true, authProvider: true, pinHash: true },
    });
    if (!after?.emailVerified || !after?.pinHash) {
      console.error("[ERROR] Verificação pós-atualização falhou. Estado inconsistente.");
      process.exit(1);
    }

    console.log("\n[SUCESSO] Conta técnica ID 4 está pronta para autenticação Auth v2.");
    console.log("          Não esquecer: este procedimento aplica-se ao AMBIENTE DE TESTES.");
    console.log("          Para produção, necessita de autorização explícita separada.");

  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("[ERROR] Falha inesperada:", err instanceof Error ? err.message : err);
  process.exit(1);
});
