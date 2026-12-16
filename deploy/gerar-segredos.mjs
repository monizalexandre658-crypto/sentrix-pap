// SentriX — preenche os segredos em falta no deploy/.env do servidor (sem dependências: só node:crypto).
//
// Uso (no servidor, na pasta deploy, depois de "cp .env.example .env"):
//   docker run --rm -v "$PWD":/w -w /w node:24-bookworm-slim node gerar-segredos.mjs .env
//
// - Só preenche variáveis VAZIAS: nunca troca um segredo que já existe (trocar o PHONE_KEY_ENC_KEY ou o
//   REPORT_SIGNING_SEED obrigaria a registar os telemóveis de novo e invalidaria a verificação dos relatórios).
// - Não mostra os valores no ecrã: escreve-os no ficheiro e diz só o nome de cada um.
// - As palavras-passe da base de dados e do Redis são hexadecimais: entram no endereço de ligação
//   (postgresql://…), onde "/", "+" e "=" do base64 dariam erro.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, chmodSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Uso: node gerar-segredos.mjs .env");
  process.exit(1);
}

const hex = (n) => randomBytes(n).toString("hex");
const b64 = (n) => randomBytes(n).toString("base64");

const GENERATORS = {
  POSTGRES_PASSWORD: () => hex(24),
  REDIS_PASSWORD: () => hex(24),
  JWT_SECRET: () => b64(48),
  PHONE_KEY_ENC_KEY: () => b64(32),
  REPORT_SIGNING_SEED: () => b64(32),
  WEBHOOK_SECRET: () => hex(32),
  // Chave P-256 (PEM numa só linha com \n), para a hora assinada enviada aos dispositivos.
  SERVER_TIME_SIGNING_KEY: () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    return JSON.stringify(privateKey.export({ format: "pem", type: "pkcs8" }).trim()).slice(1, -1);
  },
};

const lines = readFileSync(file, "utf8").split(/\r?\n/);
const filled = [];
const kept = [];
const out = lines.map((line) => {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (!m || !(m[1] in GENERATORS)) return line;
  if (m[2].trim() !== "") {
    kept.push(m[1]);
    return line;
  }
  filled.push(m[1]);
  const value = GENERATORS[m[1]]();
  // Valores com "\n" ou espaços vão entre aspas (o Docker Compose lê-os assim).
  return `${m[1]}=${/[\s\\#"]/.test(value) ? `"${value}"` : value}`;
});

const missing = Object.keys(GENERATORS).filter((k) => !lines.some((l) => l.startsWith(`${k}=`)));
writeFileSync(file, out.join("\n"));
try { chmodSync(file, 0o600); } catch { /* Windows: sem permissões POSIX */ }

console.log(`Preenchidos: ${filled.join(", ") || "nenhum"}`);
if (kept.length) console.log(`Já tinham valor (mantidos): ${kept.join(", ")}`);
if (missing.length) console.log(`AVISO: não existem no ficheiro: ${missing.join(", ")} (copie do .env.example)`);
console.log("Guarde uma cópia do .env num local seguro fora do servidor (sem ela os telemóveis-chave têm de ser registados de novo).");
