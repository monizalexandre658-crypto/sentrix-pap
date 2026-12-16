// A API corre em sentrix_test (helpers.ts); o teste seguinte confirma-o antes de qualquer escrita.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
process.env.OCR_EXTRACT_RATE_LIMIT = "100000";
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
import { scannedPdf, textPdf } from "../fixtures/pdf-builder.js";
import { generateToken } from "../../src/lib/jwt.js";
import { VehicleDocumentOCRService } from "../../src/services/ocr/vehicle-document-ocr.service.js";

const STAMP = Date.now().toString().slice(-7);
const UPLOADS = path.resolve(process.cwd(), "uploads", "vehicles");

let baseUrl = "";
let token = "";
let userId = 0;
const emails: string[] = [];
let plateCounter = 10;

interface Row { field: string; vehicleValue: string | null; documentValue: string | null; result: string }
interface Reply {
  success: boolean;
  code?: string;
  comparison: { outcome: string; message: string; rows: Row[]; verificationStatus: string };
}

function nextPlate(): string {
  plateCounter++;
  return `${STAMP.slice(0, 2)}-CP-${plateCounter}`;
}

async function vehicleWith(data: { color?: string; year?: number; country?: string } = {}) {
  return testPrisma.vehicle.create({
    data: { brand: "RENAULT", model: "CLIO", plate: nextPlate(), userId, ...data },
  });
}

function documentFor(plate: string, extra: string[] = []): Buffer {
  return textPdf([["CERTIFICADO DE TESTE", `Matricula: ${plate}`, "Marca: RENAULT", "Modelo: CLIO", ...extra]]);
}

async function compare(vehicleId: number, file: Buffer | null, auth: string | null = token) {
  const form = new FormData();
  if (file) form.append("file", new Blob([new Uint8Array(file)], { type: "application/pdf" }), "d.pdf");
  const response = await fetch(`${baseUrl}/api/vehicles/${vehicleId}/document-comparison`, {
    method: "POST",
    headers: auth ? authHeader(auth) : {},
    body: form,
  });
  return { status: response.status, body: (await response.json()) as Reply };
}

const statusOf = async (id: number) =>
  (await testPrisma.vehicle.findUniqueOrThrow({ where: { id } })).verificationStatus;
const rowOf = (body: Reply, field: string) => body.comparison.rows.find((row) => row.field === field);

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  baseUrl = await startServer();
  const user = await createActiveTestUser(`cmp${STAMP}`);
  token = generateToken(user.id);
  userId = user.id;
  emails.push(user.email);
});

