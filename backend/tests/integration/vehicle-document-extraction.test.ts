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
  cleanupTestDevice,
  cleanupTestUser,
  createActiveTestUser,
  createClaimableDevice,
  createTestUser,
  createTestVehicle,
  httpRequest,
  registerVehicle,
  startServer,
  stopServer,
  testPrisma,
} from "./helpers.js";
import { blankPdf, corruptedPdf, scannedPdf, textPdf } from "../fixtures/pdf-builder.js";
import { VehicleDocumentOCRService } from "../../src/services/ocr/vehicle-document-ocr.service.js";
import { generateToken } from "../../src/lib/jwt.js";

const STAMP = Date.now().toString().slice(-7);
const ENDPOINT = "/api/vehicles/document-extraction";
const PLATE = `${STAMP.slice(0, 2)}-AB-${STAMP.slice(2, 4)}`;
const UPLOADS = path.resolve(process.cwd(), "uploads", "vehicles");

const COMPLETE = [
  "REPUBLICA PORTUGUESA",
  `Matricula: ${PLATE}`,
  "Marca: RENAULT",
  "Modelo: CLIO",
  "Cor: CINZENTO",
  "Ano de Fabrico: 2016",
  "Data da Matricula: 15/03/2016",
  "N. do Quadro: VF1AB000000000001",
];

let baseUrl = "";
let token = "";
let userId = 0;
let email = "";
const emails: string[] = [];
const serials: string[] = [];

interface Field { value: string | null; status: string; alternatives: string[] }
interface Extraction {
  source: string;
  pages: number;
  confidence: number | null;
  recognized: boolean;
  alreadyRegistered: boolean;
  fields: Record<string, Field>;
}
interface Reply { success: boolean; code?: string; message?: string; extraction: Extraction }

async function send(
  file: Buffer | null,
  options: { auth?: string | null; type?: string; name?: string; field?: string } = {},
) {
  const form = new FormData();
  if (file) {
    form.append(
      options.field ?? "file",
      new Blob([new Uint8Array(file)], { type: options.type ?? "application/pdf" }),
      options.name ?? "documento.pdf",
    );
  }
  const auth = options.auth === undefined ? token : options.auth;
  const response = await fetch(baseUrl + ENDPOINT, {
    method: "POST",
    headers: auth ? authHeader(auth) : {},
    body: form,
  });
  return { status: response.status, body: (await response.json()) as Reply };
}

function uploadsSnapshot(): string[] {
  return fs.existsSync(UPLOADS) ? fs.readdirSync(UPLOADS).sort() : [];
}

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  baseUrl = await startServer();
  const user = await createActiveTestUser(`ocr${STAMP}`);
  token = generateToken(user.id);
  userId = user.id;
  email = user.email;
  emails.push(email);
});

after(async () => {
  for (const serial of serials) await cleanupTestDevice(serial).catch(() => {});
  const users = await testPrisma.user.findMany({ where: { email: { in: emails } }, select: { id: true } });
  await cleanupAuditLogs({ userIds: users.map((row) => row.id) }).catch(() => {});
  for (const address of emails) await cleanupTestUser(address).catch(() => {});
  await stopServer();
});

describe("segurança da base de dados de teste", () => {
  test("a ligação usada é a sentrix_test", async () => {
    const rows = await testPrisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    assert.equal(rows[0].db, "sentrix_test");
  });
});

