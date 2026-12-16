// A API corre em sentrix_test (helpers.ts). Nenhum email real é enviado e a pesquisa externa é simulada.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  TEST_DB_URL,
  authHeader,
  cleanupAuditLogs,
  cleanupTestUser,
  createActiveTestUser,
  httpRequest,
  startServer,
  stopServer,
  testPrisma,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { pickNearest } from "../../src/services/report/nearby-places.service.js";

const STAMP = Date.now().toString().slice(-7);
const LAT = 41.1579;
const LON = -8.6291;

let token = "";
let userId = 0;
let userEmail = "";
const emails: string[] = [];
let counter = 0;
let nominatimCalls: string[] = [];
let nominatimResponse: () => Response;
const realFetch = globalThis.fetch;

const NEAR = { name: "Local Perto", display_name: "Local Perto, Porto", lat: "41.1600", lon: "-8.6300" };
const FAR = { name: "Local Longe", display_name: "Local Longe, Porto", lat: "41.2000", lon: "-8.7000" };

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

interface Report {
  kind: string;
  ownerName: string;
  vehicle: { brand: string; model: string; plate: string };
  deviceSerial: string | null;
  location: { status: string; label: string; latitude: number | null; mapUrl: string | null };
  nearestPlace: { label: string; place: { name: string; distanceKm: number } | null; note: string };
  delivery: { ownerEmail: string; ownerAddress: string; emergencyPhone: string | null; smsText: string };
}

async function vehicleWith(options: { locationAgoMs?: number; serial?: boolean; owner?: number } = {}) {
  counter++;
  // Uma coordenada própria por veículo, para o resultado guardado em memória não contaminar outro teste.
  const latitude = LAT + counter / 1000;
  const vehicle = await testPrisma.vehicle.create({
    data: { brand: "Mercedes-Benz", model: "G63", plate: `RP${STAMP}${counter}`.slice(0, 12), userId: options.owner ?? userId },
  });
  if (options.serial) {
    await testPrisma.device.create({ data: { serial: `SX-RP-${STAMP}-${counter}`, vehicleId: vehicle.id } });
  }
  if (options.locationAgoMs !== undefined) {
    const when = new Date(Date.now() - options.locationAgoMs);
    await testPrisma.vehicleLocation.create({
      data: { vehicleId: vehicle.id, latitude, longitude: LON, deviceTimestamp: when, receivedAt: when },
    });
  }
  return vehicle;
}

function createReport(vehicleId: number, kind: string, auth: string | null = token) {
  return httpRequest({
    method: "POST",
    path: `/api/vehicles/${vehicleId}/emergency-reports`,
    body: { kind },
    headers: auth ? authHeader(auth) : {},
  });
}

function declare(vehicleId: number, key: string) {
  return httpRequest({
    method: "POST",
    path: `/api/vehicles/${vehicleId}/theft-declaration`,
    body: { confirmed: true, idempotencyKey: key },
    headers: authHeader(token),
  });
}

const outboxFor = (plate: string) =>
  testPrisma.outboxEmail.findMany({ where: { userId, subject: { contains: plate } } });

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  process.env.NEARBY_LOOKUP = "on";

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://nominatim.openstreetmap.org")) {
      nominatimCalls.push(url);
      return nominatimResponse();
    }
    return realFetch(input, init);
  }) as typeof fetch;

  await startServer();
  const user = await createActiveTestUser(`rep${STAMP}`);
  await testPrisma.user.update({ where: { id: user.id }, data: { name: "Fulano <b>Teste</b>", phoneEmergency: "+351910000000" } });
  token = generateToken(user.id);
  userId = user.id;
  userEmail = user.email;
  emails.push(user.email);
});

beforeEach(() => {
  nominatimCalls = [];
  nominatimResponse = () => ok([FAR, NEAR]);
});

