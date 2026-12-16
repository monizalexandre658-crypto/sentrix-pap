import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { VehicleDocumentExtractorService } from "../../src/services/verification/vehicle-document-extractor.service.js";

const extractor = new VehicleDocumentExtractorService();

// Mesma disposição de um Certificado de Matrícula português, com dados fictícios.
const CERTIFICATE = `REPÚBLICA CERTIFICADO DE MATRÍCULA
PORTUGUESA
Matrícula AB-12-CD Cor CINZENTO
Marca RENAULT Ano de Fabrico 2016
Modelo CLIO SPORT Cilindrada 1.461 cm3
Categoria Ligeiro Combustível Gasóleo
Nome FULANO FICTICIO TESTE Data da Matrícula 15/03/2016
Morada RUA FICTICIA, 100 Data do Documento 20/04/2018
N.º do Quadro VF1AB000000000001`;

describe("extractFields: documento completo", () => {
  const fields = extractor.extractFields(CERTIFICATE);

  test("identifica os campos do veículo em colunas na mesma linha", () => {
    assert.equal(fields.plate.value, "AB-12-CD");
    assert.equal(fields.plate.status, "identified");
    assert.equal(fields.brand.value, "RENAULT");
    assert.equal(fields.model.value, "CLIO SPORT");
    assert.equal(fields.color.value, "CINZENTO");
    assert.equal(fields.year.value, "2016");
    assert.equal(fields.vin.value, "VF1AB000000000001");
    assert.equal(fields.firstRegistrationDate.value, "2016-03-15");
    assert.equal(fields.country.value, "PT");
  });

  test("não devolve o nome nem a morada do proprietário", () => {
    const output = JSON.stringify(fields);
    assert.doesNotMatch(output, /FULANO|FICTICIA/);
  });
});

describe("matrícula", () => {
  test("aceita os quatro formatos portugueses", () => {
    for (const plate of ["AB-12-CD", "12-AB-34", "12-34-AB", "AB-12-34"]) {
      assert.equal(extractor.extractFields(`Matrícula: ${plate}`).plate.value, plate);
    }
  });

  test("corrige a confusão do OCR mas pede confirmação", () => {
    const { plate } = extractor.extractFields("Matricula: AB-I2-CD");
    assert.equal(plate.value, "AB-12-CD");
    assert.equal(plate.status, "uncertain");
    assert.match(plate.note ?? "", /AB-I2-CD/);
  });

  test("uma matrícula sem etiqueta nunca fica como certa", () => {
    const { plate } = extractor.extractFields("Documento do carro AB-12-CD em circulação");
    assert.equal(plate.value, "AB-12-CD");
    assert.equal(plate.status, "uncertain");
  });

  test("não confunde a data da matrícula com a matrícula", () => {
    const fields = extractor.extractFields("Data da Matrícula 15/03/2016");
    assert.equal(fields.plate.status, "missing");
    assert.equal(fields.firstRegistrationDate.value, "2016-03-15");
  });
});

describe("dados ambíguos", () => {
  test("duas matrículas diferentes ficam ambíguas, com as duas opções", () => {
    const { plate } = extractor.extractFields("Matrícula: AB-12-CD\nMatrícula: EF-34-GH");
    assert.equal(plate.status, "ambiguous");
    assert.deepEqual(plate.alternatives, ["AB-12-CD", "EF-34-GH"]);
  });

  test("o mesmo valor repetido não é ambíguo", () => {
    const { plate } = extractor.extractFields("Matrícula: AB-12-CD\nMatrícula AB 12 CD");
    assert.equal(plate.status, "identified");
  });
});

describe("campos em falta e leituras fracas", () => {
  test("não inventa campos que o documento não tem", () => {
    const fields = extractor.extractFields("Marca: SEAT");
    assert.equal(fields.brand.value, "SEAT");
    for (const key of ["plate", "model", "color", "year", "vin", "firstRegistrationDate", "country"] as const) {
      assert.equal(fields[key].value, null, key);
      assert.equal(fields[key].status, "missing", key);
    }
  });

  test("não encontra campos dentro de outras palavras nem em prosa", () => {
    const fields = extractor.extractFields("A decoração foi demarcada.\nA marca do carro é conhecida.\nCorrente elétrica.");
    assert.equal(fields.brand.status, "missing");
    assert.equal(fields.color.status, "missing");
  });

  test("baixa confiança do OCR torna os campos incertos", () => {
    const { brand } = extractor.extractFields("Marca: SEAT", 40);
    assert.equal(brand.value, "SEAT");
    assert.equal(brand.status, "uncertain");
  });

  test("recusa datas impossíveis ou no futuro", () => {
    assert.equal(extractor.extractFields("Data da Matrícula 31/02/2016").firstRegistrationDate.value, null);
    assert.equal(extractor.extractFields("Data da Matrícula 01/01/2999").firstRegistrationDate.value, null);
  });

  test("o ano deduzido da 1.ª matrícula pede confirmação", () => {
    const { year } = extractor.extractFields("Data da Matrícula 15/03/2016");
    assert.equal(year.value, "2016");
    assert.equal(year.status, "uncertain");
  });

  test("um VIN com letras proibidas pede confirmação", () => {
    const { vin } = extractor.extractFields("N.º do Quadro VF1AB00000O000001");
    assert.equal(vin.status, "uncertain");
  });
});