describe("autenticação e autorização", () => {
  test("recusa pedidos sem autenticação, antes de ler o ficheiro", async () => {
    const { status } = await send(textPdf([COMPLETE]), { auth: null });
    assert.equal(status, 401);
  });

  test("recusa um token inválido", async () => {
    const { status } = await send(textPdf([COMPLETE]), { auth: "token-invalido" });
    assert.equal(status, 401);
  });

  test("recusa uma conta com o registo por concluir", async () => {
    const pending = await createTestUser(`ocrp${STAMP}`);
    emails.push(pending.email);
    const { status, body } = await send(textPdf([COMPLETE]), { auth: generateToken(pending.id) });
    assert.equal(status, 403);
    assert.ok(body.code);
  });

  test("não permite ver nem verificar documentos do veículo de outro utilizador", async () => {
    const other = await createActiveTestUser(`ocro${STAMP}`);
    emails.push(other.email);
    const vehicle = await createTestVehicle(userId, `ocr${STAMP}`);
    const documents = await testPrisma.vehicleDocument.create({
      data: {
        type: "VEHICLE_REGISTRATION",
        fileName: "ficticio.pdf",
        originalName: "ficticio.pdf",
        mimeType: "application/pdf",
        filePath: "ficticio.pdf",
        vehicleId: vehicle.id,
      },
    });

    for (const [method, route] of [
      ["GET", `/api/vehicles/${vehicle.id}/documents`],
      ["GET", `/api/vehicles/${vehicle.id}/documents/${documents.id}`],
      ["POST", `/api/vehicles/${vehicle.id}/documents/${documents.id}/verify`],
      ["DELETE", `/api/vehicles/${vehicle.id}/documents/${documents.id}`],
    ] as const) {
      const response = await httpRequest({ method, path: route, headers: authHeader(generateToken(other.id)) });
      assert.equal(response.status, 404, `${method} ${route}`);
    }
  });

  test("um envio para o veículo de outro utilizador dá 404 e não deixa ficheiro", async () => {
    const other = await createActiveTestUser(`ocrq${STAMP}`);
    emails.push(other.email);
    const vehicle = await createTestVehicle(userId, `oc2${STAMP}`);
    const beforeFiles = uploadsSnapshot();

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(textPdf([COMPLETE]))], { type: "application/pdf" }), "d.pdf");
    const response = await fetch(`${baseUrl}/api/vehicles/${vehicle.id}/documents`, {
      method: "POST",
      headers: authHeader(generateToken(other.id)),
      body: form,
    });

    assert.equal(response.status, 404);
    assert.deepEqual(uploadsSnapshot(), beforeFiles);
  });
});

describe("validação do ficheiro", () => {
  test("pedido sem ficheiro", async () => {
    const { status, body } = await send(null);
    assert.equal(status, 400);
    assert.equal(body.code, "FILE_MISSING");
  });

  test("ficheiro que não é PDF, com o tipo declarado errado", async () => {
    const { status, body } = await send(Buffer.from("texto simples"), { type: "text/plain", name: "a.txt" });
    assert.equal(status, 400);
    assert.equal(body.code, "NOT_PDF");
  });

  test("ficheiro que finge ser PDF: conta o conteúdo, não a extensão", async () => {
    const { status, body } = await send(Buffer.from("MZ executavel disfarcado"), { name: "documento.pdf" });
    assert.equal(status, 400);
    assert.equal(body.code, "NOT_PDF");
  });

  test("ficheiro vazio", async () => {
    const { status, body } = await send(Buffer.alloc(0));
    assert.equal(status, 400);
    assert.equal(body.code, "NOT_PDF");
  });

  test("PDF demasiado grande", async () => {
    const { status, body } = await send(Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(10 * 1024 * 1024 + 1)]));
    assert.equal(status, 413);
    assert.equal(body.code, "FILE_TOO_LARGE");
  });

  test("PDF corrompido", async () => {
    const { status, body } = await send(corruptedPdf());
    assert.equal(status, 422);
    assert.equal(body.code, "PDF_CORRUPTED");
  });

  test("PDF com demasiadas páginas", async () => {
    const { status, body } = await send(textPdf(Array.from({ length: 6 }, () => COMPLETE)));
    assert.equal(status, 422);
    assert.equal(body.code, "TOO_MANY_PAGES");
  });
});

