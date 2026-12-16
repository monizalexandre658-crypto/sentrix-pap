// Provisioning: cria o dispositivo SIM-001 em sentrix_test.
// Idempotente — para se SIM-001 já existir.
// Lê DATABASE_URL de .env.test (sentrix_test, nunca sentrix).
// Gera token aleatório, guarda apenas o hash SHA-256 na BD.
// Escreve o token em claro em .env.simulator (nunca no código, logs ou BD).

import { randomBytes, createHash } from "node:crypto";
import { writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");  // simulator/
// Usa o pg do backend — sem instalar dependências no simulador
const _require = createRequire(pathToFileURL(join(ROOT, "..", "backend", "node_modules", "pg", "package.json")));
const pg = _require("pg");

const SERIAL = "SIM-001";
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error("[create-device] DATABASE_URL não definido. Use: node --env-file=.env.test src/provisioning/create-device.js");
  process.exit(1);
}

// Verificação de segurança: recusa se a URL apontar para sentrix sem "_test"
if (!DATABASE_URL.includes("sentrix_test")) {
  console.error("[create-device] RECUSADO: DATABASE_URL não aponta para sentrix_test.");
  console.error("               URL detectada:", DATABASE_URL.replace(/:\/\/[^@]+@/, "://<credentials>@"));
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DATABASE_URL });

async function main() {
  const client = await pool.connect();
  try {
    console.log("[create-device] Ligado a sentrix_test.");

    // 1. Verificar se SIM-001 já existe
    const existing = await client.query(
      `SELECT d.id, d."serial", d."vehicleId", d."tokenHash"
       FROM "Device" d
       WHERE d.serial = $1`,
      [SERIAL]
    );

    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      console.log(`[create-device] SIM-001 já existe (Device id=${row.id}, vehicleId=${row.vehicleId}).`);
      console.log(`[create-device] tokenHash: ${row.tokenHash ? row.tokenHash.slice(0, 16) + "..." : "(null)"}`);
      console.log("[create-device] Nenhuma alteração efectuada.");
      process.exit(0);
    }

    // 2. Garantir utilizador de teste (Vehicle requer userId)
    const userRes = await client.query(
      `SELECT id FROM "User" WHERE email = 'sim@sentrix.test' LIMIT 1`
    );
    let userId;
    if (userRes.rows.length > 0) {
      userId = userRes.rows[0].id;
    } else {
      const newUser = await client.query(
        `INSERT INTO "User" (name, email, "passwordHash", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, NOW(), NOW()) RETURNING id`,
        ["Simulador SentriX", "sim@sentrix.test", "not-a-real-hash"]
      );
      userId = newUser.rows[0].id;
      console.log(`[create-device] Utilizador de teste criado (id=${userId}).`);
    }

    // 3. Procurar ou criar veículo de teste
    const vehicleRes = await client.query(
      `SELECT id FROM "Vehicle"
       WHERE brand = 'SIMULAÇÃO' AND model = 'SIM-001'
       LIMIT 1`
    );

    let vehicleId;
    if (vehicleRes.rows.length > 0) {
      vehicleId = vehicleRes.rows[0].id;
      console.log(`[create-device] Veículo de teste existente encontrado (id=${vehicleId}).`);
    } else {
      const newVehicle = await client.query(
        `INSERT INTO "Vehicle" (brand, model, plate, color, "userId", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
         RETURNING id`,
        ["SIMULAÇÃO", "SIM-001", "SIM-001-XX", "N/A", userId]
      );
      vehicleId = newVehicle.rows[0].id;
      console.log(`[create-device] Veículo de teste criado (id=${vehicleId}).`);
    }

    // 4. Gerar token
    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");

    // 5. Criar Device
    const deviceRes = await client.query(
      `INSERT INTO "Device" (serial, "tokenHash", "vehicleId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, NOW(), NOW())
       RETURNING id`,
      [SERIAL, tokenHash, vehicleId]
    );
    const deviceId = deviceRes.rows[0].id;
    console.log(`[create-device] Device SIM-001 criado (id=${deviceId}, vehicleId=${vehicleId}).`);

    // 6. Escrever .env.simulator
    const envPath = join(ROOT, ".env.simulator");
    if (existsSync(envPath)) {
      console.error(`[create-device] .env.simulator já existe em ${envPath}. Apague-o manualmente antes de re-provisionar.`);
      process.exit(1);
    }

    const envContent = [
      `# Gerado por create-device.js em ${new Date().toISOString()}`,
      `# NÃO adicionar ao git — ver .gitignore`,
      `SIMULATOR_TOKEN=${rawToken}`,
      `VEHICLE_ID=${vehicleId}`,
      `BACKEND_URL=http://localhost:3000`,
      `SIMULATOR_SERIAL=SIM-001`,
      "",
    ].join("\n");

    writeFileSync(envPath, envContent, { mode: 0o600 });
    console.log(`[create-device] Token guardado em .env.simulator (modo 600).`);

    // Mostrar token uma única vez no terminal
    console.log("");
    console.log("=".repeat(60));
    console.log("TOKEN (mostrado apenas uma vez — não guardar em logs):");
    console.log(rawToken);
    console.log("=".repeat(60));
    console.log("");
    console.log("[create-device] Provisioning concluído com sucesso.");

  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error("[create-device] Erro:", err.message);
  process.exit(1);
});
