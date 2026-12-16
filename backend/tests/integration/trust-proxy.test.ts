// Publicação atrás de um proxy HTTPS: com TRUST_PROXY=1 o limite por IP usa o IP real (X-Forwarded-For),
// por isso um cliente que esgota o limite não bloqueia os outros. Corre num processo próprio (node --test).
process.env.TRUST_PROXY = "1";

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve as resolvePath } from "node:path";
import { startServer, stopServer, httpRequest } from "./helpers.js";

const login = (ip: string) => httpRequest({
  method: "POST", path: "/api/auth/login",
  body: { email: `ninguem-${ip}@sentrix-test.local`, password: "x" },
  headers: { "X-Forwarded-For": ip },
});

before(async () => { await startServer(); });
after(async () => { await stopServer(); });

describe("TRUST_PROXY", () => {
  test("TP1: o limite do login é por IP real — esgotar o de um cliente não afeta outro", async () => {
    let last = 0;
    for (let i = 0; i < 15; i++) last = (await login("203.0.113.10")).status;
    assert.equal(last, 429, "o 15.º pedido do mesmo cliente é limitado (limite: 14 por 15 min)");
    const other = await login("203.0.113.20");
    assert.equal(other.status, 401, "outro cliente continua a poder tentar");
  });

  test("TP2: valor inválido impede o arranque (falha fechada)", () => {
    const r = spawnSync(process.execPath, ["--import", "tsx", "-e", "require('./src/app.ts')"], {
      cwd: resolvePath(__dirname, "../.."), env: { ...process.env, TRUST_PROXY: "abc" }, encoding: "utf8",
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /TRUST_PROXY inválido/);
  });
});
