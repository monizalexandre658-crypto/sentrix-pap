/**
 * Chave própria dos segredos (PHONE_KEY_ENC_KEY) e recifra dos segredos antigos — KR1–KR4. Só sentrix_test.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { testPrisma, createActiveTestUser, createTestVehicle, cleanupTestUser, closeTestConnections } from "./helpers.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { sealSecret, openSecret, needsReseal, reseal, secretBoxStatus } from "../../src/lib/secret-box.js";
import { rotatePhoneKeySecrets } from "../../src/services/phonekey/rotate-secrets.service.js";

const RUN = "kr" + Date.now().toString(36);
const emails: string[] = [];
const saved = process.env.PHONE_KEY_ENC_KEY;
const KEY = randomBytes(32).toString("base64");

function withKey<T>(key: string | undefined, fn: () => T): T {
  const old = process.env.PHONE_KEY_ENC_KEY;
  if (key === undefined) delete process.env.PHONE_KEY_ENC_KEY; else process.env.PHONE_KEY_ENC_KEY = key;
  try { return fn(); } finally { if (old === undefined) delete process.env.PHONE_KEY_ENC_KEY; else process.env.PHONE_KEY_ENC_KEY = old; }
}

async function withKeyAsync<T>(key: string | undefined, fn: () => Promise<T>): Promise<T> {
  const old = process.env.PHONE_KEY_ENC_KEY;
  if (key === undefined) delete process.env.PHONE_KEY_ENC_KEY; else process.env.PHONE_KEY_ENC_KEY = key;
  try { return await fn(); } finally { if (old === undefined) delete process.env.PHONE_KEY_ENC_KEY; else process.env.PHONE_KEY_ENC_KEY = old; }
}

before(() => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
});
after(async () => {
  if (saved === undefined) delete process.env.PHONE_KEY_ENC_KEY; else process.env.PHONE_KEY_ENC_KEY = saved;
  for (const e of emails) await cleanupTestUser(e);
  await closeTestConnections();
});

describe("Chave própria dos segredos", () => {
  test("KR1: com PHONE_KEY_ENC_KEY cifra com e1; os d1 antigos continuam a abrir; sem a chave, e1 não abre", () => {
    const plain = randomBytes(32);
    const old = withKey(undefined, () => sealSecret(plain));
    assert.ok(old.startsWith("d1:"));
    withKey(KEY, () => {
      assert.equal(secretBoxStatus().mode, "env");
      const neu = sealSecret(plain);
      assert.ok(neu.startsWith("e1:"));
      assert.deepEqual(openSecret(neu), plain);
      assert.deepEqual(openSecret(old), plain);                 // os antigos não se perdem
      assert.equal(needsReseal(old), true);
      assert.equal(needsReseal(neu), false);
      const r = reseal(old);
      assert.ok(r.startsWith("e1:"));
      assert.deepEqual(openSecret(r), plain);
    });
    const e1 = withKey(KEY, () => sealSecret(plain));
    withKey(undefined, () => {
      assert.equal(secretBoxStatus().mode, "derived");
      assert.throws(() => openSecret(e1), /PHONE_KEY_ENC_KEY/);
      assert.equal(needsReseal(old), false);
    });
    // Outra chave própria não abre o que foi cifrado com esta.
    withKey(randomBytes(32).toString("base64"), () => assert.throws(() => openSecret(e1)));
  });

  test("KR2: chave inválida (tamanho errado ou não base64) → o arranque falha", () => {
    withKey(randomBytes(16).toString("base64"), () => assert.throws(() => secretBoxStatus(), /32 bytes/));
    withKey("não é base64!!", () => assert.throws(() => secretBoxStatus(), /32 bytes/));
  });

  test("KR3: recifra — simulação não grava; --apply recifra todas as linhas antigas e mantém os segredos", async () => {
    const u = await createActiveTestUser(`${RUN}-a`);
    emails.push(u.email);
    const v = await createTestVehicle(u.id, `${RUN}-a`);
    const secrets = [0, 1, 2].map(() => ({ p: randomBytes(32), a: randomBytes(32) }));
    for (let i = 0; i < secrets.length; i++) {
      await testPrisma.phoneKey.create({ data: {
        vehicleId: v.id, keyIndex: i + 1, label: `T${i}`,
        presenceSecretEnc: withKey(undefined, () => sealSecret(secrets[i].p)),
        authSecretEnc: withKey(undefined, () => sealSecret(secrets[i].a)),
      } });
    }
    const rows = () => testPrisma.phoneKey.findMany({ where: { vehicleId: v.id }, orderBy: { keyIndex: "asc" } });
    const before = await rows();
    const dry = await withKeyAsync(KEY, () => rotatePhoneKeySecrets({ apply: false }, testPrisma));
    assert.equal(dry.mode, "env");
    assert.ok(dry.needing >= 3);
    assert.equal(dry.updated, 0);
    assert.deepEqual((await rows()).map((r) => r.authSecretEnc), before.map((r) => r.authSecretEnc));   // nada gravado
    const done = await withKeyAsync(KEY, () => rotatePhoneKeySecrets({ apply: true }, testPrisma));
    assert.ok(done.updated >= 3);
    const after = await rows();
    withKey(KEY, () => {
      for (let i = 0; i < after.length; i++) {
        assert.ok(after[i].presenceSecretEnc.startsWith("e1:"));
        assert.ok(after[i].authSecretEnc.startsWith("e1:"));
        assert.deepEqual(openSecret(after[i].presenceSecretEnc), secrets[i].p);
        assert.deepEqual(openSecret(after[i].authSecretEnc), secrets[i].a);
      }
    });
    // Segunda passagem: nada para fazer (idempotente).
    const again = await withKeyAsync(KEY, () => rotatePhoneKeySecrets({ apply: true }, testPrisma));
    assert.equal(again.needing, 0);
    assert.equal(again.updated, 0);
  });

  test("KR4: sem chave própria, a recifra não muda nada (já está tudo na chave atual)", async () => {
    const r = await withKeyAsync(undefined, () => rotatePhoneKeySecrets({ apply: false }, testPrisma));
    assert.equal(r.mode, "derived");
  });
});