describe("leitura do documento", () => {
  test("PDF digital: identifica os campos sem passar pelo OCR", async () => {
    const { status, body } = await send(textPdf([COMPLETE]));
    assert.equal(status, 200);
    const { extraction } = body;
    assert.equal(extraction.source, "text_layer");
    assert.equal(extraction.recognized, true);
    assert.equal(extraction.fields.plate.value, PLATE);
    assert.equal(extraction.fields.plate.status, "identified");
    assert.equal(extraction.fields.brand.value, "RENAULT");
    assert.equal(extraction.fields.model.value, "CLIO");
    assert.equal(extraction.fields.vin.value, "VF1AB000000000001");
    assert.equal(extraction.fields.firstRegistrationDate.value, "2016-03-15");
  });

  test("PDF digitalizado: lido pelo motor OCR real", async () => {
    const { status, body } = await send(scannedPdf(["REPUBLICA PORTUGUESA", "Marca: RENAULT", "Modelo: CLIO", "Cor: CINZENTO"]));
    assert.equal(status, 200);
    assert.equal(body.extraction.source, "ocr");
    assert.equal(typeof body.extraction.confidence, "number");
    assert.equal(body.extraction.fields.brand.value, "RENAULT");
    assert.equal(body.extraction.fields.model.value, "CLIO");
  });

  test("PDF sem texto legível", async () => {
    const { status, body } = await send(blankPdf());
    assert.equal(status, 422);
    assert.equal(body.code, "NO_READABLE_TEXT");
  });

  test("documento com campos incompletos devolve só o que encontrou", async () => {
    const { status, body } = await send(textPdf([["Certificado de teste do automovel", "Marca: RENAULT", "Documento emitido para efeitos de teste"]]));
    assert.equal(status, 200);
    assert.equal(body.extraction.recognized, true);
    assert.equal(body.extraction.fields.brand.value, "RENAULT");
    assert.equal(body.extraction.fields.plate.status, "missing");
    assert.equal(body.extraction.fields.plate.value, null);
    assert.equal(body.extraction.fields.model.status, "missing");
  });

  test("documento sem dados de veículo não é reconhecido", async () => {
    const { status, body } = await send(textPdf([["Fatura numero 1234 referente a servicos prestados em outubro"]]));
    assert.equal(status, 200);
    assert.equal(body.extraction.recognized, false);
  });

  test("documento com dados ambíguos assinala o campo", async () => {
    const { status, body } = await send(textPdf([[`Matricula: ${PLATE}`, "Matricula: EF-34-GH", "Marca: RENAULT", "Documento para efeitos de teste"]]));
    assert.equal(status, 200);
    assert.equal(body.extraction.fields.plate.status, "ambiguous");
    assert.deepEqual(body.extraction.fields.plate.alternatives, [PLATE, "EF-34-GH"]);
  });

  test("não devolve dados pessoais nem o texto completo", async () => {
    const { body } = await send(textPdf([[...COMPLETE, "Nome FULANO FICTICIO", "Morada RUA FICTICIA 100"]]));
    assert.doesNotMatch(JSON.stringify(body), /FULANO|FICTICIA/);
  });

  test("falha do motor OCR: erro claro, sem resultado inventado", async (t) => {
    t.mock.method(VehicleDocumentOCRService.prototype, "createOcrWorker", async () => {
      throw new Error("motor indisponivel");
    });
    const { status, body } = await send(scannedPdf(["Marca: RENAULT"]));
    assert.equal(status, 503);
    assert.equal(body.code, "OCR_FAILED");
    assert.equal(body.extraction, undefined);
  });

  test("motor OCR bloqueado: termina por limite de tempo", async (t) => {
    process.env.OCR_TIMEOUT_MS = "300";
    t.after(() => { delete process.env.OCR_TIMEOUT_MS; });
    t.mock.method(VehicleDocumentOCRService.prototype, "createOcrWorker", async () => ({
      recognize: () => new Promise<never>(() => {}),
      terminate: async () => {},
    }));
    const { status, body } = await send(scannedPdf(["Marca: RENAULT"]));
    assert.equal(status, 504);
    assert.equal(body.code, "OCR_TIMEOUT");
  });

  test("limite de pedidos por conta", async (t) => {
    const limited = await createActiveTestUser(`ocrl${STAMP}`);
    emails.push(limited.email);
    process.env.OCR_EXTRACT_RATE_LIMIT = "1";
    t.after(() => { process.env.OCR_EXTRACT_RATE_LIMIT = "100000"; });
    const first = await send(textPdf([COMPLETE]), { auth: generateToken(limited.id) });
    const second = await send(textPdf([COMPLETE]), { auth: generateToken(limited.id) });
    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
    assert.equal(second.body.code, "OCR_RATE_LIMITED");
  });
});

describe("não guarda nada durante a leitura", () => {
  test("não cria ficheiros, documentos nem veículos", async () => {
    const filesBefore = uploadsSnapshot();
    const vehiclesBefore = await testPrisma.vehicle.count({ where: { userId } });
    const documentsBefore = await testPrisma.vehicleDocument.count();

    const { status } = await send(textPdf([COMPLETE]));

    assert.equal(status, 200);
    assert.deepEqual(uploadsSnapshot(), filesBefore);
    assert.equal(await testPrisma.vehicle.count({ where: { userId } }), vehiclesBefore);
    assert.equal(await testPrisma.vehicleDocument.count(), documentsBefore);
  });
});

