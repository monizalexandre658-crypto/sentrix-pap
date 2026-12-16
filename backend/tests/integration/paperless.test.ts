// Circuito sem papel (fases A e B): o cliente confirma a instalação na app com o PIN; o SentriX emite o certificado e
// a garantia, assinados e encadeados; o cliente vê-os e descarrega-os; a página pública confirma a autenticidade.
// Sem Internet: os emails ficam só na fila (o trabalhador de envio não corre nos testes).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  TEST_DB_URL, authHeader, cleanupTestUser, createActiveTestUser, createTestDevice, createTestVehicle,
  httpRequest, startServer, stopServer, testPrisma,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { canonicalJson, documentHash, genesisHash, maskPlate } from "../../src/services/documents/signed-documents.service.js";

const STAMP = Date.now().toString().slice(-7);
const PIN = "482910";
type Json = Record<string, any>;
const ids: Json = {};

const get = (path: string, token?: string) => httpRequest({ method: "GET", path, headers: token ? authHeader(token) : {} });
const post = (path: string, token: string, body: Json = {}) => httpRequest({ method: "POST", path, headers: authHeader(token), body });

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  await startServer();
  const owner = await createActiveTestUser(`pl${STAMP}`, PIN);
  // Técnico com foto (F6.2): o dono do veículo vê-a; outros não.
  const installer = await createActiveTestUser(`pli${STAMP}`, PIN);
  await testPrisma.user.update({ where: { id: installer.id }, data: { role: "INSTALLER" } });
  await testPrisma.staffPhoto.create({ data: { userId: installer.id, mime: "image/jpeg", data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) } });
  ids.installer = installer;
  const other = await createActiveTestUser(`plo${STAMP}`, PIN);
  ids.owner = owner; ids.ownerToken = generateToken(owner.id);
  ids.otherToken = generateToken(other.id);
  ids.emails = [owner.email, other.email, installer.email];
  const vehicle = await createTestVehicle(owner.id, `pl${STAMP}`);
  ids.vehicle = vehicle;
  const device = await createTestDevice(vehicle.id, `SX-PL-${STAMP}`);
  ids.device = device;
  // Posição recente enviada pelo dispositivo (prova de que estava no carro na aceitação).
  await testPrisma.vehicleLocation.create({ data: { vehicleId: vehicle.id, deviceId: device.id, latitude: 39.2300353, longitude: -8.6846, receivedAt: new Date() } });
  const now = new Date();
  const inst = await testPrisma.installation.create({
    data: {
      number: `INST-T-${STAMP}`, deviceId: device.id, vehicleId: vehicle.id, plate: vehicle.plate, brand: "Seat", model: "Ibiza",
      mountLocation: "Por baixo do tablier", installerName: "Rui Teste", status: "COMPLETED",
      installerId: installer.id, address: "Praceta de São Lázaro 9", postalCode: "2000-230", locality: "Santarém",
      checklist: { power: true, gnssAntenna: true, lteAntenna: true, tamper: true, fixing: true },
      testAt: new Date(now.getTime() - 10 * 60_000), testPassed: true, testResult: { passed: true, reasons: [], checks: [] },
      completedAt: now,
    },
  });
  ids.inst = inst;
});