after(async () => {
  const users = await testPrisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  await cleanupAuditLogs({ userIds: users.map((row) => row.id) }).catch(() => {});
  for (const email of emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("base de dados de teste", () => {
  test("a ligação usada é a sentrix_test", async () => {
    const rows = await testPrisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    assert.equal(rows[0].db, "sentrix_test");
  });
});

describe("resultado da comparação", () => {
  test("dados iguais: fica verificado, sem distinguir maiúsculas nem hífenes", async () => {
    const vehicle = await vehicleWith();
    const { status, body } = await compare(vehicle.id, documentFor(vehicle.plate.replace(/-/g, " ")));
    assert.equal(status, 200);
    assert.equal(body.comparison.outcome, "verified");
    assert.equal(rowOf(body, "plate")?.result, "match");
    assert.equal(await statusOf(vehicle.id), "VERIFIED");
    const row = await testPrisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } });
    assert.ok(row.verificationDate);
  });

  test("matrícula diferente: rejeita e mostra os dois valores", async () => {
    const vehicle = await vehicleWith();
    const { body } = await compare(vehicle.id, documentFor("EF-34-GH"));
    assert.equal(body.comparison.outcome, "rejected");
    const plate = rowOf(body, "plate");
    assert.equal(plate?.result, "mismatch");
    assert.equal(plate?.vehicleValue, vehicle.plate);
    assert.equal(plate?.documentValue, "EF-34-GH");
    assert.equal(await statusOf(vehicle.id), "REJECTED");
    const row = await testPrisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } });
    assert.match(row.verificationNotes ?? "", /matrícula/);
  });

  test("cor diferente também rejeita", async () => {
    const vehicle = await vehicleWith({ color: "AZUL" });
    const { body } = await compare(vehicle.id, documentFor(vehicle.plate, ["Cor: VERMELHO"]));
    assert.equal(body.comparison.outcome, "rejected");
    assert.equal(rowOf(body, "color")?.result, "mismatch");
  });

  test("veículo sem cor nem país: esses campos não contam contra ele", async () => {
    const vehicle = await vehicleWith();
    const { body } = await compare(vehicle.id, documentFor(vehicle.plate, ["REPUBLICA PORTUGUESA", "Cor: AZUL"]));
    assert.equal(body.comparison.outcome, "verified");
    assert.equal(rowOf(body, "color")?.result, "not_compared");
    assert.equal(rowOf(body, "country")?.result, "not_compared");
  });

  test("matrícula corrigida pelo OCR não aprova: fica inconclusivo e sem mudar o estado", async () => {
    const vehicle = await testPrisma.vehicle.create({
      data: { brand: "RENAULT", model: "CLIO", plate: `AB-1${STAMP.slice(-1)}-CD`, userId },
    });
    const { body } = await compare(vehicle.id, documentFor(`AB-I${STAMP.slice(-1)}-CD`));
    assert.equal(body.comparison.outcome, "inconclusive");
    assert.equal(rowOf(body, "plate")?.result, "unreadable");
    assert.equal(await statusOf(vehicle.id), "PENDING");
  });

  test("campo obrigatório em falta: inconclusivo, sem rejeitar", async () => {
    const vehicle = await vehicleWith();
    const { body } = await compare(vehicle.id, textPdf([["CERTIFICADO DE TESTE PARA COMPARAR", `Matricula: ${vehicle.plate}`, "Marca: RENAULT"]]));
    assert.equal(body.comparison.outcome, "inconclusive");
    assert.equal(rowOf(body, "model")?.result, "unreadable");
    assert.equal(await statusOf(vehicle.id), "PENDING");
  });

  test("documento que não é de um veículo: inconclusivo, sem mudar o estado", async () => {
    const vehicle = await vehicleWith();
    const { body } = await compare(vehicle.id, textPdf([["Fatura numero 1234 referente a servicos prestados em outubro"]]));
    assert.equal(body.comparison.outcome, "inconclusive");
    assert.deepEqual(body.comparison.rows, []);
    assert.equal(await statusOf(vehicle.id), "PENDING");
  });

  test("não devolve nome nem morada do documento", async () => {
    const vehicle = await vehicleWith();
    const { body } = await compare(vehicle.id, documentFor(vehicle.plate, ["Nome FULANO FICTICIO", "Morada RUA FICTICIA 1"]));
    assert.doesNotMatch(JSON.stringify(body), /FULANO|FICTICIA/);
  });

  test("não guarda o PDF nem cria registo de documento", async () => {
    const vehicle = await vehicleWith();
    const filesBefore = fs.existsSync(UPLOADS) ? fs.readdirSync(UPLOADS).sort() : [];
    await compare(vehicle.id, documentFor(vehicle.plate));
    assert.deepEqual(fs.existsSync(UPLOADS) ? fs.readdirSync(UPLOADS).sort() : [], filesBefore);
    assert.equal(await testPrisma.vehicleDocument.count({ where: { vehicleId: vehicle.id } }), 0);
  });

  test("a auditoria guarda o resultado, sem valores do documento", async () => {
    const vehicle = await vehicleWith();
    await compare(vehicle.id, documentFor("EF-34-GH"));
    const audit = await testPrisma.auditLog.findFirstOrThrow({
      where: { action: "VEHICLE_DOCUMENT_COMPARED", vehicleId: vehicle.id },
    });
    assert.equal(audit.outcome, "REJECTED");
    assert.doesNotMatch(JSON.stringify(audit.metadata), /EF-34-GH/);
  });
});

