/**
 * Regras de entrega dos alertas do carro (email, notificação ou os dois) — AD1–AD6.
 * GRAVE: email + notificação. INFO: só notificação; email só se nenhuma chegou. Roubo ativo: tudo GRAVE.
 * Só sentrix_test (helpers.ts).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, stopServer, testPrisma, createTestUser, createTestVehicle, cleanupTestUser } from "./helpers.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { deliverOwnerAlert, type AlertLevel } from "../../src/services/push/push.service.js";

const RUN = "ad" + Date.now().toString(36);
const emails: string[] = [];

async function fixture(tag: string) {
  const user = await createTestUser(`${RUN}-${tag}`);
  emails.push(user.email);
  const vehicle = await createTestVehicle(user.id, `${RUN}-${tag}`);
  return { userId: user.id, email: user.email, vehicleId: vehicle.id };
}

/** Envia um alerta com um outbox e um serviço de notificações falsos; devolve o que foi feito. */
async function send(f: { userId: number; email: string; vehicleId: number }, level: AlertLevel, pushDelivers: number) {
  const outbox: string[] = [];
  const pushes: Array<{ urgent: boolean }> = [];
  const r = await deliverOwnerAlert(
    { userId: f.userId, email: f.email, subject: "SentriX: teste - AA-00-AA", html: "<p>x</p>", level, vehicleId: f.vehicleId, kind: "TEST" },
    {
      outbox: { enqueue: async (_u, _t, to) => { outbox.push(to); } },
      push: { sendToUser: async (_u, msg) => { pushes.push({ urgent: msg.urgent }); return pushDelivers; } },
      db: testPrisma,
    },
  );
  return { r, outbox, pushes };
}

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
});
after(async () => {
  for (const e of emails) await cleanupTestUser(e);
  await stopServer();
});

describe("Regras de entrega dos alertas", () => {
  test("AD1: INFO com a notificação entregue → não envia email", async () => {
    const f = await fixture("info");
    const { r, outbox, pushes } = await send(f, "INFO", 1);
    assert.equal(outbox.length, 0);
    assert.deepEqual(pushes, [{ urgent: false }]);
    assert.deepEqual(r, { level: "INFO", emailQueued: false, pushed: 1 });
  });

  test("AD2: INFO sem aparelhos com notificações → envia o email", async () => {
    const f = await fixture("semapp");
    const { r, outbox } = await send(f, "INFO", 0);
    assert.deepEqual(outbox, [f.email]);
    assert.equal(r.emailQueued, true);
  });

  test("AD3: GRAVE → email e notificação urgente", async () => {
    const f = await fixture("grave");
    const { r, outbox, pushes } = await send(f, "GRAVE", 2);
    assert.deepEqual(outbox, [f.email]);
    assert.deepEqual(pushes, [{ urgent: true }]);
    assert.deepEqual(r, { level: "GRAVE", emailQueued: true, pushed: 2 });
  });

  test("AD4: com roubo declarado, um INFO passa a GRAVE", async () => {
    const f = await fixture("roubo");
    await testPrisma.vehicleEvent.create({ data: { vehicleId: f.vehicleId, type: "THEFT_BUTTON", source: "USER", occurredAt: new Date() } });
    const { r, outbox, pushes } = await send(f, "INFO", 1);
    assert.equal(r.level, "GRAVE");
    assert.deepEqual(outbox, [f.email]);
    assert.deepEqual(pushes, [{ urgent: true }]);
  });

  test("AD5: roubo terminado → volta a INFO", async () => {
    const f = await fixture("roubofim");
    await testPrisma.vehicleEvent.create({ data: { vehicleId: f.vehicleId, type: "THEFT_BUTTON", source: "USER", occurredAt: new Date() } });
    await testPrisma.vehicleEvent.create({ data: { vehicleId: f.vehicleId, type: "THEFT_CLEARED", source: "USER", occurredAt: new Date() } });
    const { r, outbox } = await send(f, "INFO", 1);
    assert.equal(r.level, "INFO");
    assert.equal(outbox.length, 0);
  });

  test("AD6: PIN de coação ativo → nenhuma notificação; o INFO segue por email", async () => {
    const f = await fixture("coacao");
    await testPrisma.vehicleModeState.create({ data: { vehicleId: f.vehicleId, duressActive: true } });
    const { r, outbox, pushes } = await send(f, "INFO", 1);
    assert.equal(pushes.length, 0);
    assert.deepEqual(outbox, [f.email]);
    assert.equal(r.pushed, 0);
  });
});