describe("Fase 1: estados e etiquetas", () => {
  test("matrícula sem algarismos fica visível como inválida, nunca confirmada", () => {
    const { plate } = extractor.extractFields("Matrícula: AA-CC-MC");
    assert.equal(plate.value, "AA-CC-MC");
    assert.equal(plate.status, "invalid");
    assert.equal(extractor.extract("Matrícula: AA-CC-MC\nMarca: SEAT").plate, null);
  });

  test("uma matrícula válida prevalece sobre uma leitura inválida", () => {
    const { plate } = extractor.extractFields("Matrícula: AA-CC-MC\nMatrícula: AA-12-MC");
    assert.equal(plate.value, "AA-12-MC");
    assert.equal(plate.status, "identified");
  });

  test("etiqueta presente com valor impossível fica ilegível, não em falta", () => {
    assert.equal(extractor.extractFields("Ano de fabrico: ####").year.status, "unreadable");
    assert.equal(extractor.extractFields("Data da matrícula: xx/yy").firstRegistrationDate.status, "unreadable");
    assert.equal(extractor.extractFields("Marca: SEAT").year.status, "missing");
  });

  test("lê 'Ano' e 'País' como etiquetas", () => {
    const fields = extractor.extractFields("Ano: 2026\nPaís: Portugal");
    assert.equal(fields.year.value, "2026");
    assert.equal(fields.year.status, "identified");
    assert.equal(fields.country.value, "PT");
    const foreign = extractor.extractFields("País: Espanha").country;
    assert.equal(foreign.value, "ESPANHA");
    assert.equal(foreign.status, "uncertain");
  });

  test("'ano' em prosa não é um campo", () => {
    assert.equal(extractor.extractFields("No ano de 2020 o carro foi vendido.").year.status, "missing");
  });

  test("etiquetas em coluna não recebem o valor de outra etiqueta", () => {
    const fields = extractor.extractFields("Matrícula\nMarca\nModelo\nAA-12-MC\nMERCEDES-BENZ\nG63");
    assert.equal(fields.model.value, null);
    assert.equal(fields.brand.value, null);
    assert.equal(fields.plate.status, "uncertain"); // só pela procura sem etiqueta
  });

  test("uma etiqueta sozinha continua a ler o valor da linha seguinte", () => {
    const fields = extractor.extractFields("Matrícula\nAB-12-CD\nMarca\nRENAULT");
    assert.equal(fields.plate.value, "AB-12-CD");
    assert.equal(fields.brand.value, "RENAULT");
  });

  test("linhas de marca de água não produzem campos", () => {
    const fields = extractor.extractFields("MODELO ILUSTRATIVO • SEM VALIDADE LEGAL\nMODELO ILUSTRATIVO — NÃO É UM DOCUMENTO OFICIAL\nModelo: G63");
    assert.equal(fields.model.value, "G63");
    assert.equal(fields.model.status, "identified");
    assert.equal(extractor.extractFields("MODELO ILUSTRATIVO • SEM VALIDADE LEGAL").model.status, "missing");
  });
});

describe("Fase 1: confiança por palavra do OCR", () => {
  const word = (text: string, confidence: number, x0: number) => ({ text, confidence, x0, x1: x0 + text.length * 20 });
  const line = (...words: ReturnType<typeof word>[]) => ({ height: 40, words });

  test("a média baixa da página não põe em dúvida um campo lido com confiança alta", () => {
    const lines = [line(word("Marca:", 95, 0), word("MERCEDES-BENZ", 96, 140)), line(word("Modelo:", 95, 0), word("G63", 92, 160))];
    const fields = extractor.extractFields("Marca: MERCEDES-BENZ\nModelo: G63", 62, lines);
    assert.equal(fields.brand.value, "MERCEDES-BENZ");
    assert.equal(fields.brand.status, "identified");
    assert.equal(fields.model.status, "identified");
  });

  test("o valor pára no ruído: espaço grande ou palavra quase ilegível", () => {
    const lines = [
      line(word("Modelo:", 95, 0), word("G63", 92, 160), word("SP", 61, 900)),
      line(word("Marca:", 95, 0), word("MERCEDES-BENZ", 96, 140), word("SIS", 30, 420)),
    ];
    const fields = extractor.extractFields("", 62, lines);
    assert.equal(fields.model.value, "G63");
    assert.equal(fields.brand.value, "MERCEDES-BENZ");
  });

  test("palavra do valor com confiança média fica por confirmar", () => {
    const fields = extractor.extractFields("", 90, [line(word("Cor:", 95, 0), word("Preta", 60, 100))]);
    assert.equal(fields.color.value, "Preta");
    assert.equal(fields.color.status, "uncertain");
  });

  test("valor ilegível ao lado da etiqueta fica 'unreadable'", () => {
    const fields = extractor.extractFields("", 90, [line(word("Marca:", 95, 0), word("ARES", 20, 140))]);
    assert.equal(fields.brand.status, "unreadable");
    assert.equal(fields.brand.value, null);
  });
});

describe("extract: verificação de veículos registados", () => {
  test("mantém o formato de resposta", () => {
    assert.deepEqual(extractor.extract(CERTIFICATE), {
      plate: "AB-12-CD",
      brand: "RENAULT",
      model: "CLIO SPORT",
      color: "CINZENTO",
      country: "PT",
    });
  });

  test("uma matrícula corrigida não serve para aprovar a verificação", () => {
    assert.equal(extractor.extract("Matricula: AB-I2-CD").plate, null);
  });

  test("continua a recusar texto vazio", () => {
    assert.throws(() => extractor.extract("   "), /não fornecido/);
  });
});