describe("registo depois da leitura", () => {
  async function claimable(suffix: string) {
    const serial = `SX-OCR-${suffix}-${STAMP}`;
    serials.push(serial);
    const { code } = await createClaimableDevice(serial);
    return { serial, code };
  }

  function create(body: Record<string, unknown>, document?: Buffer | null) {
    return registerVehicle({ body, document, headers: authHeader(token) });
  }

  async function usedAt(serial: string) {
    return (await testPrisma.device.findUniqueOrThrow({ where: { serial } })).claimCodeUsedAt;
  }

  test("sem documento o registo não acontece e o código não é gasto", async () => {
    const { serial, code } = await claimable("NOD");
    const plate = `${STAMP.slice(0, 2)}-NN-${STAMP.slice(2, 4)}`;
    const response = await create({ brand: "SEAT", model: "IBIZA", plate, deviceSerial: serial, claimCode: code }, null);
    assert.equal(response.status, 400);
    assert.equal((response.body as { code: string }).code, "DOCUMENT_REQUIRED");
    assert.equal(await testPrisma.vehicle.count({ where: { plate } }), 0);
    assert.equal(await usedAt(serial), null);
  });

  test("um pedido JSON antigo, sem ficheiro, também é recusado", async () => {
    const { serial, code } = await claimable("JSN");
    const plate = `${STAMP.slice(0, 2)}-JJ-${STAMP.slice(2, 4)}`;
    const response = await httpRequest({
      method: "POST",
      path: "/api/vehicles",
      headers: authHeader(token),
      body: { brand: "SEAT", model: "IBIZA", plate, deviceSerial: serial, claimCode: code },
    });
    assert.equal(response.status, 400);
    assert.equal(await testPrisma.vehicle.count({ where: { plate } }), 0);
  });

  test("dados manuais iguais ao documento: cria o veículo e fica comparado", async () => {
    const { serial, code } = await claimable("MAN");
    const plate = `${STAMP.slice(0, 2)}-CD-${STAMP.slice(2, 4)}`;
    const response = await create({ brand: "seat", model: "Ibiza", plate, deviceSerial: serial, claimCode: code },
      textPdf([["CERTIFICADO DE TESTE", `Matricula: ${plate}`, "Marca: SEAT", "Modelo: IBIZA"]]));
    assert.equal(response.status, 201);
    const { vehicle } = response.body as { vehicle: { plate: string; verificationStatus: string } };
    assert.equal(vehicle.plate, plate);
    assert.equal(vehicle.verificationStatus, "VERIFIED");
  });

  test("dados diferentes do documento: não regista, mostra as diferenças e não gasta o código", async () => {
    const { serial, code } = await claimable("DIF");
    const plate = `${STAMP.slice(0, 2)}-DD-${STAMP.slice(2, 4)}`;
    const response = await create({ brand: "SEAT", model: "IBIZA", plate, deviceSerial: serial, claimCode: code },
      textPdf([["CERTIFICADO DE TESTE", "Matricula: EF-34-GH", "Marca: SEAT", "Modelo: IBIZA"]]));
    assert.equal(response.status, 422);
    const body = response.body as { code: string; rows: { field: string; result: string }[] };
    assert.equal(body.code, "DOCUMENT_MISMATCH");
    assert.equal(body.rows.find((row) => row.field === "plate")?.result, "mismatch");
    assert.equal(await testPrisma.vehicle.count({ where: { plate } }), 0);
    assert.equal(await usedAt(serial), null);
  });

  test("documento sem a matrícula não confirma o registo", async () => {
    const { serial, code } = await claimable("PAR");
    const plate = `${STAMP.slice(0, 2)}-PP-${STAMP.slice(2, 4)}`;
    const response = await create({ brand: "SEAT", model: "IBIZA", plate, deviceSerial: serial, claimCode: code },
      textPdf([["CERTIFICADO DE TESTE PARA O REGISTO", "Marca: SEAT", "Modelo: IBIZA"]]));
    assert.equal(response.status, 422);
    assert.equal((response.body as { code: string }).code, "DOCUMENT_UNCONFIRMED");
    assert.equal(await testPrisma.vehicle.count({ where: { plate } }), 0);
  });

  test("documento de outra coisa não confirma o registo", async () => {
    const { serial, code } = await claimable("OUT");
    const plate = `${STAMP.slice(0, 2)}-OO-${STAMP.slice(2, 4)}`;
    const response = await create({ brand: "SEAT", model: "IBIZA", plate, deviceSerial: serial, claimCode: code },
      textPdf([["Fatura numero 1234 referente a servicos prestados em outubro"]]));
    assert.equal(response.status, 422);
    assert.equal((response.body as { code: string }).code, "DOCUMENT_UNCONFIRMED");
  });

  test("leitura com dúvida mas igual ao indicado: regista como pendente, sem o dar por comparado", async () => {
    const { serial, code } = await claimable("UNC");
    const digit = STAMP.slice(-1);
    const plate = `UC-1${digit}-XY`;
    const response = await create({ brand: "SEAT", model: "IBIZA", plate, deviceSerial: serial, claimCode: code },
      textPdf([["CERTIFICADO DE TESTE", `Matricula: UC-I${digit}-XY`, "Marca: SEAT", "Modelo: IBIZA"]]));
    assert.equal(response.status, 201);
    assert.equal((response.body as { vehicle: { verificationStatus: string } }).vehicle.verificationStatus, "PENDING");
  });

  test("código errado é recusado antes de o documento ser lido", async (t) => {
    const read = t.mock.method(VehicleDocumentOCRService.prototype, "readPdf");
    const { serial } = await claimable("EAR");
    const response = await create({ brand: "SEAT", model: "IBIZA", plate: "ZZ-11-ZZ", deviceSerial: serial, claimCode: "AAAA-BBBB-CCCC-DDDD" });
    assert.equal(response.status, 403);
    assert.equal(read.mock.callCount(), 0);
  });

  test("falha do motor: não regista, não gasta o código", async (t) => {
    t.mock.method(VehicleDocumentOCRService.prototype, "createOcrWorker", async () => {
      throw new Error("motor indisponivel");
    });
    const { serial, code } = await claimable("ENG");
    const plate = `${STAMP.slice(0, 2)}-EE-${STAMP.slice(2, 4)}`;
    const response = await create({ brand: "SEAT", model: "IBIZA", plate, deviceSerial: serial, claimCode: code }, scannedPdf(["Marca: SEAT"]));
    assert.equal(response.status, 503);
    assert.equal(await testPrisma.vehicle.count({ where: { plate } }), 0);
    assert.equal(await usedAt(serial), null);
  });

  test("o PDF não autoriza a associação: sem código de associação é recusado", async () => {
    const { body } = await send(textPdf([COMPLETE]));
    const { fields } = body.extraction;
    const { serial } = await claimable("NOC");
    const response = await create({
      brand: fields.brand.value,
      model: fields.model.value,
      plate: fields.plate.value,
      deviceSerial: serial,
    });
    assert.equal(response.status, 400);
    assert.equal(await testPrisma.vehicle.count({ where: { plate: PLATE } }), 0);
  });

  test("um código errado também é recusado, mesmo com o documento lido", async () => {
    const { body } = await send(textPdf([COMPLETE]));
    const { fields } = body.extraction;
    const { serial } = await claimable("BAD");
    const response = await create({
      brand: fields.brand.value,
      model: fields.model.value,
      plate: fields.plate.value,
      deviceSerial: serial,
      claimCode: "AAAA-BBBB-CCCC-DDDD",
    });
    assert.equal(response.status, 403);
    assert.equal(await testPrisma.vehicle.count({ where: { plate: PLATE } }), 0);
  });

  test("dados lidos e corrigidos pelo utilizador criam o veículo pelo fluxo existente", async () => {
    const { body } = await send(textPdf([COMPLETE]));
    const { fields } = body.extraction;
    const { serial, code } = await claimable("OCR");

    // A leitura trouxe "CLIO" e o utilizador só acrescentou a alcunha, que não vem no documento.
    const response = await create({
      brand: fields.brand.value,
      model: fields.model.value,
      plate: fields.plate.value,
      color: fields.color.value,
      year: Number(fields.year.value),
      country: fields.country.value,
      nickname: "O meu carro",
      deviceSerial: serial,
      claimCode: code,
    }, textPdf([COMPLETE]));

    assert.equal(response.status, 201);
    const { vehicle } = response.body as { vehicle: { id: number; model: string; plate: string; year: number; nickname: string; verificationStatus: string; device: { serial: string } } };
    assert.equal(vehicle.model, "CLIO");
    assert.equal(vehicle.nickname, "O meu carro");
    assert.equal(vehicle.plate, PLATE);
    assert.equal(vehicle.year, 2016);
    assert.equal(vehicle.device.serial, serial);
    assert.equal(vehicle.verificationStatus, "VERIFIED");
  });

  test("avisa que a matrícula já está nesta conta", async () => {
    const { body } = await send(textPdf([COMPLETE]));
    assert.equal(body.extraction.alreadyRegistered, true);
  });

  test("não cria veículos duplicados", async () => {
    const { serial, code } = await claimable("DUP");
    const response = await create({ brand: "RENAULT", model: "CLIO", plate: PLATE, deviceSerial: serial, claimCode: code }, textPdf([COMPLETE]));
    assert.equal(response.status, 409);
    assert.equal((response.body as { code: string }).code, "PLATE_TAKEN");
    assert.equal(await testPrisma.vehicle.count({ where: { plate: PLATE } }), 1);
  });
});
