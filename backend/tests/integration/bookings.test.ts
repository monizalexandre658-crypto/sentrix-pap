// F7 — marcação online da instalação (pagamento na instalação): o cliente pede uma vaga; a administração confirma
// (cria a tarefa com o dispositivo e o técnico) ou recusa. Só sentrix_test; os emails ficam na fila (sem envio).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  authHeader, cleanupAuditLogs, cleanupTestDevice, cleanupTestUser, createActiveTestUser, createUnassociatedDevice,
  httpRequest, startServer, stopServer, testPrisma,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import { getRedis } from "../../src/lib/redis.js";
import { candidateSlots, lisbonTime } from "../../src/services/bookings/bookings.service.js";

const STAMP = Date.now();
const TS = String(STAMP).slice(-8);
const PIN = "482910";
const PASSWORD = "Marca-Teste-1!";
type Json = Record<string, any>;
const ids: Json = { users: [] as number[], emails: [] as string[] };

const get = (path: string, token?: string) => httpRequest({ method: "GET", path, headers: token ? authHeader(token) : {} });
const post = (path: string, token: string, body: Json = {}) => httpRequest({ method: "POST", path, headers: authHeader(token), body });

async function makeUser(name: string, role: "USER" | "INSTALLER" | "ADMIN" = "USER") {
  const created = await createActiveTestUser(`bk-${name}-${STAMP}`, PIN);
  ids.users.push(created.id);
  ids.emails.push(created.email);
  const { default: bcrypt } = await import("bcrypt");
  await testPrisma.user.update({ where: { id: created.id }, data: { role, passwordHash: await bcrypt.hash(PASSWORD, 4) } });
  if (role === "USER") return { id: created.id, email: created.email, token: generateToken(created.id) };
  const keys = [...(await getRedis().keys(`${redisNamespace()}:admin_login:*`)), ...(await getRedis().keys(`${redisNamespace()}:installer_login:*`))];
  if (keys.length) await getRedis().del(...keys);
  const res = await httpRequest({ method: "POST", path: role === "ADMIN" ? "/api/admin/auth/login" : "/api/installer/auth/login", body: { email: created.email, password: PASSWORD } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { id: created.id, email: created.email, token: (res.body as Json).token as string, appToken: generateToken(created.id) };
}

const order = (slotStart: string, extra: Json = {}) => ({
  slotStart, plate: "aa-11-bb", brand: "Seat", model: "Ibiza", address: "Praceta de São Lázaro 9", postalCode: "2000-230",
  locality: "Santarém", phone: "+351 912 345 678", notes: "Portão verde.", ...extra,
});

async function firstSlots(token: string): Promise<string[]> {
  const r = await get("/api/bookings/slots", token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return ((r.body as Json).days as Json[]).flatMap((d) => (d.slots as Json[]).map((s) => s.start as string));
}

before(async () => {
  if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
  await startServer();
  ids.ana = await makeUser("ana");
  ids.bea = await makeUser("bea");
  ids.admin = await makeUser("admin", "ADMIN");
  ids.tech = await makeUser("tech", "INSTALLER");
  await testPrisma.user.update({ where: { id: ids.tech.id }, data: { name: "Rui Gonçalves Teste" } });
  await testPrisma.staffPhoto.create({ data: { userId: ids.tech.id, mime: "image/jpeg", data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]) } });
  ids.serial = `SX-BK-${TS}`;
  await createUnassociatedDevice(ids.serial);
  // A tabela de preços é uma só para toda a base: guarda-se a que lá estava e repõe-se no fim.
  ids.pricesBefore = await testPrisma.priceTable.findUnique({ where: { id: 1 } });
  await testPrisma.priceTable.deleteMany({});
});

after(async () => {
  const orders = (await testPrisma.order.findMany({ where: { customerUserId: { in: ids.users } }, select: { id: true } })).map((o) => o.id);
  await testPrisma.signedDocument.deleteMany({ where: { orderId: { in: orders } } });
  await testPrisma.order.deleteMany({ where: { id: { in: orders } } });
  await testPrisma.priceTable.deleteMany({});
  if (ids.pricesBefore) await testPrisma.priceTable.create({ data: ids.pricesBefore });
  await testPrisma.installationBooking.deleteMany({ where: { userId: { in: ids.users } } });
  const device = await testPrisma.device.findUnique({ where: { serial: ids.serial } });
  if (device) await testPrisma.installation.deleteMany({ where: { deviceId: device.id } });
  await cleanupTestDevice(ids.serial).catch(() => {});
  await cleanupAuditLogs({ userIds: ids.users });
  for (const email of ids.emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("F7: vagas (hora de Lisboa, dias úteis)", () => {
  test("B00: intervalos só de segunda a sexta, a partir de daqui a 2 dias, com a mudança de hora", () => {
    // Inverno (UTC+0) e verão (UTC+1).
    assert.equal(lisbonTime(2026, 12, 3, 9).toISOString(), "2026-12-03T09:00:00.000Z");
    assert.equal(lisbonTime(2027, 7, 1, 9).toISOString(), "2027-07-01T08:00:00.000Z");
    const slots = candidateSlots(new Date("2026-12-01T10:00:00Z")); // terça
    assert.equal(slots[0].day, "2026-12-03");
    assert.equal(slots[0].start.toISOString(), "2026-12-03T09:00:00.000Z");
    assert.ok(!slots.some((s) => s.day === "2026-12-05" || s.day === "2026-12-06"), "sem sábado nem domingo");
    assert.equal(slots.filter((s) => s.day === "2026-12-03").length, 4);
  });

  test("B01: só com sessão; devolve dias com vagas", async () => {
    assert.equal((await get("/api/bookings/slots")).status, 401);
    const starts = await firstSlots(ids.ana.token);
    assert.ok(starts.length > 0, "há técnicos ativos na base de teste, logo há vagas");
    for (const s of starts) assert.ok(new Date(s).getTime() > Date.now() + 24 * 3_600_000);
  });
});

describe("F7: o cliente pede, acompanha e cancela", () => {
  test("B02: pedido validado; vaga inventada é recusada; pedido certo fica registado, auditado e com email", async () => {
    const [slot] = await firstSlots(ids.ana.token);
    ids.slot = slot;
    assert.equal((await post("/api/bookings", ids.ana.token, order(slot, { postalCode: "2000" }))).status, 400);
    assert.equal((await post("/api/bookings", ids.ana.token, order(slot, { phone: "abc" }))).status, 400);
    const bad = await post("/api/bookings", ids.ana.token, order(new Date(new Date(slot).getTime() + 30 * 60_000).toISOString()));
    assert.equal(bad.status, 400);
    assert.equal((bad.body as Json).code, "SLOT_INVALID");
    const r = await post("/api/bookings", ids.ana.token, order(slot));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match((r.body as Json).number, /^MAR-\d{4}-\d{6}$/);
    ids.b1 = (r.body as Json).id;
    const row = await testPrisma.installationBooking.findUniqueOrThrow({ where: { id: ids.b1 } });
    assert.equal(row.plate, "AA-11-BB");
    assert.equal(row.status, "REQUESTED");
    assert.equal(row.paymentMethod, "ON_INSTALLATION");
    assert.ok(await testPrisma.auditLog.findFirst({ where: { action: "BOOKING_REQUESTED", userId: ids.ana.id } }));
    const mail = await testPrisma.outboxEmail.findFirst({ where: { userId: ids.ana.id, subject: { contains: row.number } } });
    assert.ok(mail, "email de pedido recebido na fila");
  });

  test("B03: lista do cliente; contas da equipa não marcam; outro cliente não mexe no pedido", async () => {
    const list = ((await get("/api/bookings", ids.ana.token)).body as Json).bookings as Json[];
    assert.equal(list[0].id, ids.b1);
    assert.equal(list[0].status, "REQUESTED");
    assert.equal(list[0].installation, null);
    const staff = await post("/api/bookings", ids.tech.appToken, order(ids.slot));
    assert.equal(staff.status, 403);
    assert.equal((await post(`/api/bookings/${ids.b1}/cancel`, ids.bea.token)).status, 404);
    assert.equal((((await get("/api/bookings", ids.bea.token)).body as Json).bookings as Json[]).length, 0);
  });

  test("B04: sem vaga (todos os técnicos ocupados ou com pedidos) o intervalo desaparece e é recusado", async () => {
    const starts = await firstSlots(ids.bea.token);
    const target = starts[starts.length - 1];
    const installers = await testPrisma.user.count({ where: { role: "INSTALLER", suspendedAt: null } });
    const start = new Date(target);
    await testPrisma.installationBooking.createMany({
      data: Array.from({ length: installers }, (_, i) => ({
        number: `MAR-T-${TS}-${i}`, userId: ids.bea.id, slotStart: start, slotEnd: new Date(start.getTime() + 2 * 3_600_000),
        plate: "ZZ-00-ZZ", brand: "Fiat", model: "Panda", address: "Rua de Teste 1", postalCode: "1000-001", locality: "Lisboa", phone: "912345678",
      })),
    });
    try {
      assert.ok(!(await firstSlots(ids.ana.token)).includes(target));
      const full = await post("/api/bookings", ids.ana.token, order(target));
      assert.equal(full.status, 409);
      assert.equal((full.body as Json).code, "SLOT_FULL");
      // Já com 3 pedidos por confirmar, a Bea não pode fazer mais.
      const more = await post("/api/bookings", ids.bea.token, order(ids.slot));
      assert.equal(more.status, installers >= 3 ? 409 : 201);
    } finally {
      await testPrisma.installationBooking.deleteMany({ where: { userId: ids.bea.id } });
    }
  });

  test("B05: o cliente cancela enquanto está por confirmar; depois já não", async () => {
    const r = await post("/api/bookings", ids.ana.token, order(ids.slot, { notes: undefined }));
    assert.equal(r.status, 201);
    const id = (r.body as Json).id;
    assert.equal((await post(`/api/bookings/${id}/cancel`, ids.ana.token)).status, 200);
    assert.equal((await testPrisma.installationBooking.findUniqueOrThrow({ where: { id } })).status, "CANCELLED");
    assert.equal((await post(`/api/bookings/${id}/cancel`, ids.ana.token)).status, 409);
  });
});

describe("F7: a administração confirma ou recusa", () => {
  test("B06: só a administração vê os pedidos", async () => {
    assert.equal((await get("/api/admin/bookings", ids.ana.token)).status, 401);
    assert.equal((await get("/api/admin/bookings", ids.tech.token)).status, 401, "o token do instalador não serve na administração");
    const r = (await get("/api/admin/bookings", ids.admin.token)).body as Json;
    const mine = (r.items as Json[]).find((b) => b.id === ids.b1);
    assert.ok(mine);
    assert.equal(mine.customerEmail, ids.ana.email);
    assert.equal(mine.notes, "Portão verde.");
    assert.ok(r.pending >= 1);
  });

  test("B07: confirmar com dados errados não muda nada (tudo ou nada)", async () => {
    assert.equal((await post(`/api/admin/bookings/${ids.b1}/confirm`, ids.admin.token, { serial: "x", installerId: ids.tech.id })).status, 400);
    const missing = await post(`/api/admin/bookings/${ids.b1}/confirm`, ids.admin.token, { serial: "SX-NAOEXISTE-01", installerId: ids.tech.id });
    assert.equal(missing.status, 404);
    assert.equal((await testPrisma.installationBooking.findUniqueOrThrow({ where: { id: ids.b1 } })).status, "REQUESTED");
  });

  test("B07b: sem preços definidos não confirma (e não fica tarefa); só a administração os define", async () => {
    const body = { serial: ids.serial, installerId: ids.tech.id };
    const r = await post(`/api/admin/bookings/${ids.b1}/confirm`, ids.admin.token, body);
    assert.equal(r.status, 409);
    assert.equal((r.body as Json).code, "PRICES_MISSING");
    assert.equal((await testPrisma.installationBooking.findUniqueOrThrow({ where: { id: ids.b1 } })).status, "REQUESTED");
    assert.equal(await testPrisma.installation.count({ where: { device: { serial: ids.serial } } }), 0, "tudo ou nada");
    const put = (token: string, b: Json) => httpRequest({ method: "PUT", path: "/api/admin/prices", headers: authHeader(token), body: b });
    assert.equal((await put(ids.tech.token, { deviceCents: 100, installationCents: 100 })).status, 401);
    assert.equal((await put(ids.admin.token, { deviceCents: 0, installationCents: 100 })).status, 400);
    assert.equal((await put(ids.admin.token, { deviceCents: 12000, installationCents: 3000 })).status, 200);
    assert.deepEqual(((await get("/api/bookings/slots", ids.ana.token)).body as Json).prices, { deviceCents: 12000, installationCents: 3000, annualCents: null });
  });

  test("B08: confirmar cria a tarefa do técnico com os dados do pedido; o cliente vê o técnico e a foto", async () => {
    const r = await post(`/api/admin/bookings/${ids.b1}/confirm`, ids.admin.token, { serial: ids.serial.toLowerCase(), installerId: ids.tech.id, taskNotes: "Levar fita isoladora." });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const inst = await testPrisma.installation.findUniqueOrThrow({ where: { id: (r.body as Json).installationId } });
    assert.equal(inst.status, "ASSIGNED");
    assert.equal(inst.customerUserId, ids.ana.id);
    assert.equal(inst.installerId, ids.tech.id);
    assert.equal(inst.address, "Praceta de São Lázaro 9");
    assert.equal(inst.scheduledStart?.toISOString(), new Date(ids.slot).toISOString());
    assert.ok(inst.taskNotes?.includes("Portão verde.") && inst.taskNotes.includes("pagamento na instalação"));
    const booking = await testPrisma.installationBooking.findUniqueOrThrow({ where: { id: ids.b1 } });
    assert.equal(booking.status, "CONFIRMED");
    assert.equal(booking.installationId, inst.id);
    const ord = await testPrisma.order.findUniqueOrThrow({ where: { installationId: inst.id } });
    ids.order = ord.id; ids.inst = inst.id;
    assert.match(ord.number, /^ENC-\d{4}-\d{6}$/);
    assert.equal(ord.totalCents, 15000);
    assert.equal(ord.paidAt, null);
    assert.deepEqual(ord.deviceSerials, [ids.serial]);
    assert.equal(await testPrisma.signedDocument.count({ where: { orderId: ord.id } }), 0, "sem comprovativo antes de paga");
    // Emails: técnico (tarefa) e cliente (marcada, com o técnico).
    assert.ok(await testPrisma.outboxEmail.findFirst({ where: { userId: ids.ana.id, subject: { startsWith: "Instalação SentriX marcada" } } }));
    const view = (((await get("/api/bookings", ids.ana.token)).body as Json).bookings as Json[]).find((b) => b.id === ids.b1)!;
    assert.equal(view.status, "CONFIRMED");
    assert.equal(view.installation.number, inst.number);
    assert.equal(view.installation.technicianFirstName, "Rui");
    assert.equal(view.installation.technicianHasPhoto, true);
    const base = await startServer();
    const photo = (t: string) => fetch(`${base}/api/bookings/${ids.b1}/technician-photo`, { headers: { Authorization: `Bearer ${t}` } });
    assert.equal((await photo(ids.ana.token)).status, 200);
    assert.equal((await photo(ids.bea.token)).status, 404);
    // Já tratado: não se confirma de novo, nem se recusa, nem o cliente cancela.
    assert.equal((await post(`/api/admin/bookings/${ids.b1}/confirm`, ids.admin.token, { serial: ids.serial, installerId: ids.tech.id })).status, 409);
    assert.equal((await post(`/api/admin/bookings/${ids.b1}/decline`, ids.admin.token, { reason: "Teste." })).status, 409);
    assert.equal((await post(`/api/bookings/${ids.b1}/cancel`, ids.ana.token)).status, 409);
  });

  test("B09: recusar pede motivo, avisa o cliente e mostra-lhe o motivo", async () => {
    const r = await post("/api/bookings", ids.ana.token, order(ids.slot));
    const id = (r.body as Json).id;
    assert.equal((await post(`/api/admin/bookings/${id}/decline`, ids.admin.token, {})).status, 400);
    assert.equal((await post(`/api/admin/bookings/${id}/decline`, ids.admin.token, { reason: "Sem técnico nessa zona nesse dia." })).status, 200);
    const view = (((await get("/api/bookings", ids.ana.token)).body as Json).bookings as Json[]).find((b) => b.id === id)!;
    assert.equal(view.status, "DECLINED");
    assert.equal(view.declineReason, "Sem técnico nessa zona nesse dia.");
    assert.ok(await testPrisma.outboxEmail.findFirst({ where: { userId: ids.ana.id, subject: { contains: "não foi possível marcar" } } }));
    assert.ok(await testPrisma.auditLog.findFirst({ where: { action: "BOOKING_DECLINED", userId: ids.admin.id } }));
  });

  test("B10: o cliente elimina da sua lista só pedidos terminados; o registo fica para a administração", async () => {
    const base = await startServer();
    const remove = (id: number, t: string) => fetch(`${base}/api/bookings/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${t}` } });
    const listIds = async () => (((await get("/api/bookings", ids.ana.token)).body as Json).bookings as Json[]).map((b) => b.id as number);
    // Confirmado com a instalação ainda aberta: não.
    assert.equal((await remove(ids.b1, ids.ana.token)).status, 409);
    // Por confirmar: não (cancela-se primeiro); depois de cancelado: sim.
    const open = ((await post("/api/bookings", ids.ana.token, order(ids.slot))).body as Json).id as number;
    const view = (((await get("/api/bookings", ids.ana.token)).body as Json).bookings as Json[]).find((b) => b.id === open)!;
    assert.equal(view.canRemove, false);
    assert.equal((await remove(open, ids.ana.token)).status, 409);
    assert.equal((await post(`/api/bookings/${open}/cancel`, ids.ana.token)).status, 200);
    // Outra pessoa não elimina o pedido da Ana.
    assert.equal((await remove(open, ids.bea.token)).status, 404);
    assert.equal((await remove(open, ids.ana.token)).status, 200);
    assert.equal((await remove(open, ids.ana.token)).status, 200, "eliminar de novo não dá erro");
    assert.ok(!(await listIds()).includes(open));
    const row = await testPrisma.installationBooking.findUniqueOrThrow({ where: { id: open } });
    assert.ok(row.hiddenByCustomerAt, "fica guardado, só escondido ao cliente");
    assert.ok(await testPrisma.auditLog.findFirst({ where: { action: "BOOKING_REMOVED_BY_CUSTOMER", userId: ids.ana.id } }));
    // A administração continua a vê-lo nos cancelados.
    const admin = (await get("/api/admin/bookings?status=CANCELLED", ids.admin.token)).body as Json;
    assert.ok((admin.items as Json[]).some((b) => b.id === open));
  });
});

describe("F7: encomenda da marcação e pagamento", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const SIGN = { signerName: "Ana Teste", signature: `data:image/png;base64,${PNG}` };
  const proof = async (token: string, body: Buffer, type = "application/pdf", method = "") => {
    const base = await startServer();
    return fetch(`${base}/api/bookings/${ids.b1}/payment-proof${method ? `?method=${encodeURIComponent(method)}` : ""}`, {
      method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": type }, body: new Uint8Array(body),
    });
  };
  const mine = async () => (((await get("/api/bookings", ids.ana.token)).body as Json).bookings as Json[]).find((b) => b.id === ids.b1)!;

  test("P01: cancelar a instalação cancela a encomenda por pagar; reativar repõe-na", async () => {
    const { bookingOrders } = await import("../../src/services/admin/booking-orders.service.js");
    await testPrisma.$transaction((tx) => bookingOrders.cancelWithInstallation(tx as any, ids.inst, new Date()));
    assert.ok((await testPrisma.order.findUniqueOrThrow({ where: { id: ids.order } })).cancelledAt);
    assert.equal((await post(`/api/admin/orders/${ids.order}/payment`, ids.admin.token, { paymentMethod: "MB WAY" })).status, 409, "cancelada não se paga");
    await testPrisma.$transaction((tx) => bookingOrders.reactivateWithInstallation(tx as any, ids.inst));
    assert.equal((await testPrisma.order.findUniqueOrThrow({ where: { id: ids.order } })).cancelledAt, null);
  });

  test("P02: concluir pede o meio de pagamento; o técnico não dá a encomenda como paga", async () => {
    await testPrisma.installation.update({ where: { id: ids.inst }, data: { status: "IN_PROGRESS", testPassed: true, testAt: new Date(), mountLocation: "Tablier" } });
    const none = await post(`/api/installer/installations/${ids.inst}/complete`, ids.tech.token, SIGN);
    assert.equal(none.status, 400);
    assert.equal((none.body as Json).code, "PAYMENT_REQUIRED");
    assert.equal((await testPrisma.installation.findUniqueOrThrow({ where: { id: ids.inst } })).status, "IN_PROGRESS", "não fica a meio");
    assert.equal((await post(`/api/installer/installations/${ids.inst}/complete`, ids.tech.token, { ...SIGN, paymentMethod: "Numerário" })).status, 400);
    assert.equal((await post(`/api/installer/installations/${ids.inst}/complete`, ids.tech.token, { ...SIGN, paymentMethod: "MB WAY" })).status, 200);
    const o = await testPrisma.order.findUniqueOrThrow({ where: { id: ids.order } });
    assert.equal(o.paymentMethod, "MB WAY");
    assert.equal(o.paymentRecordedByName, "Rui Gonçalves Teste");
    assert.equal(o.paidAt, null);
    assert.equal((await post(`/api/admin/orders/${ids.order}/payment`, ids.tech.token)).status, 401);
    assert.equal((await mine()).canRemove, false, "por pagar: ainda precisa de enviar o comprovativo");
  });

  test("P02b: encomenda cancelada com motivo não volta ao reativar a instalação; eliminar só canceladas e sem fatura", async () => {
    const del = (id: number, t: string) => httpRequest({ method: "DELETE", path: `/api/admin/orders/${id}`, headers: authHeader(t) });
    const made = await post("/api/admin/orders", ids.admin.token, {
      customerEmail: ids.ana.email, items: [{ description: "Dispositivo SentriX", quantity: 1, unitCents: 100 }], paymentMethod: "Multibanco", paid: false,
    });
    assert.equal(made.status, 201, "Multibanco é aceite");
    const id = (made.body as Json).id as number;
    assert.equal((await del(id, ids.admin.token)).status, 409, "ativa não se elimina");
    assert.equal((await post(`/api/admin/orders/${id}/cancel`, ids.tech.token, { reason: "Teste" })).status, 401);
    assert.equal((await post(`/api/admin/orders/${id}/cancel`, ids.admin.token, {})).status, 400, "pede motivo");
    assert.equal((await post(`/api/admin/orders/${id}/cancel`, ids.admin.token, { reason: "Cliente desistiu" })).status, 200);
    assert.equal((await post(`/api/admin/orders/${id}/cancel`, ids.admin.token, { reason: "Outra vez" })).status, 409);
    const o = ((await get(`/api/admin/orders/${id}`, ids.admin.token)).body as Json).order;
    assert.equal(o.cancelReason, "Cliente desistiu");
    assert.ok((await testPrisma.signedDocument.findFirstOrThrow({ where: { orderId: id } })).revokedAt, "o comprovativo deixa de valer");
    await testPrisma.order.update({ where: { id }, data: { invoiceReference: "FT 1/1" } });
    assert.equal((await del(id, ids.admin.token)).status, 409, "com fatura fica");
    await testPrisma.order.update({ where: { id }, data: { invoiceReference: null } });
    assert.equal((await del(id, ids.admin.token)).status, 200);
    assert.equal((await get(`/api/admin/orders/${id}`, ids.admin.token)).status, 404);
    assert.ok(await testPrisma.order.findUnique({ where: { id } }), "o registo fica");
    // Da marcação: com a instalação aberta cancela-se a instalação; depois de concluída, cancela-se a encomenda.
    await testPrisma.installation.update({ where: { id: ids.inst }, data: { status: "IN_PROGRESS" } });
    const open = await post(`/api/admin/orders/${ids.order}/cancel`, ids.admin.token, { reason: "Teste" });
    assert.equal((open.body as Json).code, "INSTALLATION_OPEN");
    await testPrisma.installation.update({ where: { id: ids.inst }, data: { status: "COMPLETED" } });
    assert.equal((await post(`/api/admin/orders/${ids.order}/cancel`, ids.admin.token, { reason: "Teste" })).status, 200);
    const { bookingOrders } = await import("../../src/services/admin/booking-orders.service.js");
    await testPrisma.$transaction((tx) => bookingOrders.reactivateWithInstallation(tx as any, ids.inst));
    assert.ok((await testPrisma.order.findUniqueOrThrow({ where: { id: ids.order } })).cancelledAt);
    await testPrisma.order.update({ where: { id: ids.order }, data: { cancelledAt: null, cancelReason: null, cancelledByName: null } });
  });

  test("P03: o cliente envia o comprovativo (só o seu; só imagem ou PDF); só a administração o vê", async () => {
    const pdf = Buffer.from("%PDF-1.4 comprovativo de teste");
    assert.equal((await proof(ids.bea.token, pdf)).status, 404);
    assert.equal((await proof(ids.ana.token, Buffer.from("<html>nada</html>"))).status, 400, "o tipo declarado não chega");
    assert.equal((await proof(ids.ana.token, Buffer.from("texto"), "text/html")).status, 400);
    assert.equal((await proof(ids.ana.token, Buffer.alloc(6 * 1024 * 1024, 1))).status, 413);
    assert.equal((await proof(ids.ana.token, Buffer.from(PNG, "base64"), "image/png")).status, 200);
    assert.equal((await proof(ids.ana.token, pdf)).status, 200, "pode substituir enquanto não está paga");
    assert.ok((await mine()).order.proofUploadedAt);
    const base = await startServer();
    const read = (t: string) => fetch(`${base}/api/admin/orders/${ids.order}/payment-proof`, { headers: { Authorization: `Bearer ${t}` } });
    assert.equal((await read(ids.ana.token)).status, 401);
    const file = await read(ids.admin.token);
    assert.equal(file.headers.get("content-type"), "application/pdf");
    assert.equal(Buffer.from(await file.arrayBuffer()).toString(), pdf.toString());
    const d = ((await get(`/api/admin/orders/${ids.order}`, ids.admin.token)).body as Json).order;
    assert.equal(d.proof.mime, "application/pdf");
  });

  test("P04: a administração confirma: paga, comprovativo assinado e email; depois já não muda", async () => {
    const r = await post(`/api/admin/orders/${ids.order}/payment`, ids.admin.token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match((r.body as Json).receipt.number, /^CMP-/);
    assert.equal((r.body as Json).email, "QUEUED");
    const doc = await testPrisma.signedDocument.findFirstOrThrow({ where: { orderId: ids.order } });
    assert.equal((doc.payload as Json).paymentMethod, "MB WAY");
    assert.ok((doc.payload as Json).paidAt);
    assert.equal((await post(`/api/admin/orders/${ids.order}/payment`, ids.admin.token)).status, 409);
    assert.equal((await post(`/api/admin/orders/${ids.order}/cancel`, ids.admin.token, { reason: "Teste" })).status, 409, "paga não se cancela");
    assert.equal((await proof(ids.ana.token, Buffer.from("%PDF-1.4 outro"))).status, 409);
    assert.equal(await testPrisma.signedDocument.count({ where: { orderId: ids.order } }), 1, "um só comprovativo");
    const b = await mine();
    assert.ok(b.order.paidAt);
    assert.equal(b.canRemove, true);
  });

  test("P05: o preço que o cliente viu é o que fica no pedido; se mudou, avisa antes de pedir", async () => {
    const old = await post("/api/bookings", ids.ana.token, order(ids.slot, { totalCents: 14000 }));
    assert.equal(old.status, 409);
    assert.equal((old.body as Json).code, "PRICE_CHANGED");
    const ok = await post("/api/bookings", ids.ana.token, order(ids.slot, { totalCents: 15000 }));
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    await httpRequest({ method: "PUT", path: "/api/admin/prices", headers: authHeader(ids.admin.token), body: { deviceCents: 20000, installationCents: 5000 } });
    const b = (((await get("/api/bookings", ids.ana.token)).body as Json).bookings as Json[]).find((x) => x.id === (ok.body as Json).id)!;
    assert.equal(b.quotedCents, 15000);
  });
});

describe("Dados de pagamento (IBAN e MB WAY)", () => {
  // IBAN de exemplo da documentação (não é uma conta real).
  const IBAN = "PT50 0002 0123 1234 5678 9015 4";
  const put = (token: string, body: Json) => httpRequest({ method: "PUT", path: "/api/admin/payment-details", headers: authHeader(token), body });

  test("D01: só a administração e com PIN; IBAN e número validados; na auditoria só os últimos dígitos", async () => {
    const ok = { iban: IBAN, ibanHolder: "SentriX Teste", mbwayPhone: "912 345 678", pin: PIN };
    assert.equal((await put(ids.tech.token, ok)).status, 401);
    assert.equal((await put(ids.ana.token, ok)).status, 401);
    assert.equal((await put(ids.admin.token, { ...ok, pin: undefined })).status, 403);
    assert.equal((await put(ids.admin.token, { ...ok, iban: "PT50 0002 0123 1234 5678 9015 5" })).status, 400, "um dígito trocado");
    assert.equal((await put(ids.admin.token, { ...ok, ibanHolder: "" })).status, 400);
    assert.equal((await put(ids.admin.token, { ...ok, mbwayPhone: "212345678" })).status, 400);
    assert.equal((await put(ids.admin.token, ok)).status, 200);
    const log = await testPrisma.auditLog.findFirstOrThrow({ where: { action: "PAYMENT_DETAILS_UPDATED", userId: ids.admin.id }, orderBy: { id: "desc" } });
    assert.equal((log.metadata as Json).iban, "…0154");
    assert.ok(!JSON.stringify(log.metadata).includes("12345678"));
  });

  test("D02: o cliente com sessão vê-os; mudar os preços não os apaga", async () => {
    assert.equal((await get("/api/payment-details")).status, 401);
    await httpRequest({ method: "PUT", path: "/api/admin/prices", headers: authHeader(ids.admin.token), body: { deviceCents: 19900, installationCents: 8000 } });
    assert.deepEqual(((await get("/api/payment-details", ids.ana.token)).body as Json).details, { iban: IBAN.replace(/ /g, ""), ibanHolder: "SentriX Teste", mbwayPhone: "912345678" });
    assert.equal((await put(ids.admin.token, { pin: PIN })).status, 200, "dá para os retirar");
    assert.equal(((await get("/api/payment-details", ids.ana.token)).body as Json).details, null);
  });
});

describe("Anuidade: 1.º ano incluído, renovação e limites", () => {
  const DAY = 86_400_000;
  const sub = () => testPrisma.subscription.findUniqueOrThrow({ where: { vehicleId: ids.car } });
  const run = async () => (await import("../../src/services/subscription/subscription.service.js")).subscriptions;
  // Só conta o que é desta subscrição: a base de teste pode ter outras.
  const orders = () => testPrisma.order.findMany({ where: { subscription: { vehicleId: ids.car } }, orderBy: { id: "asc" } });
  const mails = () => testPrisma.outboxEmail.count({ where: { userId: ids.ana.id, subject: { startsWith: "Renovação da anuidade" } } });
  const history = () => get(`/api/vehicles/${ids.car}/location/history?from=${encodeURIComponent(new Date(Date.now() - DAY).toISOString())}&to=${encodeURIComponent(new Date().toISOString())}`, ids.ana.token);

  after(async () => {
    const list = (await orders()).map((o) => o.id);
    await testPrisma.signedDocument.deleteMany({ where: { orderId: { in: list } } });
    await testPrisma.order.deleteMany({ where: { id: { in: list } } });
    await testPrisma.installationBooking.deleteMany({ where: { userId: ids.ana.id } });
    await testPrisma.vehicle.deleteMany({ where: { id: ids.car } });
  });

  test("S01: só há anuidade para quem a viu; se mudou, avisa antes de pedir", async () => {
    await testPrisma.installationBooking.deleteMany({ where: { userId: ids.ana.id, status: "REQUESTED" } });
    const r = await httpRequest({ method: "PUT", path: "/api/admin/prices", headers: authHeader(ids.admin.token), body: { deviceCents: 19900, installationCents: 8000, annualCents: 4990 } });
    assert.equal(r.status, 200);
    assert.equal((await post("/api/bookings", ids.ana.token, order(ids.slot, { totalCents: 27900, annualCents: 100 }))).status, 409);
    const old = await post("/api/bookings", ids.ana.token, order(ids.slot));
    assert.equal((await testPrisma.installationBooking.findUniqueOrThrow({ where: { id: (old.body as Json).id } })).quotedAnnualCents, null, "app antiga não a aceita pelo cliente");
    const ok = await post("/api/bookings", ids.ana.token, order(ids.slot, { totalCents: 27900, annualCents: 4990 }));
    ids.subBooking = (ok.body as Json).id;
    assert.equal((await testPrisma.installationBooking.findUniqueOrThrow({ where: { id: ids.subBooking } })).quotedAnnualCents, 4990);
    const mail = await testPrisma.outboxEmail.findFirstOrThrow({ where: { userId: ids.ana.id, subject: { startsWith: "Pedido de instalação" } }, orderBy: { id: "desc" } });
    assert.match(mail.htmlBody, /49,90/);
  });

  test("S02: começa com 1 ano quando a instalação é confirmada; outra instalação junta outro ano", async () => {
    const car = await testPrisma.vehicle.create({ data: { brand: "Seat", model: "Ibiza", plate: `SB${TS}`.slice(0, 10), userId: ids.ana.id } });
    ids.car = car.id;
    const s = await run();
    const at = new Date("2026-01-10T10:00:00Z");
    assert.equal(await testPrisma.$transaction((tx) => s.startWithInstallation(tx as any, car.id, ids.inst, at)), null, "marcação sem anuidade: sem subscrição");
    await testPrisma.installationBooking.update({ where: { id: ids.b1 }, data: { installationId: null } });
    await testPrisma.installationBooking.update({ where: { id: ids.subBooking }, data: { status: "CONFIRMED", installationId: ids.inst } });
    await testPrisma.$transaction((tx) => s.startWithInstallation(tx as any, car.id, ids.inst, at));
    assert.equal((await sub()).paidUntil.toISOString(), "2027-01-10T10:00:00.000Z");
    await testPrisma.$transaction((tx) => s.startWithInstallation(tx as any, car.id, ids.inst, new Date("2026-06-01T10:00:00Z")));
    assert.equal((await sub()).paidUntil.toISOString(), "2028-01-10T10:00:00.000Z");
  });

  test("S03: 30 dias antes cria uma só renovação e avisa uma vez por etapa", async () => {
    const s = await run();
    await testPrisma.subscription.update({ where: { vehicleId: ids.car }, data: { paidUntil: new Date(Date.now() + 40 * DAY), reminderStage: 0 } });
    await s.processDue();
    assert.equal((await orders()).length, 0);
    await testPrisma.subscription.update({ where: { vehicleId: ids.car }, data: { paidUntil: new Date(Date.now() + 29 * DAY) } });
    await Promise.all([s.processDue(), s.processDue()]);
    await s.processDue();
    const list = await orders();
    assert.equal(list.length, 1);
    assert.equal(list[0].totalCents, 4990);
    assert.equal(await mails(), 1);
    await testPrisma.subscription.update({ where: { vehicleId: ids.car }, data: { paidUntil: new Date(Date.now() - DAY) } });
    await s.processDue();
    assert.equal((await orders()).length, 1, "a mesma encomenda");
    assert.equal(await mails(), 2, "salta etapas passadas, não manda tudo de uma vez");
    const mine = ((await get(`/api/subscriptions/${ids.car}`, ids.ana.token)).body as Json).subscription;
    assert.equal(mine.state, "GRACE");
    assert.equal(mine.order.number, list[0].number);
    assert.equal(((await get(`/api/subscriptions/${ids.car}`, ids.bea.token)).body as Json).subscription, null);
    assert.equal((await history()).status, 200, "na tolerância não limita nada");
  });

  test("S04: depois da tolerância limita só histórico e relatórios novos; com suspeita de roubo abre", async () => {
    await testPrisma.subscription.update({ where: { vehicleId: ids.car }, data: { paidUntil: new Date(Date.now() - 31 * DAY) } });
    const h = await history();
    assert.equal(h.status, 402);
    assert.equal((h.body as Json).code, "SUBSCRIPTION_LIMITED");
    const report = { from: new Date(Date.now() - DAY).toISOString(), to: new Date().toISOString() };
    assert.equal((await post(`/api/vehicles/${ids.car}/reports`, ids.ana.token, report)).status, 402);
    for (const path of ["location", "events", "reports", "alerts/pending"]) {
      assert.notEqual((await get(`/api/vehicles/${ids.car}/${path}`, ids.ana.token)).status, 402, `${path} continua`);
    }
    assert.notEqual((await get(`/api/vehicles/${ids.car}/location/history`, ids.bea.token)).status, 402, "a outros não diz nada da anuidade");
    await testPrisma.vehicle.update({ where: { id: ids.car }, data: { trustState: "ROUBO_PROVAVEL" } });
    assert.equal((await history()).status, 200);
    await testPrisma.vehicle.update({ where: { id: ids.car }, data: { trustState: "NORMAL" } });
  });

  test("S05: comprovativo, confirmação da administração e mais um ano a partir de agora", async () => {
    const base = await startServer();
    const send = (t: string) => fetch(`${base}/api/subscriptions/${ids.car}/payment-proof?method=Multibanco`, {
      method: "PUT", headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/pdf" }, body: new Uint8Array(Buffer.from("%PDF-1.4 teste")),
    });
    assert.equal((await send(ids.bea.token)).status, 404);
    assert.equal((await send(ids.ana.token)).status, 200);
    assert.equal((await get("/api/admin/subscriptions", ids.tech.token)).status, 401);
    const row = (((await get("/api/admin/subscriptions", ids.admin.token)).body as Json).items as Json[]).find((x) => x.order?.hasProof && x.customerEmail === ids.ana.email)!;
    assert.equal(row.state, "LIMITED");
    assert.equal((await post(`/api/admin/orders/${row.order.id}/payment`, ids.admin.token)).status, 200);
    const s = await sub();
    assert.ok(Math.abs(s.paidUntil.getTime() - Date.now() - 365 * DAY) < 2 * DAY, "não cobra o tempo em que esteve limitado");
    assert.equal(s.reminderStage, 0);
    assert.equal((await history()).status, 200);
  });

  test("S06: renovação cancelada: sem mais avisos; a administração pode reabri-la", async () => {
    const s = await run();
    await testPrisma.subscription.update({ where: { vehicleId: ids.car }, data: { paidUntil: new Date(Date.now() + 5 * DAY) } });
    await s.processDue();
    const open = (await orders()).find((o) => !o.paidAt)!;
    const before = await mails();
    assert.equal((await post(`/api/admin/orders/${open.id}/cancel`, ids.admin.token, { reason: "Não quer renovar" })).status, 200);
    await testPrisma.subscription.update({ where: { vehicleId: ids.car }, data: { paidUntil: new Date(Date.now() - DAY) } });
    await s.processDue();
    assert.equal(await mails(), before);
    const r = await post(`/api/admin/subscriptions/${(await sub()).id}/renew`, ids.admin.token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await sub()).cancelledAt, null);
    assert.equal((await orders()).filter((o) => !o.paidAt && !o.cancelledAt).length, 1);
  });
});