after(async () => {
  globalThis.fetch = realFetch;
  process.env.NEARBY_LOOKUP = "off";
  const users = await testPrisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  await cleanupAuditLogs({ userIds: users.map((row) => row.id) }).catch(() => {});
  const vehicles = await testPrisma.vehicle.findMany({ where: { userId: { in: users.map((row) => row.id) } }, select: { id: true } });
  await testPrisma.device.deleteMany({ where: { vehicleId: { in: vehicles.map((row) => row.id) } } });
  for (const email of emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("escolha do local", () => {
  test("escolhe o mais próximo, sem confiar na ordem da resposta", () => {
    assert.equal(pickNearest([FAR, NEAR], LAT, LON)?.name, "Local Perto");
  });

  test("ignora coordenadas inválidas e não inventa um nome", () => {
    const place = pickNearest([{ lat: "x", lon: "y" }, { lat: "41.16", lon: "-8.63" }], LAT, LON);
    assert.equal(place?.name, "Sem nome registado");
    assert.equal(pickNearest([], LAT, LON), null);
  });
});

describe("relatório de SOS", () => {
  test("base de dados de teste", async () => {
    const rows = await testPrisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    assert.equal(rows[0].db, "sentrix_test");
  });

  test("contém todos os campos e fica em envio para o proprietário", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000, serial: true });
    const { status, body } = await createReport(vehicle.id, "SOS");
    assert.equal(status, 201);
    const { report } = body as { report: Report };

    assert.equal(report.kind, "SOS");
    assert.equal(report.ownerName, "Fulano <b>Teste</b>");
    assert.deepEqual(report.vehicle, { brand: "Mercedes-Benz", model: "G63", plate: vehicle.plate });
    assert.match(report.deviceSerial ?? "", /^SX-RP-/);
    assert.equal(report.location.status, "CURRENT");
    assert.equal(report.location.label, "Localização atual");
    assert.equal(report.nearestPlace.label, "Hospital mais próximo");
    assert.equal(report.nearestPlace.place?.name, "Local Perto");
    assert.equal(report.delivery.ownerEmail, "QUEUED");
    assert.equal(report.delivery.ownerAddress, userEmail);
    assert.equal(report.delivery.emergencyPhone, "+351910000000");
    assert.match(nominatimCalls[0], /amenity=hospital/);

    const [email] = await outboxFor(vehicle.plate);
    assert.equal(email.toAddress, userEmail);
    assert.equal(email.status, "QUEUED");
    assert.match(email.htmlBody, /Mercedes-Benz/);
    assert.match(email.htmlBody, /Local Perto/);
    // Coordenadas do veículo em linhas próprias, e as do local mais próximo.
    assert.match(email.htmlBody, />Latitude</);
    assert.match(email.htmlBody, />Longitude</);
    assert.match(email.htmlBody, /Coordenadas: -?\d+\.\d{5}, -?\d+\.\d{5}/);
    assert.match(report.delivery.smsText, /latitude -?\d+\.\d{5}, longitude -?\d+\.\d{5}/);
  });

  test("escapa o HTML dos dados do utilizador no email", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    await createReport(vehicle.id, "SOS");
    const [email] = await outboxFor(vehicle.plate);
    assert.doesNotMatch(email.htmlBody, /<b>Teste/);
    assert.match(email.htmlBody, /&lt;b&gt;Teste/);
  });

  test("identifica a posição antiga como última conhecida, nunca como atual", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 4 * 3_600_000 });
    const { body } = await createReport(vehicle.id, "SOS");
    const { report } = body as { report: Report };
    assert.equal(report.location.status, "LAST_KNOWN");
    assert.equal(report.location.label, "Última localização conhecida");
    assert.match(report.delivery.smsText, /Última localização conhecida/);
  });

  test("sem localização: envia na mesma, sem inventar posição nem local", async () => {
    const vehicle = await vehicleWith();
    const { status, body } = await createReport(vehicle.id, "SOS");
    assert.equal(status, 201);
    const { report } = body as { report: Report };
    assert.equal(report.location.status, "NONE");
    assert.equal(report.location.latitude, null);
    assert.equal(report.nearestPlace.place, null);
    assert.equal(report.deviceSerial, null);
    assert.equal(nominatimCalls.length, 0);
    assert.equal(report.delivery.ownerEmail, "QUEUED");
  });

  test("falha da pesquisa de locais: o relatório segue e explica", async () => {
    nominatimResponse = () => new Response("erro", { status: 503 });
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    const { status, body } = await createReport(vehicle.id, "SOS");
    assert.equal(status, 201);
    const { report } = body as { report: Report };
    assert.equal(report.nearestPlace.place, null);
    assert.match(report.nearestPlace.note, /Não foi possível identificar/);
    assert.equal(report.delivery.ownerEmail, "QUEUED");
  });

  test("sem resultados perto: alarga a pesquisa", async () => {
    let call = 0;
    nominatimResponse = () => (++call === 1 ? ok([]) : ok([NEAR]));
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    const { body } = await createReport(vehicle.id, "SOS");
    assert.equal((body as { report: Report }).report.nearestPlace.place?.name, "Local Perto");
    assert.equal(nominatimCalls.length, 2);
  });

  test("só envia ao serviço externo a posição, sem dados da pessoa ou do veículo", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    await createReport(vehicle.id, "SOS");
    const url = decodeURIComponent(nominatimCalls[0]);
    assert.doesNotMatch(url, /Fulano|Mercedes|G63/);
    assert.ok(!url.includes(vehicle.plate));
    assert.ok(!url.includes(userEmail));
  });

  test("toques repetidos não enviam vários emails", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    const first = await createReport(vehicle.id, "SOS");
    const second = await createReport(vehicle.id, "SOS");
    assert.equal((first.body as { report: Report }).report.delivery.ownerEmail, "QUEUED");
    assert.equal((second.body as { report: Report }).report.delivery.ownerEmail, "ALREADY_SENT");
    assert.equal((await outboxFor(vehicle.plate)).length, 1);
  });

  test("dois pedidos ao mesmo tempo só enviam um email", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    const replies = await Promise.all([createReport(vehicle.id, "SOS"), createReport(vehicle.id, "SOS")]);
    const states = replies.map((reply) => (reply.body as { report: Report }).report.delivery.ownerEmail).sort();
    assert.deepEqual(states, ["ALREADY_SENT", "QUEUED"]);
    assert.equal((await outboxFor(vehicle.plate)).length, 1);
  });

  test("a auditoria não guarda dados pessoais nem a posição", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    await createReport(vehicle.id, "SOS");
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { action: "EMERGENCY_REPORT", vehicleId: vehicle.id } });
    assert.equal(audit.outcome, "QUEUED");
    assert.deepEqual(audit.metadata, { kind: "SOS", withPdf: true, contactEmailed: false });
  });

  test("o email do SOS leva o relatório em PDF e segue também para o contacto de emergência", async () => {
    const contact = `contacto-${STAMP}@example.test`;
    await testPrisma.user.update({ where: { id: userId }, data: { emergencyEmail: contact } });
    try {
      const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
      const res = await createReport(vehicle.id, "SOS");
      assert.equal(res.status, 201);
      const sent = await outboxFor(vehicle.plate);
      assert.deepEqual(sent.map((e) => e.toAddress).sort(), [contact, userEmail].sort());
      for (const e of sent) {
        const files = e.attachments as { filename: string; contentType: string; contentBase64: string }[];
        assert.equal(files.length, 1);
        assert.equal(files[0].contentType, "application/pdf");
        assert.match(files[0].filename, /^SentriX-relatorio-sos-/);
        assert.equal(Buffer.from(files[0].contentBase64, "base64").subarray(0, 5).toString(), "%PDF-");
      }
      const toContact = sent.find((e) => e.toAddress === contact)!;
      assert.match(toContact.htmlBody, /contacto de emergência/);
      assert.match(toContact.htmlBody, /ligue 112/);
      const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { action: "EMERGENCY_REPORT", vehicleId: vehicle.id } });
      assert.deepEqual(audit.metadata, { kind: "SOS", withPdf: true, contactEmailed: true });
    } finally {
      await testPrisma.user.update({ where: { id: userId }, data: { emergencyEmail: null } });
    }
  });
});