describe("acesso e erros", () => {
  test("sem autenticação", async () => {
    const vehicle = await vehicleWith();
    const { status } = await compare(vehicle.id, documentFor(vehicle.plate), null);
    assert.equal(status, 401);
  });

  test("veículo de outro utilizador: 404, sem mudar o estado", async () => {
    const vehicle = await vehicleWith();
    const other = await createActiveTestUser(`cmo${STAMP}`);
    emails.push(other.email);
    const { status } = await compare(vehicle.id, documentFor(vehicle.plate), generateToken(other.id));
    assert.equal(status, 404);
    assert.equal(await statusOf(vehicle.id), "PENDING");
  });

  test("pedido sem ficheiro e ficheiro que não é PDF", async () => {
    const vehicle = await vehicleWith();
    assert.equal((await compare(vehicle.id, null)).body.code, "FILE_MISSING");
    assert.equal((await compare(vehicle.id, Buffer.from("nao sou um pdf"))).body.code, "NOT_PDF");
  });

  test("falha do motor OCR: erro claro e estado anterior mantido", async (t) => {
    const vehicle = await vehicleWith();
    await compare(vehicle.id, documentFor(vehicle.plate));
    assert.equal(await statusOf(vehicle.id), "VERIFIED");

    t.mock.method(VehicleDocumentOCRService.prototype, "createOcrWorker", async () => {
      throw new Error("motor indisponivel");
    });
    const { status, body } = await compare(vehicle.id, scannedPdf(["Marca: RENAULT"]));
    assert.equal(status, 503);
    assert.equal(body.code, "OCR_FAILED");
    assert.equal(await statusOf(vehicle.id), "VERIFIED");
  });

  test("dados editados durante a leitura: o resultado antigo não é aplicado", async (t) => {
    const vehicle = await vehicleWith();
    const original = VehicleDocumentOCRService.prototype.readPdf;
    t.mock.method(VehicleDocumentOCRService.prototype, "readPdf", async function (this: VehicleDocumentOCRService, ...args: Parameters<typeof original>) {
      await testPrisma.vehicle.update({ where: { id: vehicle.id }, data: { model: "MEGANE" } });
      return original.apply(this, args);
    });
    const { body } = await compare(vehicle.id, documentFor(vehicle.plate));
    assert.equal(body.comparison.outcome, "inconclusive");
    assert.equal(await statusOf(vehicle.id), "PENDING");
  });
});

describe("editar depois de comparar", () => {
  const update = (id: number, body: unknown) =>
    httpRequest({ method: "PUT", path: `/api/vehicles/${id}`, body, headers: authHeader(token) });

  test("alterar um dado comparado volta a pendente e limpa o resultado", async () => {
    const vehicle = await vehicleWith();
    await compare(vehicle.id, documentFor(vehicle.plate));
    const response = await update(vehicle.id, { model: "MEGANE" });
    assert.equal(response.status, 200);
    const row = await testPrisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } });
    assert.equal(row.verificationStatus, "PENDING");
    assert.equal(row.verificationDate, null);
    assert.equal(row.verificationNotes, null);
  });

  test("corrigir um veículo rejeitado também volta a pendente", async () => {
    const vehicle = await vehicleWith();
    await compare(vehicle.id, documentFor("EF-34-GH"));
    assert.equal(await statusOf(vehicle.id), "REJECTED");
    await update(vehicle.id, { color: "AZUL" });
    assert.equal(await statusOf(vehicle.id), "PENDING");
  });

  test("alterar só a alcunha ou guardar os mesmos valores mantém o resultado", async () => {
    const vehicle = await vehicleWith();
    await compare(vehicle.id, documentFor(vehicle.plate));
    await update(vehicle.id, { nickname: "O meu carro", brand: vehicle.brand, model: vehicle.model, plate: vehicle.plate });
    assert.equal(await statusOf(vehicle.id), "VERIFIED");
  });
});
