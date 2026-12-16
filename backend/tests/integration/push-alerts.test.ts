/**
 * Alertas do carro também como notificação push (PA1–PA5): mesmo texto do email, canal urgente nos graves,
 * nada com o PIN de coação ativo. Sem FCM real: o envio é um duplo. Só sentrix_test (helpers.ts).
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { testPrisma, createTestUser, createTestVehicle, cleanupTestUser } from "./helpers.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { pushAlertFromEmail, type PushMessage } from "../../src/services/push/push.service.js";
import { notifyDeviceSilence } from "../../src/services/watchdog/device-silence-alert.service.js";

const RUN = "pa" + Date.now().toString(36);
const emails: string[] = [];
let userId = 0;
let vehicleId = 0;

function fakePush() {
  const sent: { userId: number; m: PushMessage }[] = [];
  return { sent, push: { sendToUser: async (uid: number, m: PushMessage) => { sent.push({ userId: uid, m }); return 1; } } };
}
const noOutbox = { enqueue: async () => ({ id: 0 }) as never };

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  const user = await createTestUser(RUN);
  emails.push(user.email);
  userId = user.id;
  vehicleId = (await createTestVehicle(user.id, RUN)).id;
});

after(async () => {
  await testPrisma.vehicleModeState.deleteMany({ where: { vehicleId } });
  for (const e of emails) await cleanupTestUser(e);
});

describe("Push dos alertas do carro", () => {
  test("PA1: o texto é o assunto do email, sem o prefixo, e leva o veículo", async () => {
    const f = fakePush();
    const n = await pushAlertFromEmail(userId, "SentriX: a ignição foi ligada - AA-00-AA", { urgent: true, vehicleId, kind: "IGNITION_ON" }, f.push, testPrisma);
    assert.equal(n, 1);
    assert.equal(f.sent[0].m.title, "Alerta SentriX");
    assert.equal(f.sent[0].m.body, "A ignição foi ligada - AA-00-AA");
    assert.equal(f.sent[0].m.urgent, true);
    assert.deepEqual(f.sent[0].m.data, { type: "VEHICLE_ALERT", kind: "IGNITION_ON", vehicleId: String(vehicleId) });
  });

  test("PA2: os informativos vão no canal normal", async () => {
    const f = fakePush();
    await pushAlertFromEmail(userId, "SentriX: o modo Oficina terminou - AA-00-AA", { urgent: false, vehicleId, kind: "MODE_EXPIRED" }, f.push, testPrisma);
    assert.equal(f.sent[0].m.title, "SentriX");
    assert.equal(f.sent[0].m.urgent, false);
  });

  test("PA3: um serviço de alerta real (comunicação perdida) envia o push ao dono", async () => {
    const f = fakePush();
    const outcome = await notifyDeviceSilence(
      { kind: "LOST", vehicleId, deviceId: 0, at: new Date(Date.now() - 3 * 3600_000) },
      { prisma: testPrisma, outbox: noOutbox, push: f.push },
    );
    assert.equal(outcome, "QUEUED");
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].userId, userId);
    assert.match(f.sent[0].m.body, /^O dispositivo deixou de comunicar/);
  });

  test("PA4: com o PIN de coação ativo não sai nenhuma notificação (o email continua)", async () => {
    await testPrisma.vehicleModeState.upsert({
      where: { vehicleId }, create: { vehicleId, duressActive: true }, update: { duressActive: true },
    });
    const f = fakePush();
    const outcome = await notifyDeviceSilence(
      { kind: "RECOVERED", vehicleId, deviceId: 0, at: new Date() },
      { prisma: testPrisma, outbox: noOutbox, push: f.push },
    );
    assert.equal(outcome, "QUEUED");
    assert.equal(f.sent.length, 0);
    await testPrisma.vehicleModeState.update({ where: { vehicleId }, data: { duressActive: false } });
  });

  test("PA5: uma falha no push nunca rebenta o alerta", async () => {
    const outcome = await notifyDeviceSilence(
      { kind: "LOST", vehicleId, deviceId: 0, at: new Date() },
      { prisma: testPrisma, outbox: noOutbox, push: { sendToUser: async () => { throw new Error("FCM em baixo"); } } },
    );
    assert.equal(outcome, "QUEUED");
  });
});
