// Cria (ou repõe) uma conta da equipa SentriX: administrador ou instalador.
// Corre no servidor, num terminal: a palavra-passe e o PIN são escritos por quem cria a conta e nunca aparecem
// no ecrã nem ficam no histórico. A conta entra só em /admin (email + palavra-passe + PIN), nunca na app de cliente.
//
//   docker compose exec backend npx tsx src/scripts/create-staff.ts
//   docker compose exec backend npx tsx src/scripts/create-staff.ts --reset     (nova palavra-passe e PIN)
import readline from "node:readline";
import { Writable } from "node:stream";
import bcrypt from "bcrypt";
import { prisma } from "../lib/prisma";
import { validateNewPassword } from "../services/user.service";
import { PIN_SALT_ROUNDS, validateNewPin } from "../services/pin.service";
import { writeAudit } from "../services/audit.service";
import { ValidationError } from "../errors/validation-error";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const reset = process.argv.includes("--reset");

// Testes automáticos: entrada por pipe, só na base de testes.
const pipedTest = process.env.STAFF_SCRIPT_PIPED === "1" && /\/sentrix_test(\?|$)/.test(process.env.DATABASE_URL ?? "");
if (!process.stdin.isTTY && !pipedTest) {
  console.error("Corra num terminal interativo (docker compose exec, sem -T).");
  process.exit(1);
}

// Saída que pode ser silenciada enquanto se escreve um segredo.
let muted = false;
const output = new Writable({
  write(chunk, _enc, cb) {
    if (!muted) process.stdout.write(chunk);
    cb();
  },
});
const rl = readline.createInterface({ input: process.stdin, output, terminal: !pipedTest });

// Fila de linhas: não se perde nenhuma (entrada colada ou por pipe) e, se a entrada fechar (Ctrl+D),
// o comando termina em vez de ficar a perguntar para sempre.
class InputClosedError extends Error {}
const lines: string[] = [];
const waiting: Array<{ resolve: (l: string) => void; reject: (e: Error) => void }> = [];
let closed = false;
rl.on("line", (line) => {
  const next = waiting.shift();
  if (next) next.resolve(line);
  else lines.push(line);
});
rl.on("close", () => {
  closed = true;
  for (const w of waiting.splice(0)) w.reject(new InputClosedError("Entrada terminada."));
});

function nextLine(): Promise<string> {
  if (lines.length) return Promise.resolve(lines.shift()!);
  if (closed) return Promise.reject(new InputClosedError("Entrada terminada."));
  return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
}

async function ask(question: string): Promise<string> {
  process.stdout.write(question);
  return (await nextLine()).trim();
}

async function askSecret(question: string): Promise<string> {
  process.stdout.write(question);
  muted = true;
  try {
    return await nextLine();
  } finally {
    muted = false;
    process.stdout.write("\n");
  }
}

async function askUntilValid<T>(read: () => Promise<T>, check: (v: T) => void): Promise<T> {
  for (;;) {
    try {
      const value = await read();
      check(value);
      return value;
    } catch (e) {
      if (e instanceof InputClosedError) throw e;
      console.log(`  ✗ ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function main() {
  console.log(reset ? "\nSentriX — repor palavra-passe e PIN de uma conta da equipa\n" : "\nSentriX — criar conta da equipa\n");

  const email = (await askUntilValid(() => ask("Email: "), (v) => {
    if (!EMAIL_REGEX.test(v) || v.length > 254) throw new ValidationError("Email inválido.");
  })).toLowerCase();

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true, name: true } });
  if (reset) {
    if (!existing || existing.role === "USER") {
      console.log("Não existe nenhuma conta da equipa com esse email.");
      return;
    }
  } else if (existing) {
    console.log(existing.role === "USER"
      ? "Esse email já é de um cliente. As contas da equipa têm de usar outro email."
      : "Já existe uma conta da equipa com esse email. Para mudar a palavra-passe e o PIN, use --reset.");
    return;
  }

  let name = existing?.name ?? "";
  let role: "ADMIN" | "INSTALLER" = (existing?.role as "ADMIN" | "INSTALLER") ?? "ADMIN";
  if (!reset) {
    name = await askUntilValid(() => ask("Nome (como aparece no painel): "), (v) => {
      if (v.length < 2 || v.length > 200) throw new ValidationError("Escreva um nome com 2 a 200 caracteres.");
    });
    const r = await askUntilValid(() => ask("Perfil [admin/instalador]: "), (v) => {
      if (!["admin", "instalador"].includes(v.toLowerCase())) throw new ValidationError("Escreva admin ou instalador.");
    });
    role = r.toLowerCase() === "admin" ? "ADMIN" : "INSTALLER";
  }

  const password = await askUntilValid(async () => {
    const p1 = await askSecret("Palavra-passe (não aparece no ecrã): ");
    validateNewPassword(p1);
    const p2 = await askSecret("Repita a palavra-passe: ");
    if (p1 !== p2) throw new ValidationError("As palavras-passe não coincidem.");
    return p1;
  }, () => {});

  const pin = await askUntilValid(async () => {
    const p1 = await askSecret("PIN de 6 dígitos (não aparece no ecrã): ");
    validateNewPin(p1);
    const p2 = await askSecret("Repita o PIN: ");
    if (p1 !== p2) throw new ValidationError("Os PINs não coincidem.");
    return p1;
  }, () => {});

  const passwordHash = await bcrypt.hash(password, 12);
  const pinHash = await bcrypt.hash(pin, PIN_SALT_ROUNDS);

  if (reset && existing) {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: existing.id }, data: { passwordHash, pinHash, duressPinHash: null, totpSecret: null, totpEnabledAt: null, totpLastStep: null, totpRecoveryHashes: [] } });
      await writeAudit({ action: "STAFF_ACCOUNT_RESET", outcome: "OK", userId: existing.id, metadata: { via: "server-script" } }, tx);
    });
    console.log(`\n✓ Palavra-passe e PIN repostos para ${email}.`);
    return;
  }

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { name, email, passwordHash, pinHash, role, emailVerified: true, authProvider: "email" },
    });
    await writeAudit({ action: "STAFF_ACCOUNT_CREATED", outcome: "OK", userId: user.id, metadata: { role, via: "server-script" } }, tx);
    return user;
  });
  console.log(`\n✓ Conta criada: ${email} (${role === "ADMIN" ? "administrador" : "instalador"}, id ${created.id}).`);
  console.log("  Entre em https://app.sentrixguard.pt/admin com este email, a palavra-passe e o PIN.");
}

main()
  .catch((e) => {
    console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    rl.close();
    await prisma.$disconnect().catch(() => {});
  });