after(async () => {
  if (ids.installer) await testPrisma.installation.updateMany({ where: { installerId: ids.installer.id }, data: { installerId: null } });
  if (ids.device) {
    await testPrisma.signedDocument.deleteMany({ where: { deviceId: ids.device.id } });
    await testPrisma.installation.deleteMany({ where: { deviceId: ids.device.id } });
  }
  for (const email of ids.emails ?? []) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("Circuito sem papel: aceitação do cliente (Fase A)", () => {
  test("P01: o dono vê a instalação por confirmar; outro utilizador não", async () => {
    const r = await get(`/api/vehicles/${ids.vehicle.id}/installations/pending`, ids.ownerToken);
    assert.equal(r.status, 200);
    const p = (r.body as Json).installation;
    assert.equal(p.id, ids.inst.id);
    assert.equal(p.installerName, "Rui Teste");
    assert.equal(p.deviceSerial, ids.device.serial);
    assert.equal((await get(`/api/vehicles/${ids.vehicle.id}/installations/pending`, ids.otherToken)).status, 404);
    assert.equal((await get(`/api/vehicles/${ids.vehicle.id}/installations/pending`)).status, 401);
    assert.equal(p.installerHasPhoto, true);
  });

  test("P01b: foto do técnico só para o dono do veículo; a morada não aparece na página pública", async () => {
    const base = await startServer();
    const photo = (token: string) => fetch(`${base}/api/vehicles/${ids.vehicle.id}/installations/${ids.inst.id}/installer-photo`, { headers: { Authorization: `Bearer ${token}` } });
    const mine = await photo(ids.ownerToken);
    assert.equal(mine.status, 200);
    assert.equal(mine.headers.get("content-type"), "image/jpeg");
    assert.equal((await photo(ids.otherToken)).status, 404);
  });

  test("P02: PIN errado é recusado e nada é emitido", async () => {
    const r = await post(`/api/vehicles/${ids.vehicle.id}/installations/${ids.inst.id}/accept`, ids.ownerToken, { pin: "000000" });
    assert.equal(r.status, 403);
    assert.equal((r.body as Json).code, "PIN_REJECTED");
    assert.equal(await testPrisma.signedDocument.count({ where: { deviceId: ids.device.id } }), 0);
  });

  test("P03: com o PIN, emite certificado e garantia assinados e encadeados, com a posição do dispositivo", async () => {
    const r = await post(`/api/vehicles/${ids.vehicle.id}/installations/${ids.inst.id}/accept`, ids.ownerToken, { pin: PIN });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const b = r.body as Json;
    assert.match(b.certificate.number, /^CERT-\d{4}-\d{6}$/);
    assert.match(b.warranty.number, /^GAR-\d{4}-\d{6}$/);
    assert.equal(b.email, "QUEUED");
    ids.certToken = b.certificate.token;
    ids.warrantyToken = b.warranty.token;

    const inst = await testPrisma.installation.findUniqueOrThrow({ where: { id: ids.inst.id } });
    assert.ok(inst.customerAcceptedAt);
    assert.equal(inst.customerAcceptedById, ids.owner.id);
    assert.equal(inst.acceptLatitude, 39.23004);

    const docs = await testPrisma.signedDocument.findMany({ where: { deviceId: ids.device.id }, orderBy: { id: "asc" } });
    assert.equal(docs.length, 2);
    assert.equal(docs[0].prevHash, genesisHash(ids.device.id), "o primeiro parte do início da cadeia do dispositivo");
    assert.equal(docs[1].prevHash, docs[0].payloadHash, "o segundo aponta para o primeiro");
    for (const d of docs) assert.equal(documentHash(d.prevHash, d.payload), d.payloadHash);
    assert.equal((docs[0].payload as Json).installationAddress, "Praceta de São Lázaro 9, 2000-230, Santarém", "a morada fica no certificado");
    const warranty = docs[1].payload as Json;
    const years = (new Date(warranty.warrantyUntil).getTime() - new Date(warranty.warrantyFrom).getTime()) / (365.25 * 86_400_000);
    assert.ok(Math.abs(years - 3) < 0.01, `garantia de 3 anos (${years})`);
  });

  test("P04: não se confirma duas vezes; outro utilizador não confirma", async () => {
    const again = await post(`/api/vehicles/${ids.vehicle.id}/installations/${ids.inst.id}/accept`, ids.ownerToken, { pin: PIN });
    assert.equal(again.status, 409);
    assert.equal((again.body as Json).code, "ALREADY_ACCEPTED");
    assert.equal((await post(`/api/vehicles/${ids.vehicle.id}/installations/${ids.inst.id}/accept`, ids.otherToken, { pin: PIN })).status, 404);
    assert.equal((await get(`/api/vehicles/${ids.vehicle.id}/installations/pending`, ids.ownerToken)).body.installation, null);
  });
});

describe("Circuito sem papel: documentos e verificação (Fase B)", () => {
  test("P05: o cliente vê os documentos e descarrega os PDF; outro utilizador não", async () => {
    const list = ((await get("/api/documents", ids.ownerToken)).body as Json).documents as Json[];
    const mine = list.filter((d) => d.deviceSerial === ids.device.serial);
    assert.deepEqual(mine.map((d) => d.kind).sort(), ["INSTALLATION_CERTIFICATE", "WARRANTY"]);
    for (const d of mine) {
      assert.match(d.verifyUrl, /\/documento\/[A-Za-z0-9_-]{22}$/);
      const pdf = await post(`/api/documents/${d.id}/pdf`, ids.ownerToken);
      assert.equal(pdf.status, 200);
      assert.equal(Buffer.from((pdf.body as Json).pdf, "base64").subarray(0, 5).toString(), "%PDF-");
      assert.equal((await post(`/api/documents/${d.id}/pdf`, ids.otherToken)).status, 404);
    }
    assert.equal(((await get("/api/documents", ids.otherToken)).body as Json).documents.length, 0);
  });

  test("P06: o email ao cliente leva os dois PDF e os links de verificação", async () => {
    const mail = await testPrisma.outboxEmail.findFirst({ where: { userId: ids.owner.id }, orderBy: { id: "desc" } });
    assert.ok(mail);
    assert.equal(mail!.subject, "Instalação confirmada: certificado e garantia");
    const attachments = mail!.attachments as Json[];
    assert.equal(attachments.length, 2);
    assert.ok(attachments.every((a) => a.contentType === "application/pdf" && Buffer.from(a.contentBase64, "base64").subarray(0, 5).toString() === "%PDF-"));
    assert.ok(mail!.htmlBody.includes(`/documento/${ids.certToken}`));
    assert.ok(!mail!.htmlBody.includes(ids.vehicle.plate), "a matrícula vai mascarada no email");
  });

  test("P07: página pública: válido, sem dados pessoais, matrícula mascarada", async () => {
    const r = await get(`/api/public/documents/${ids.certToken}`);
    assert.equal(r.status, 200);
    const d = (r.body as Json).document;
    assert.equal(d.verdict, "VALID");
    assert.equal(d.kind, "INSTALLATION_CERTIFICATE");
    assert.equal(d.summary.plate, maskPlate(ids.vehicle.plate));
    assert.equal(d.summary.deviceSerial, ids.device.serial);
    const text = JSON.stringify(d);
    for (const secret of [ids.owner.email, "TestUser", "39.23", "Rui Teste", "Lázaro", "2000-230"]) assert.ok(!text.includes(secret), `não pode expor: ${secret}`);
    assert.equal((await get("/api/public/documents/naoexiste")).status, 404);
  });

  test("P08: alterar o conteúdo guardado é detetado (ALTERED) e parte a cadeia do seguinte", async () => {
    const cert = await testPrisma.signedDocument.findUniqueOrThrow({ where: { token: ids.certToken } });
    const original = cert.payload as Json;
    try {
      await testPrisma.signedDocument.update({ where: { id: cert.id }, data: { payload: { ...original, installerName: "Outro Técnico" } } });
      assert.equal(((await get(`/api/public/documents/${ids.certToken}`)).body as Json).document.verdict, "ALTERED");
      // Refazer o hash do alterado não chega: a garantia aponta para o hash antigo.
      const forged = documentHash(cert.prevHash, { ...original, installerName: "Outro Técnico" });
      await testPrisma.signedDocument.update({ where: { id: cert.id }, data: { payloadHash: forged } });
      const v1 = ((await get(`/api/public/documents/${ids.certToken}`)).body as Json).document.verdict;
      assert.equal(v1, "BAD_SIGNATURE", "a assinatura era do hash original");
      assert.equal(((await get(`/api/public/documents/${ids.warrantyToken}`)).body as Json).document.verdict, "CHAIN_BROKEN");
    } finally {
      await testPrisma.signedDocument.update({ where: { id: cert.id }, data: { payload: original, payloadHash: cert.payloadHash } });
    }
    assert.equal(((await get(`/api/public/documents/${ids.certToken}`)).body as Json).document.verdict, "VALID");
    assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
  });
});
