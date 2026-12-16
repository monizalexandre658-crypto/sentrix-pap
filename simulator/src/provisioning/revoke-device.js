// Provisioning: revoga o token de SIM-001 (define tokenHash = NULL).
// O dispositivo fica inativo mas o registo é preservado.
// Não apaga o .env.simulator — fazê-lo manualmente se necessário.

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const _require = createRequire(pathToFileURL(join(__dirname, "..", "..", "..", "backend", "node_modules", "pg", "package.json")));
const pg = _require("pg");

const SERIAL = "SIM-001";
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error("[revoke-device] DATABASE_URL não definido. Use: node --env-file=.env.test src/provisioning/revoke-device.js");
  process.exit(1);
}

if (!DATABASE_URL.includes("sentrix_test")) {
  console.error("[revoke-device] RECUSADO: DATABASE_URL não aponta para sentrix_test.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DATABASE_URL });

async function main() {
  const client = await pool.connect();
  try {
    const res = await client.query(
      `UPDATE "Device" SET "tokenHash" = NULL, "updatedAt" = NOW()
       WHERE serial = $1
       RETURNING id, "vehicleId"`,
      [SERIAL]
    );

    if (res.rows.length === 0) {
      console.log(`[revoke-device] SIM-001 não encontrado em sentrix_test. Nada a fazer.`);
    } else {
      const { id, vehicleId } = res.rows[0];
      console.log(`[revoke-device] Token de SIM-001 revogado (Device id=${id}, vehicleId=${vehicleId}).`);
      console.log("[revoke-device] Elimine .env.simulator manualmente se pretender re-provisionar.");
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error("[revoke-device] Erro:", err.message);
  process.exit(1);
});