describe("relatório de roubo", () => {
  test("declarar roubo gera o relatório com a esquadra e envia um email", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000, serial: true });
    const { status, body } = await declare(vehicle.id, `chave-relatorio-${STAMP}-a`);
    assert.equal(status, 201);
    const { report } = body as { report: Report };
    assert.equal(report.kind, "THEFT");
    assert.equal(report.nearestPlace.label, "Esquadra mais próxima");
    assert.equal(report.nearestPlace.place?.name, "Local Perto");
    assert.equal(report.delivery.ownerEmail, "QUEUED");
    assert.match(nominatimCalls[0], /amenity=police/);
    const theftMails = await outboxFor(vehicle.plate);
    assert.equal(theftMails.length, 1);
    const theftFiles = theftMails[0].attachments as { filename: string }[];
    assert.equal(theftFiles.length, 1, "o email do roubo leva o PDF");
    assert.match(theftFiles[0].filename, /^SentriX-relatorio-roubo-/);
  });

  test("repetir o mesmo pedido não envia outro email", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    const key = `chave-relatorio-${STAMP}-b`;
    await declare(vehicle.id, key);
    const { status, body } = await declare(vehicle.id, key);
    assert.equal(status, 200);
    assert.equal((body as { report: Report }).report.delivery.ownerEmail, "NOT_SENT");
    assert.equal((await outboxFor(vehicle.plate)).length, 1);
  });

  test("uma falha ao gerar o relatório não impede a declaração", async () => {
    nominatimResponse = () => {
      throw new Error("rede em baixo");
    };
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    const { status, body } = await declare(vehicle.id, `chave-relatorio-${STAMP}-c`);
    assert.equal(status, 201);
    assert.ok((body as { declaration: unknown }).declaration);
    assert.equal(await testPrisma.vehicleEvent.count({ where: { vehicleId: vehicle.id, type: "THEFT_BUTTON" } }), 1);
  });

  test("consultar o relatório de um roubo ativo não reenvia o email", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    await declare(vehicle.id, `chave-relatorio-${STAMP}-d`);
    const { status, body } = await createReport(vehicle.id, "THEFT");
    assert.equal(status, 200);
    assert.equal((body as { report: Report }).report.delivery.ownerEmail, "NOT_SENT");
    assert.equal((await outboxFor(vehicle.plate)).length, 1);
  });

  test("sem declaração ativa, não existe relatório de roubo", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    const { status, body } = await createReport(vehicle.id, "THEFT");
    assert.equal(status, 409);
    assert.equal((body as { code: string }).code, "THEFT_NOT_ACTIVE");
  });
});

describe("acesso", () => {
  test("sem autenticação", async () => {
    const vehicle = await vehicleWith();
    assert.equal((await createReport(vehicle.id, "SOS", null)).status, 401);
  });

  test("veículo de outro utilizador: 404, sem revelar dados nem enviar", async () => {
    const vehicle = await vehicleWith({ locationAgoMs: 10_000 });
    const other = await createActiveTestUser(`rpo${STAMP}`);
    emails.push(other.email);
    const { status, body } = await createReport(vehicle.id, "SOS", generateToken(other.id));
    assert.equal(status, 404);
    assert.doesNotMatch(JSON.stringify(body), /Fulano/);
    assert.equal((await outboxFor(vehicle.plate)).length, 0);
  });

  test("tipo de relatório inválido", async () => {
    const vehicle = await vehicleWith();
    assert.equal((await createReport(vehicle.id, "OUTRO")).status, 400);
  });
});
