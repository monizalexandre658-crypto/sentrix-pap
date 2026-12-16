// Volta a cifrar os segredos dos telemóveis-chave com a chave atual (por exemplo, depois de definir
// PHONE_KEY_ENC_KEY, os segredos antigos ainda estão cifrados com a chave derivada do JWT_SECRET).
//
// Por defeito só conta (simulação). Com apply=true, cada linha é recifrada numa escrita condicional: só muda se
// ainda tiver os valores lidos (um registo ou revogação em paralelo não é perdido). Antes de gravar, confirma
// que o novo valor decifra para o mesmo segredo. Nunca devolve nem regista segredos.

import type { PrismaClient } from "../../generated/prisma/client";
import { prisma as defaultPrisma } from "../../lib/prisma";
import { needsReseal, openSecret, reseal, secretBoxStatus } from "../../lib/secret-box";

export interface RotateReport {
  mode: "env" | "derived";
  total: number;
  needing: number;
  updated: number;
  skippedChanged: number;
}

export async function rotatePhoneKeySecrets(opts: { apply: boolean }, db: PrismaClient = defaultPrisma): Promise<RotateReport> {
  const { mode } = secretBoxStatus();
  const rows = await db.phoneKey.findMany({
    select: { id: true, presenceSecretEnc: true, authSecretEnc: true }, orderBy: { id: "asc" },
  });
  const todo = rows.filter((r) => needsReseal(r.presenceSecretEnc) || needsReseal(r.authSecretEnc));
  const report: RotateReport = { mode, total: rows.length, needing: todo.length, updated: 0, skippedChanged: 0 };
  if (!opts.apply) return report;

  for (const r of todo) {
    const p = needsReseal(r.presenceSecretEnc) ? reseal(r.presenceSecretEnc) : r.presenceSecretEnc;
    const a = needsReseal(r.authSecretEnc) ? reseal(r.authSecretEnc) : r.authSecretEnc;
    // Confirmação: o novo valor decifra para o mesmo segredo.
    if (!openSecret(p).equals(openSecret(r.presenceSecretEnc)) || !openSecret(a).equals(openSecret(r.authSecretEnc))) {
      throw new Error(`Recifra inconsistente na linha ${r.id}: nada gravado nesta linha.`);
    }
    const { count } = await db.phoneKey.updateMany({
      where: { id: r.id, presenceSecretEnc: r.presenceSecretEnc, authSecretEnc: r.authSecretEnc },
      data: { presenceSecretEnc: p, authSecretEnc: a },
    });
    if (count === 1) report.updated++; else report.skippedChanged++;
  }
  return report;
}
