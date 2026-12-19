// Testes da lógica pura, sem dependências novas. Correr com: npm run test
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseClaimPayload } from "../src/lib/claimPayload.ts";
import { describeLocationStatus, formatAge, getLocationState, pickLatestLocation } from "../src/lib/locationStatus.ts";
import { resolveVehicleColor } from "../src/lib/vehicleColor.ts";
import { buildHistorySegments, dayRange, formatDuration, lastDaysRange } from "../src/lib/locationHistory.ts";
import { resolveBrandLogo } from "../src/lib/brandLogo.ts";
import { buildAssistantHistory, type AssistantMessage } from "../src/lib/assistant.ts";
import { resolveVehicleModel } from "../src/lib/vehicleModel.ts";
import { buildReportRows, buildSmsLink, describeOwnerEmail, reportToText } from "../src/lib/emergencyReport.ts";
import type { EmergencyReport } from "../src/types/vehicle.ts";
import { latestCarEvent } from "../src/lib/carEvent.ts";
import { dismissToast, subscribeToasts, toast, type ToastItem } from "../src/lib/toast.ts";
import { buildOfflineStyle, isInsideOfflineMap } from "../src/lib/offlineMap.ts";
import {
  buildDocumentReview,
  checkDocumentFile,
  MAX_DOCUMENT_BYTES,
  needsExplicitConfirmation,
} from "../src/lib/documentExtraction.ts";
import type { DocumentField, VehicleDocumentExtraction } from "../src/types/vehicle.ts";
import {
  canonicalEvent, chainHash, genesisHash, verifyReportChain, headHashFromFragment, describeVerdict, reportMessage,
  type PublicReportPayload,
} from "../src/lib/eventChain.ts";
import { hasTheftReport, publicOrigin, REPORT_MAX_MS, theftReportPeriod } from "../src/lib/theftReport.ts";
import { Box3, Mesh, Vector3, type Material, type ShaderMaterial } from "three";
import { buildVehicle } from "../src/lib/vehicleGeometry.ts";
import { applyXray, createXrayFloor, tintXray, xrayTint } from "../src/lib/vehicleXray.ts";
import { inkFrames } from "../src/lib/inkReveal.ts";
import { readArchived, setArchived } from "../src/lib/archive.ts";
import { buildShape, type BodyType, type Era } from "../src/lib/vehicleShape.ts";

const NOW = Date.parse("2026-11-04T12:00:00.000Z");
const at = (agoMs: number) => new Date(NOW - agoMs).toISOString();
const place = (agoMs: number) => ({ latitude: 38.7, longitude: -9.1, measuredAt: at(agoMs) });

describe("parseClaimPayload", () => {
  const code = "ABCD-EFGH-JKMN-PQRS";

  test("aceita o formato SentriX", () => {
    assert.deepEqual(
      parseClaimPayload(`sentrix://claim?v=1&serial=SX-0001&code=${code}`),
      { serial: "SX-0001", code },
    );
  });

  test("recusa QR de outras origens e formatos", () => {
    for (const raw of [
      `https://sentrix.example/claim?v=1&serial=SX-0001&code=${code}`,
      `javascript:alert(1)`,
      `sentrix://outro?v=1&serial=SX-0001&code=${code}`,
      `sentrix://claim?v=2&serial=SX-0001&code=${code}`,
      `sentrix://claim?v=1&serial=SX-0001`,
      `sentrix://claim?v=1&code=${code}`,
      `sentrix://claim?v=1&serial=<b>&code=${code}`,
      `texto qualquer`,
      ``,
    ]) {
      assert.equal(parseClaimPayload(raw), null, raw);
    }
  });
});

describe("getLocationState", () => {
  test("sem posição fica indisponível", () => {
    assert.equal(getLocationState(null, NOW), "unavailable");
  });

  test("distingue recente de desatualizada pela hora da medição", () => {
    assert.equal(getLocationState(place(30_000), NOW, 120_000), "recent");
    assert.equal(getLocationState(place(3 * 3_600_000), NOW, 120_000), "stale");
  });

  test("coordenadas ou horas inválidas ficam inválidas", () => {
    assert.equal(getLocationState({ ...place(0), latitude: 95 }, NOW), "invalid");
    assert.equal(getLocationState({ ...place(0), longitude: Number.NaN }, NOW), "invalid");
    assert.equal(getLocationState({ ...place(0), measuredAt: "nada" }, NOW), "invalid");
    assert.equal(getLocationState(place(-3_600_000), NOW), "invalid");
  });
});

describe("formatAge", () => {
  test("usa singular e plural corretos", () => {
    assert.equal(formatAge(at(2_000), NOW), "há poucos segundos");
    assert.equal(formatAge(at(60_000), NOW), "há 1 minuto");
    assert.equal(formatAge(at(2 * 3_600_000), NOW), "há 2 horas");
    assert.equal(formatAge(at(86_400_000), NOW), "há 1 dia");
  });
});

describe("resolveVehicleColor", () => {
  test("converte nomes em português e usa cinzento quando não conhece", () => {
    assert.equal(resolveVehicleColor("Vermelho"), "#c0303a");
    assert.equal(resolveVehicleColor("azul marinho"), "#1c3a6e");
    assert.equal(resolveVehicleColor("#112233"), "#112233");
    assert.equal(resolveVehicleColor("arco-íris"), "#8a94a6");
    assert.equal(resolveVehicleColor(null), "#8a94a6");
  });

  test("reconhece mais cores, com e sem acentos", () => {
    assert.equal(resolveVehicleColor("Rosa"), "#e889b3");
    assert.equal(resolveVehicleColor("rosa choque"), "#d6338a");
    assert.equal(resolveVehicleColor("Dourado"), "#c9a44c");
    assert.equal(resolveVehicleColor("ouro"), "#c9a44c");
    assert.equal(resolveVehicleColor("Bordô"), "#6d1a2b");
    assert.equal(resolveVehicleColor("vermelho bordeaux"), "#6d1a2b");
    assert.equal(resolveVehicleColor("Roxo"), "#6b3fa0");
    assert.equal(resolveVehicleColor("lilás"), "#b39ddb");
    assert.equal(resolveVehicleColor("Bege"), "#d6c4a1");
    assert.equal(resolveVehicleColor("Champanhe"), "#d8c49a");
    assert.equal(resolveVehicleColor("Branco pérola"), "#efe9dc");
    assert.equal(resolveVehicleColor("cinzento chumbo"), "#3b4048");
    assert.equal(resolveVehicleColor("Verde tropa"), "#56653a");
    assert.equal(resolveVehicleColor("Turquesa"), "#1fa5a5");
    assert.equal(resolveVehicleColor("Bronze"), "#8c6a3f");
    assert.equal(resolveVehicleColor("Cobre"), "#b06b3d");
    assert.equal(resolveVehicleColor("Marrom"), "#6b4a32");
    assert.equal(resolveVehicleColor("PRETO"), "#1b1f27");
  });

  test("'claro' e 'escuro' ajustam a cor base", () => {
    const green = resolveVehicleColor("verde");
    assert.notEqual(resolveVehicleColor("verde escuro"), green);
    assert.notEqual(resolveVehicleColor("verde claro"), green);
    assert.ok(parseInt(resolveVehicleColor("verde escuro").slice(3, 5), 16) < parseInt(green.slice(3, 5), 16));
    assert.ok(parseInt(resolveVehicleColor("verde claro").slice(3, 5), 16) > parseInt(green.slice(3, 5), 16));
    // Um tom já escuro por natureza não é escurecido outra vez.
    assert.equal(resolveVehicleColor("azul marinho escuro"), "#1c3a6e");
  });
});

describe("modelo 3D do veículo", () => {
  const body = (brand: string, model: string) => resolveVehicleModel(brand, model).bodyType;

  test("o G63 usa o modelo próprio, escrito de várias formas", () => {
    for (const [brand, model] of [["Mercedes-Benz", "G63"], ["MERCEDES", "AMG G 63"], ["mercedes benz", "g-63"]]) {
      const info = resolveVehicleModel(brand, model);
      assert.equal(info.match, "exact", `${brand} ${model}`);
      assert.equal(info.url, "/models/mercedes-g63.glb");
    }
  });

  test("escolhe o tipo de carroçaria pelo modelo", () => {
    assert.equal(body("Toyota", "Corolla"), "hatchback");
    assert.equal(body("Toyota", "Corolla Touring Sports"), "estate");
    assert.equal(body("Toyota", "Yaris Cross"), "suv");
    assert.equal(body("Toyota", "RAV4"), "suv");
    assert.equal(body("Toyota", "Hilux"), "pickup");
    assert.equal(body("Renault", "Clio"), "hatchback");
    assert.equal(body("Renault", "Kangoo"), "van");
    assert.equal(body("Volkswagen", "Golf Variant"), "estate");
    assert.equal(body("VW", "Passat"), "sedan");
    assert.equal(body("BMW", "320d"), "sedan");
    assert.equal(body("BMW", "X5"), "suv");
    assert.equal(body("BMW", "M4"), "coupe");
    assert.equal(body("Mercedes-Benz", "A45"), "hatchback");
    assert.equal(body("Mercedes-Benz", "C 220 d"), "sedan");
    assert.equal(body("Mercedes-Benz", "GLC 300"), "suv");
    assert.equal(body("Mercedes-Benz", "Vito"), "van");
    assert.equal(body("Audi", "A4 Avant"), "estate");
    assert.equal(body("Audi", "Q3"), "suv");
    assert.equal(body("Peugeot", "3008"), "suv");
    assert.equal(body("Peugeot", "208"), "hatchback");
    assert.equal(body("Tesla", "Model 3"), "sedan");
    assert.equal(body("Porsche", "911 Carrera"), "coupe");
  });

  test("palavras do modelo valem para marcas sem catálogo", () => {
    assert.equal(body("Marca Desconhecida", "Modelo X Crossover"), "suv");
    assert.equal(body("Outra", "Wagon"), "estate");
  });

  test("marcas só de SUV não precisam do modelo", () => {
    assert.equal(body("Land Rover", ""), "suv");
    assert.equal(body("Jeep", "Renegade"), "suv");
  });

  test("sem modelo ou sem correspondência fica o genérico, dito com clareza", () => {
    const noModel = resolveVehicleModel("Toyota", "");
    assert.equal(noModel.match, "generic");
    assert.match(noModel.note, /Escreva o modelo/);
    const unknown = resolveVehicleModel("Toyota", "Xpto 9000");
    assert.equal(unknown.match, "generic");
    assert.match(unknown.note, /não reconhecido/);
  });

  test("modelo do catálogo: proporções reais, sem ficheiro, e a nota diz que não é o oficial", () => {
    const info = resolveVehicleModel("Toyota", "Corolla");
    assert.equal(info.match, "model");
    assert.equal(info.url, undefined);
    assert.ok(info.shape);
    assert.equal(info.shape.length, 4.37);
    assert.equal(info.note, "Representação com as proporções do Toyota Corolla. Não é o modelo oficial da marca.");
  });

  test("só pelo tipo de carroçaria, a nota diz o tipo com o artigo certo", () => {
    assert.match(resolveVehicleModel("Outra", "Berlina 2").note, /^Representa uma berlina, como o Outra Berlina 2/);
    assert.equal(resolveVehicleModel("Outra", "Berlina 2").match, "body");
  });

  test("o ano escolhe a geração e o estilo da época", () => {
    const old = resolveVehicleModel("Volkswagen", "Golf", 1980).shape!;
    const current = resolveVehicleModel("Volkswagen", "Golf", 2024).shape!;
    assert.equal(old.length, 3.7);
    assert.equal(old.era, "eighties");
    assert.equal(old.bumpers, "black");
    assert.equal(current.length, 4.28);
    assert.equal(current.era, "current");
    assert.ok(current.rimRatio > old.rimRatio, "jantes maiores nos carros atuais");
    assert.match(resolveVehicleModel("Volkswagen", "Golf", 1980).note, /Golf de 1980/);
    // Ano como texto (vem do formulário) e ano inválido.
    assert.equal(resolveVehicleModel("Volkswagen", "Golf", "1980").shape!.era, "eighties");
    assert.equal(resolveVehicleModel("Volkswagen", "Golf", "abc").shape!.era, "current");
  });

  test("Hummer: cada modelo com as suas proporções", () => {
    const h1 = resolveVehicleModel("Hummer", "H1").shape!;
    const h2 = resolveVehicleModel("Hummer", "H2").shape!;
    const ev = resolveVehicleModel("GMC", "Hummer EV").shape!;
    assert.equal(h1.width, 2.2);
    assert.equal(h1.flares, true);
    assert.equal(h2.spareWheel, true);
    assert.equal(ev.body, "pickup");
    assert.equal(resolveVehicleModel("Hummer", "").match, "model");
  });

  test("Audi: modelos e variantes", () => {
    assert.equal(body("Audi", "Q8"), "suv");
    assert.equal(body("Audi", "RS 6 Avant"), "estate");
    assert.equal(body("Audi", "e-tron GT"), "coupe");
    assert.equal(body("Audi", "TT"), "coupe");
    assert.equal(body("Audi", "A1"), "hatchback");
    assert.equal(body("Audi", "A8"), "sedan");
  });
});

describe("leitura de documento", () => {
  const present = (value: string): DocumentField => ({ value, status: "identified", alternatives: [], note: null });
  const absent = (): DocumentField => ({ value: null, status: "missing", alternatives: [], note: null });
  const extraction = (fields: Partial<VehicleDocumentExtraction["fields"]>): VehicleDocumentExtraction => ({
    source: "ocr",
    pages: 1,
    confidence: 90,
    recognized: true,
    alreadyRegistered: false,
    fields: {
      plate: absent(), brand: absent(), model: absent(), color: absent(),
      year: absent(), vin: absent(), firstRegistrationDate: absent(), country: absent(),
      ...fields,
    },
  });

  test("preenche o formulário e assinala só o que precisa de atenção", () => {
    const review = buildDocumentReview(extraction({
      brand: present("RENAULT"),
      plate: { value: "AB-12-CD", status: "uncertain", alternatives: [], note: "Confirme" },
    }));
    assert.equal(review.values.brand, "RENAULT");
    assert.equal(review.values.plate, "AB-12-CD");
    assert.equal(review.values.model, "");
    assert.deepEqual(Object.keys(review.flags).sort(), ["model", "plate"]);
  });

  test("um campo opcional em falta não incomoda o utilizador", () => {
    const { flags } = buildDocumentReview(extraction({ brand: present("A"), model: present("B"), plate: present("AB-12-CD") }));
    assert.deepEqual(flags, {});
    assert.equal(needsExplicitConfirmation(flags), false);
  });

  test("só exige confirmação quando há leituras com dúvida", () => {
    const missingOnly = buildDocumentReview(extraction({ brand: present("A"), model: present("B") }));
    assert.equal(needsExplicitConfirmation(missingOnly.flags), false);
    const ambiguous = buildDocumentReview(extraction({
      plate: { value: "AB-12-CD", status: "ambiguous", alternatives: ["AB-12-CD", "EF-34-GH"], note: null },
    }));
    assert.equal(needsExplicitConfirmation(ambiguous.flags), true);
  });

  test("matrícula com formato inválido fica assinalada e exige confirmação", () => {
    const review = buildDocumentReview(extraction({
      brand: present("A"), model: present("B"),
      plate: { value: "AA-CC-MC", status: "invalid", alternatives: [], note: "Não é um formato português" },
    }));
    assert.equal(review.values.plate, "AA-CC-MC");
    assert.deepEqual(Object.keys(review.flags), ["plate"]);
    assert.equal(needsExplicitConfirmation(review.flags), true);
  });

  test("um campo ilegível é assinalado, mesmo sendo opcional, e pede para preencher", () => {
    const review = buildDocumentReview(extraction({
      brand: present("A"), model: present("B"), plate: present("AB-12-CD"),
      color: { value: null, status: "unreadable", alternatives: [], note: null },
    }));
    assert.equal(review.values.color, "");
    assert.deepEqual(Object.keys(review.flags), ["color"]);
    assert.equal(needsExplicitConfirmation(review.flags), false);
  });

  test("valida o ficheiro antes de o enviar", () => {
    assert.equal(checkDocumentFile({ name: "a.pdf", type: "application/pdf", size: 1000 }), null);
    assert.match(checkDocumentFile({ name: "a.png", type: "image/png", size: 1000 }) ?? "", /PDF/);
    assert.match(checkDocumentFile({ name: "a.pdf", type: "application/pdf", size: 0 }) ?? "", /vazio/);
    assert.match(checkDocumentFile({ name: "a.pdf", type: "application/pdf", size: MAX_DOCUMENT_BYTES + 1 }) ?? "", /10 MB/);
  });
});

describe("mapa offline", () => {
  test("distingue posições dentro e fora da zona guardada", () => {
    assert.equal(isInsideOfflineMap(41.157, -8.629), true);
    assert.equal(isInsideOfflineMap(38.72, -9.14), false);
  });

  test("usa o ficheiro do próprio site, sem fontes externas de dados", () => {
    const style = buildOfflineStyle("http://192.168.1.47:5176");
    const source = Object.values(style.sources)[0] as { tiles: string[] };
    assert.deepEqual(source.tiles, ["http://192.168.1.47:5176/maps/porto/{z}/{x}/{y}.mvt"]);
    assert.equal(style.glyphs, undefined);
    assert.equal(style.sprite, undefined);
  });
});

describe("modelo 3D do veículo", () => {
  test("reconhece o G63 nas formas habituais de o escrever", () => {
    for (const [brand, model] of [
      ["Mercedes-Benz", "G63"],
      ["MERCEDES", "AMG G 63"],
      ["Mercedes-AMG", "G-63"],
      ["Mercedes Benz", "Classe G G63 AMG"],
    ]) {
      assert.equal(resolveVehicleModel(brand, model).url, "/models/mercedes-g63.glb", brand + " " + model);
    }
  });

  test("não confunde outros veículos com o G63", () => {
    for (const [brand, model] of [
      ["Mercedes-Benz", "GT63"],
      ["Mercedes-Benz", "C63"],
      ["Mercedes-Benz", "GLC"],
      ["Volvo", "G63"],
      ["Volvo", "FH16"],
    ]) {
      // Podem ter um tipo de carroçaria, mas nunca o modelo próprio do G63.
      assert.notEqual(resolveVehicleModel(brand, model).url, "/models/mercedes-g63.glb", brand + " " + model);
      assert.notEqual(resolveVehicleModel(brand, model).match, "exact", brand + " " + model);
    }
  });
});

describe("pickLatestLocation", () => {
  const SERVER_NOW = NOW;
  const newer = place(60_000);
  const older = place(3_600_000);
  const invalid = { latitude: 200, longitude: 0, measuredAt: at(1_000) };
  const future = place(-3_600_000);

  test("uma posição mais antiga não substitui uma mais recente", () => {
    assert.equal(pickLatestLocation(newer, older, SERVER_NOW), newer);
  });

  test("uma posição mais recente avança", () => {
    assert.equal(pickLatestLocation(older, newer, SERVER_NOW), newer);
  });

  test("dados inválidos ou com data no futuro não apagam uma posição válida", () => {
    assert.equal(pickLatestLocation(newer, invalid, SERVER_NOW), newer);
    assert.equal(pickLatestLocation(newer, future, SERVER_NOW), newer);
  });

  test("sem posição válida anterior, os dados inválidos ficam visíveis como inválidos", () => {
    assert.equal(pickLatestLocation(null, invalid, SERVER_NOW), invalid);
  });

  test("uma resposta sem posição limpa a posição", () => {
    assert.equal(pickLatestLocation(newer, null, SERVER_NOW), null);
  });
});

describe("describeLocationStatus", () => {
  const base = { loading: false, hasError: false, now: NOW };
  const stalePlace = place(4 * 3_600_000);

  test("distingue os seis estados", () => {
    const kinds = [
      describeLocationStatus({ ...base, location: null, state: "unavailable", loading: true }),
      describeLocationStatus({ ...base, location: place(30_000), state: "recent" }),
      describeLocationStatus({ ...base, location: stalePlace, state: "stale" }),
      describeLocationStatus({ ...base, location: null, state: "unavailable" }),
      describeLocationStatus({ ...base, location: { latitude: 200, longitude: 0, measuredAt: at(0) }, state: "invalid" }),
      describeLocationStatus({ ...base, location: null, state: "unavailable", hasError: true }),
    ].map((status) => status.kind);
    assert.deepEqual(kinds, ["loading", "recent", "stale", "unavailable", "invalid", "error"]);
  });

  test("a última posição nunca é apresentada como atual", () => {
    const status = describeLocationStatus({ ...base, location: stalePlace, state: "stale" });
    assert.equal(status.title, "Localização desatualizada");
    assert.match(status.detail, /há 4 horas/);
    assert.match(status.detail, /não ser a posição atual/);
  });

  test("um erro de rede avisa que a posição apresentada pode ser antiga", () => {
    const status = describeLocationStatus({ ...base, location: place(30_000), state: "recent", hasError: true });
    assert.equal(status.kind, "error");
    assert.match(status.detail, /pode não ser a atual/);
  });

  test("a recarregar com uma posição já conhecida não volta ao estado de carregamento", () => {
    const status = describeLocationStatus({ ...base, location: place(30_000), state: "recent", loading: true });
    assert.equal(status.kind, "recent");
  });
});

describe("relatório de emergência", () => {
  const report: EmergencyReport = {
    kind: "SOS",
    title: "Relatório de SOS",
    generatedAt: "2026-11-05T10:00:00.000Z",
    ownerName: "Pessoa Teste",
    vehicle: { brand: "Mercedes-Benz", model: "G63", plate: "AB-12-CD" },
    deviceSerial: "SX-0001",
    location: { status: "LAST_KNOWN", label: "Última localização conhecida", latitude: 41.15, longitude: -8.62, measuredAt: "2026-11-05T06:00:00.000Z", mapUrl: "https://www.openstreetmap.org/?mlat=41.15" },
    nearestPlace: { label: "Hospital mais próximo", place: { name: "Hospital Teste", address: null, latitude: 41.16, longitude: -8.63, distanceKm: 1.4, mapUrl: "https://www.openstreetmap.org/?mlat=41.16" }, note: "Distância em linha reta." },
    delivery: { ownerEmail: "QUEUED", ownerAddress: "pessoa@example.com", emergencyPhone: "+351 910 000 000", smsText: "SentriX SOS & ajuda" },
  };

  test("inclui todos os campos pedidos", () => {
    const labels = buildReportRows(report).map((row) => row.label);
    assert.deepEqual(labels, ["Proprietário", "Marca", "Modelo", "Matrícula", "Número de série", "Última localização conhecida", "Latitude", "Longitude", "Hospital mais próximo"]);
  });

  test("as coordenadas aparecem em linhas próprias, com 5 casas decimais", () => {
    const rows = buildReportRows(report);
    assert.equal(rows.find((r) => r.label === "Latitude")?.value, "41.15000");
    assert.equal(rows.find((r) => r.label === "Longitude")?.value, "-8.62000");
    assert.match(rows.find((r) => r.label === "Hospital mais próximo")?.note ?? "", /41\.16000, -8\.63000/);
  });

  test("sem localização nem local, diz isso em vez de inventar", () => {
    const rows = buildReportRows({
      ...report,
      deviceSerial: null,
      location: { status: "NONE", label: "Localização", latitude: null, longitude: null, measuredAt: null, mapUrl: null },
      nearestPlace: { label: "Hospital mais próximo", place: null, note: "" },
    });
    assert.equal(rows[4].value, "Sem dispositivo associado");
    assert.equal(rows[5].value, "Sem localização disponível");
    assert.equal(rows[6].value, "Não identificado");
  });

  test("o texto copiado inclui a distância e a ligação", () => {
    const text = reportToText(report);
    assert.ok(text.includes("Hospital Teste (1.4 km · 41.16000, -8.63000)"));
    assert.ok(text.includes("Latitude: 41.15000"));
    assert.match(text, /openstreetmap/);
  });

  test("o SMS leva o número limpo e o texto codificado", () => {
    assert.equal(buildSmsLink("+351 910 000 000", "SentriX SOS & ajuda"), "sms:+351910000000?&body=SentriX%20SOS%20%26%20ajuda");
  });

  test("não diz que o email foi entregue quando só está em envio", () => {
    const text = describeOwnerEmail(report);
    assert.match(text, /em envio/);
    assert.doesNotMatch(text, /entregue|recebido/);
  });
});

describe("SENTRIX IA", () => {
  test("só envia as últimas mensagens, mantendo a pergunta atual", () => {
    const messages: AssistantMessage[] = Array.from({ length: 9 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: String(index),
    }));
    const history = buildAssistantHistory(messages);
    assert.equal(history.length, 6);
    assert.equal(history.at(-1)?.content, "8");
  });
});

describe("símbolo da marca", () => {
  test("reconhece a marca escrita de formas diferentes", () => {
    for (const brand of ["MERCEDES", "Mercedes-Benz", "mercedes benz", "Mercedes-AMG"]) {
      assert.equal(resolveBrandLogo(brand).url, "/brands/mercedes.svg", brand);
    }
    assert.equal(resolveBrandLogo("Citroën").url, "/brands/citroen.svg");
    assert.equal(resolveBrandLogo("VW").url, "/brands/volkswagen.svg");
    assert.equal(resolveBrandLogo("Škoda").url, "/brands/skoda.svg");
  });

  test("marca sem símbolo mostra a inicial, nunca um logótipo errado", () => {
    assert.deepEqual(resolveBrandLogo("Lexus"), { url: null, name: "Lexus", initial: "L" });
    assert.equal(resolveBrandLogo("Marca Inventada").url, null);
  });
});

describe("cor do veículo", () => {
  test("reconhece as formas femininas", () => {
    assert.equal(resolveVehicleColor("PRETA"), resolveVehicleColor("Preto"));
    assert.equal(resolveVehicleColor("Branca"), resolveVehicleColor("Branco"));
    assert.equal(resolveVehicleColor("Prateada"), resolveVehicleColor("Prata"));
    assert.equal(resolveVehicleColor("Azul escura"), resolveVehicleColor("Azul escuro"));
  });
});

describe("histórico: percursos e paragens", () => {
  const start = Date.parse("2026-11-05T08:00:00.000Z");
  const point = (minutes: number, latitude: number, source?: string) => ({
    latitude,
    longitude: -8.6,
    measuredAt: new Date(start + minutes * 60_000).toISOString(),
    source,
  });

  test("separa um percurso, uma paragem e outro percurso", () => {
    const segments = buildHistorySegments([
      point(0, 41.1), point(2, 41.11), point(4, 41.12),
      point(5, 41.13), point(15, 41.13),
      point(17, 41.14), point(19, 41.15),
    ]);
    assert.deepEqual(segments.map((segment) => segment.type), ["trip", "stop", "trip"]);
    assert.equal(segments[1].durationMs, 10 * 60_000);
  });

  test("calcula a distância aproximada", () => {
    const [trip] = buildHistorySegments([point(0, 41.1), point(2, 41.11)]);
    assert.equal(trip.type, "trip");
    if (trip.type === "trip") assert.equal(trip.distanceKm, 1.1);
  });

  test("ordena por hora de medição, mesmo que cheguem fora de ordem", () => {
    const [trip] = buildHistorySegments([point(2, 41.11), point(0, 41.1)]);
    if (trip.type === "trip") assert.equal(trip.points[0].latitude, 41.1);
  });

  test("ignora posições inseridas à mão", () => {
    const segments = buildHistorySegments([point(0, 41.1), point(1, 42, "MANUAL"), point(2, 41.11)]);
    assert.equal(segments.length, 1);
    if (segments[0].type === "trip") assert.equal(segments[0].points.length, 2);
  });

  test("assinala intervalos sem dados, sem inventar uma paragem", () => {
    const [trip] = buildHistorySegments([point(0, 41.1), point(30, 41.2)]);
    assert.equal(trip.type, "trip");
    if (trip.type === "trip") assert.equal(trip.hasGaps, true);
  });

  test("sem posições, ou com uma só, não há percurso", () => {
    assert.deepEqual(buildHistorySegments([]), []);
    assert.deepEqual(buildHistorySegments([point(0, 41.1)]), []);
  });

  test("formata durações e períodos", () => {
    assert.equal(formatDuration(5 * 60_000), "5 min");
    assert.equal(formatDuration(120 * 60_000), "2 h");
    assert.equal(formatDuration(95 * 60_000), "1 h 35 min");
    const day = dayRange(new Date(2026, 10, 5, 15));
    assert.equal(day.to.getTime() - day.from.getTime(), 24 * 3_600_000);
    const week = lastDaysRange(7, new Date(2026, 10, 5, 15));
    assert.equal(week.from.getDate(), 30);
    assert.equal(week.to.getDate(), 6);
  });
});

// ── Motor de modos ──────────────────────────────────────────────────────────
import { ABSENCE_DURATIONS, buildModeRequest, describeMode, formatRadius, modeNeedsPin, WORKSHOP_DURATIONS, type ModeForm } from "../src/lib/vehicleMode.ts";
import type { VehicleModeView } from "../src/types/vehicle.ts";

describe("vehicleMode", () => {
  const form = (o: Partial<ModeForm>): ModeForm => ({ mode: "PROTECTED", durationMin: null, useZone: false, radiusM: 1000, pin: "", ...o });
  const center = { latitude: 41.15, longitude: -8.61 };

  test("durações: Oficina de 10 min a 7 dias; Ausência longa com 3 dias", () => {
    assert.deepEqual(WORKSHOP_DURATIONS.map((d) => d.minutes), [10, 15, 20, 30, 40, 60, 240, 480, 1440, 4320, 10080]);
    assert.deepEqual(ABSENCE_DURATIONS.map((d) => d.minutes), [null, 4320, 10080, 20160, 43200]);
  });

  test("só a Oficina pede o PIN", () => {
    assert.equal(modeNeedsPin("WORKSHOP"), true);
    assert.equal(modeNeedsPin("PROTECTED"), false);
    assert.equal(modeNeedsPin("LONG_ABSENCE"), false);
  });

  test("Protegido e Ausência longa sem PIN; a duração da ausência é opcional", () => {
    assert.deepEqual(buildModeRequest(form({ pin: "123456" }), center), { ok: true, body: { mode: "PROTECTED" } });
    assert.deepEqual(buildModeRequest(form({ mode: "LONG_ABSENCE" }), null), { ok: true, body: { mode: "LONG_ABSENCE" } });
    assert.deepEqual(buildModeRequest(form({ mode: "LONG_ABSENCE", durationMin: 10080 }), null),
      { ok: true, body: { mode: "LONG_ABSENCE", durationMin: 10080 } });
  });

  test("Oficina: duração e PIN obrigatórios; zona centrada na posição", () => {
    assert.equal(buildModeRequest(form({ mode: "WORKSHOP", pin: "123456" }), center).ok, false);
    assert.equal(buildModeRequest(form({ mode: "WORKSHOP", durationMin: 60, pin: "12345" }), center).ok, false);
    assert.equal(buildModeRequest(form({ mode: "WORKSHOP", durationMin: 60, pin: "12a456" }), center).ok, false);
    assert.deepEqual(buildModeRequest(form({ mode: "WORKSHOP", durationMin: 60, pin: "123456" }), center),
      { ok: true, body: { mode: "WORKSHOP", durationMin: 60, pin: "123456" } });
    assert.deepEqual(buildModeRequest(form({ mode: "WORKSHOP", durationMin: 240, useZone: true, radiusM: 300, pin: "123456" }), center),
      { ok: true, body: { mode: "WORKSHOP", durationMin: 240, zone: { ...center, radiusM: 300 }, pin: "123456" } });
    const noPos = buildModeRequest(form({ mode: "WORKSHOP", durationMin: 60, useZone: true, pin: "123456" }), null);
    assert.equal(noPos.ok, false);
  });

  test("descrição do estado", () => {
    const base: VehicleModeView = {
      mode: "PROTECTED", label: "Protegido", version: 0, since: null, expiresAt: null, zone: null, zoneOutside: false,
      theftActive: false, device: { appliedVersion: null, appliedAt: null, inSync: true },
    };
    const p = describeMode(base, NOW);
    assert.equal(p.chip, "Modo: Protegido");
    assert.equal(p.tone, "ok");
    assert.equal(p.detail, "aplicado no dispositivo");
    assert.equal(p.pending, false);
    // Protegido é sempre verde, mesmo à espera do dispositivo.
    const pw = describeMode({ ...base, version: 3, device: { appliedVersion: 1, appliedAt: null, inSync: false } }, NOW);
    assert.equal(pw.tone, "ok");
    assert.equal(pw.pending, true);
    assert.match(pw.detail, /à espera do dispositivo/);
    const w = describeMode({ ...base, mode: "WORKSHOP", version: 2, expiresAt: at(-60 * 60_000),
      zone: { latitude: 0, longitude: 0, radiusM: 1000 }, device: { appliedVersion: 1, appliedAt: null, inSync: false } }, NOW);
    assert.equal(w.chip, "Modo: Oficina");
    assert.equal(w.tone, "workshop");                  // à espera do dispositivo não muda a cor
    assert.equal(w.pending, true);
    assert.match(w.detail, /^até .* · zona de 1 km · à espera do dispositivo$/);
    const out = describeMode({ ...base, mode: "WORKSHOP", expiresAt: at(-60_000), zone: { latitude: 0, longitude: 0, radiusM: 300 }, zoneOutside: true }, NOW);
    assert.match(out.detail, /zona de 300 m \(fora da zona\)/);
    assert.equal(out.tone, "warning");
    const late = describeMode({ ...base, mode: "LONG_ABSENCE", expiresAt: at(1000) }, NOW);
    assert.match(late.detail, /prazo terminado/);
    assert.equal(late.tone, "info");
    assert.equal(formatRadius(5000), "5 km");
    assert.equal(formatRadius(300), "300 m");
  });
});

describe("caixa negra verificável (verificação no browser)", () => {
  const ev = {
    eventId: 42, type: "IGNITION_WITHOUT_KEY", source: "DEVICE", occurredAt: "2026-11-21T09:30:00.000Z",
    latitude: 41.15, longitude: -8.61, speed: null, previousTrustState: null, newTrustState: null,
    metadata: { extra: { ownerPresent: true, mode: "PROTECTED", alert: true }, eventId: "ev-1", sequenceNumber: 7 },
  };

  test("vetor fixo igual ao do servidor", async () => {
    assert.equal(await genesisHash(7), "2e8f27ca074ca5287569e891e4a9db48a594e31b9de3641d7dc0e3c41be8263a");
    assert.equal(canonicalEvent(7, 1, ev),
      '["SXE1",7,1,42,"IGNITION_WITHOUT_KEY","DEVICE","2026-11-21T09:30:00.000Z",41.15,-8.61,null,null,null,{"eventId":"ev-1","extra":{"alert":true,"mode":"PROTECTED","ownerPresent":true},"sequenceNumber":7}]');
    assert.equal(await chainHash(await genesisHash(7), 7, 1, ev), "e38236ace957edab18d91a3656250fa4343659dcd2034e37d0cb429f45c315f2");
  });

  async function payload(n: number): Promise<PublicReportPayload> {
    let prev = await genesisHash(7);
    const first = prev;
    const events = [];
    for (let s = 1; s <= n; s++) {
      const e = { ...ev, eventId: 100 + s, latitude: 41 + s / 100 };
      const h = await chainHash(prev, 7, s, e);
      events.push({ seq: s, sealHash: h, ...e });
      prev = h;
    }
    return {
      report: { token: "t".repeat(22), vehicleId: 7, plate: "AA-00-AA", brand: "B", model: "M", periodStart: "", periodEnd: "",
        fromSeq: 1, toSeq: n, prevHash: first, headHash: prev, createdAt: "2026-11-21T10:00:00.000Z", signature: "", signerKeyId: "", publicKey: null },
      events,
    };
  }

  test("íntegro; alterado; apagado; reescrito no servidor (o QR denuncia)", async () => {
    const p = await payload(4);
    const head = p.report.headHash;
    assert.deepEqual(await verifyReportChain(p, head), { ok: true, headHash: head });
    const altered = structuredClone(p); altered.events[2].latitude = 38.7;
    assert.deepEqual(await verifyReportChain(altered, head), { ok: false, reason: "ALTERED_EVENT", seq: 3 });
    const missing = structuredClone(p); missing.events[1] = { seq: 2, sealHash: p.events[1].sealHash, missing: true };
    assert.deepEqual(await verifyReportChain(missing, head), { ok: false, reason: "MISSING_EVENT", seq: 2 });
    const gap = structuredClone(p); gap.events.splice(1, 1);
    assert.equal((await verifyReportChain(gap, head) as { reason: string }).reason, "GAP");
    const forged = await payload(4); forged.events[0].type = "IGNITION_OFF";
    let prev = forged.report.prevHash;
    for (const e of forged.events) { e.sealHash = await chainHash(prev, 7, e.seq, e as never); prev = e.sealHash; }
    forged.report.headHash = prev;
    assert.equal((await verifyReportChain(forged)).ok, true);
    assert.deepEqual(await verifyReportChain(forged, head), { ok: false, reason: "QR_MISMATCH" });
    assert.equal(describeVerdict({ ok: false, reason: "ALTERED_EVENT", seq: 3 }).title, "Adulterado");
    assert.match(describeVerdict({ ok: true, headHash: head }).detail, /não foram alterados/);
  });

  test("hash do QR no fragmento e mensagem assinada", () => {
    const h = "a".repeat(64);
    assert.equal(headHashFromFragment(`#h=${h}`), h);
    assert.equal(headHashFromFragment(`#x=1&h=${h}`), h);
    assert.equal(headHashFromFragment("#h=zzz"), undefined);
    assert.equal(headHashFromFragment(""), undefined);
    assert.equal(reportMessage({ token: "T", vehicleId: 7, plate: "P", fromSeq: 1, toSeq: 2, prevHash: "a", headHash: "b", createdAt: "c" }),
      ["SXR1", "T", "7", "P", "1", "2", "a", "b", "c"].join("\n"));
  });
});

describe("relatório verificável do roubo", () => {
  const declared = new Date("2026-11-20T10:00:00.000Z");

  test("período começa 24 h antes da declaração e acaba agora", () => {
    const now = new Date("2026-11-20T12:00:00.000Z");
    const p = theftReportPeriod(declared, now);
    assert.equal(p.from.toISOString(), "2026-11-19T10:00:00.000Z");
    assert.equal(p.to.toISOString(), now.toISOString());
    assert.equal(p.clamped, false);
  });

  test("roubo com mais de 31 dias: ficam os últimos 31 dias (limite do servidor)", () => {
    const now = new Date("2026-12-25T10:00:00.000Z");
    const p = theftReportPeriod(declared, now);
    assert.equal(p.to.getTime() - p.from.getTime(), REPORT_MAX_MS);
    assert.equal(p.clamped, true);
    // Exatamente no limite ainda não corta.
    const edge = new Date(declared.getTime() - 24 * 3600_000 + REPORT_MAX_MS);
    assert.equal(theftReportPeriod(declared, edge).clamped, false);
  });

  test("só conta um relatório criado depois de declarar, que cubra a declaração e não retirado", () => {
    const ok = { periodStart: "2026-11-19T10:00:00.000Z", createdAt: "2026-11-20T10:05:00.000Z", revokedAt: null };
    assert.equal(hasTheftReport([ok], declared), true);
    assert.equal(hasTheftReport([], declared), false);
    assert.equal(hasTheftReport([{ ...ok, revokedAt: "2026-11-20T11:00:00.000Z" }], declared), false);
    assert.equal(hasTheftReport([{ ...ok, createdAt: "2026-11-20T09:59:59.000Z" }], declared), false);   // de antes do roubo
    assert.equal(hasTheftReport([{ ...ok, periodStart: "2026-11-20T10:00:01.000Z" }], declared), false); // não cobre a declaração
    assert.equal(hasTheftReport([{ ...ok, createdAt: declared.toISOString(), periodStart: declared.toISOString() }], declared), true);
  });

  test("origem do QR: a configurada (site) ou a atual", () => {
    assert.equal(publicOrigin("https://sentrix.pt/", "https://localhost"), "https://sentrix.pt");
    assert.equal(publicOrigin("https://192.168.1.47:5176", "https://localhost"), "https://192.168.1.47:5176");
    assert.equal(publicOrigin(undefined, "http://localhost:5173"), "http://localhost:5173");
    assert.equal(publicOrigin("", "http://localhost:5173"), "http://localhost:5173");
    assert.equal(publicOrigin("sentrix.pt", "http://localhost:5173"), "http://localhost:5173");          // sem protocolo
    assert.equal(publicOrigin("https://sentrix.pt/app", "http://localhost:5173"), "http://localhost:5173"); // com caminho
  });
});

describe("modelo 3D construído no navegador", () => {
  const bodies: BodyType[] = ["sedan", "hatchback", "estate", "coupe", "suv", "van", "pickup"];
  const eras: Era[] = ["classic", "eighties", "nineties", "modern", "current"];

  function zones(mesh: Mesh): Map<string, number> {
    const list = mesh.material as Material[];
    const out = new Map<string, number>();
    for (const g of mesh.geometry.groups) {
      const name = list[g.materialIndex ?? 0].name;
      out.set(name, (out.get(name) ?? 0) + g.count / 3);
    }
    return out;
  }

  test("todas as carroçarias e épocas: sem coordenadas inválidas, medidas certas e zonas pintadas", () => {
    for (const body of bodies) {
      for (const era of eras) {
        for (const opts of [{}, { boxy: true, spare: true, flares: true, slats: true, steps: true }]) {
          const shape = buildShape(body, era, opts);
          const mesh = buildVehicle(shape).getObjectByName("Body") as Mesh;
          const tag = `${body}/${era}/${Object.keys(opts).length ? "extras" : "base"}`;
          const pos = mesh.geometry.getAttribute("position").array;
          assert.ok(Array.from(pos).every(Number.isFinite), `${tag}: coordenadas inválidas`);
          const size = new Box3().setFromObject(mesh).getSize(new Vector3());
          assert.ok(Math.abs(size.x - shape.length) / shape.length < 0.02, `${tag}: comprimento ${size.x}`);
          assert.ok(Math.abs(size.z - shape.width) / shape.width < 0.06, `${tag}: largura ${size.z}`);
          assert.ok(Math.abs(size.y - (shape.height - shape.clearance)) < 0.12, `${tag}: altura ${size.y}`);
          const z = zones(mesh);
          for (const need of ["SentrixBody", "Glass", "Taillight"]) {
            assert.ok((z.get(need) ?? 0) > 0, `${tag}: falta a zona ${need}`);
          }
          // Farol: lente acesa, ou (carros recentes) linha diurna LED com corpo escuro; os redondos são peças à parte.
          if (shape.lights !== "round") {
            const lit = (z.get("Headlight") ?? 0) + (z.get("DaytimeLED") ?? 0);
            assert.ok(lit > 0, `${tag}: farol sem luz`);
            if ((z.get("DaytimeLED") ?? 0) > 0) assert.ok((z.get("HeadlightHousing") ?? 0) > 0, `${tag}: farol LED sem corpo`);
          }
        }
      }
    }
  });

  test("raio-X: em todas as carroçarias, a mecânica e as peças da SentriX ficam dentro do carro", () => {
    for (const body of bodies) {
      for (const era of eras) {
        const tag = `${body}/${era}`;
        const shape = buildShape(body, era);
        const model = buildVehicle(shape);
        const outside = new Box3().setFromObject(model);
        const parts = applyXray(model, "#c0303a", shape);
        const [, inner] = model.children;
        const inside = new Box3();
        inner.traverse((node) => {
          if (!(node instanceof Mesh)) return;
          assert.ok(Array.from(node.geometry.getAttribute("position").array as Float32Array).every(Number.isFinite), `${tag}: coordenadas inválidas`);
          inside.expandByObject(node);
        });
        assert.ok(outside.containsBox(inside), `${tag}: a mecânica sai do carro`);
        for (const [name, point] of Object.entries(parts)) assert.ok(outside.containsPoint(point), `${tag}: ${name} fora do carro`);
        assert.ok(parts.radar.y > parts.device.y && parts.power.x > parts.device.x, `${tag}: peças no sítio errado`);
      }
    }
  });

  test("raio-X: a cor do carro nota-se no vidro e o reflexo acompanha", () => {
    assert.ok(xrayTint("#c0303a").r > xrayTint("#2a6fdb").r);
    const spread = (c: { r: number; g: number; b: number }) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
    assert.ok(xrayTint("#000000").g > 0.12, "um carro preto vê-se no fundo escuro");
    assert.ok(xrayTint("#000000", true).g < 0.01, "e fica preto no fundo claro");
    assert.ok(spread(xrayTint("#808080")) < 0.01, "um carro cinzento não fica azulado");
    assert.ok(xrayTint("#ffffff", true).g < 0.5, "um carro branco vê-se no fundo claro");
    const shape = buildShape("sedan", "current");
    const model = buildVehicle(shape);
    applyXray(model, "#2a6fdb", shape);
    model.add(createXrayFloor(model, 0, shape.length));
    tintXray(model, "#c0303a");
    const tints: number[] = [];
    model.traverse((node) => {
      if (node instanceof Mesh && (node.material as Material).name === "SentrixBody") tints.push((node.material as ShaderMaterial).uniforms.uColor.value.r);
    });
    assert.equal(tints.length, 2);
    assert.ok(tints.every((r) => r === xrayTint("#c0303a").r));
  });

  test("normais para fora e cavas das rodas abertas", () => {
    const shape = buildShape("sedan", "current");
    const mesh = buildVehicle(shape).getObjectByName("Body") as Mesh;
    const pos = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.getIndex()!;
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3();
    let outward = 0, total = 0, inArch = 0;
    const frontAxle = shape.length / 2 - (shape.length - shape.wheelbase) * 0.46;
    for (let i = 0; i < index.count; i += 3) {
      a.fromBufferAttribute(pos, index.getX(i));
      b.fromBufferAttribute(pos, index.getX(i + 1));
      c.fromBufferAttribute(pos, index.getX(i + 2));
      const center = a.clone().add(b).add(c).divideScalar(3);
      n.subVectors(b, a).cross(new Vector3().subVectors(c, a)).normalize();
      // Faces dos lados: a normal aponta para o mesmo lado (z) em que a face está.
      if (Math.abs(center.z) > shape.width * 0.3 && Math.abs(n.z) > 0.5) {
        total++;
        if (Math.sign(n.z) === Math.sign(center.z)) outward++;
      }
      if (Math.hypot(center.x - frontAxle, center.y - shape.wheelRadius) < shape.wheelRadius * 0.9 && Math.abs(center.z) > shape.width * 0.4) inArch++;
    }
    assert.ok(total > 100);
    assert.ok(outward / total > 0.98, `normais para fora: ${outward}/${total}`);
    assert.equal(inArch, 0, "a carroçaria não pode tapar a roda da frente");
  });
});

// ── Chave do telemóvel: o protocolo tem de ser byte a byte igual ao firmware (sxk_wire / sxk_phonekey) ──
import { createHash, createHmac } from "node:crypto";
import {
  advertisedName, buildProofMessage, contextFromPosition, decodeChallenge, encodeProof, hexToBytes, NO_CONTEXT,
  base64ToBytes, bytesToBase64,
} from "../src/lib/phoneKeyProtocol.ts";

describe("phoneKeyProtocol", () => {
  // Vetor gerado pela app e aceite pelo verificador do firmware (KeyVerifier, compilado com g++ em 2026-11-24).
  const GOLDEN = {
    serial: "SX-3948C79741",
    deviceId: "3d7ea34f49690e741e649a5e82c0fb83",
    auth: "Is6z9Ge8zN270ZJNpfO03xNAlnPxSMCUGa3kBgcRyiU=",
    counter: 2,
    nonce: "b29b8b76be80620ed68e43f6f33910ab",
    phoneId: 61,
    wire: "3d410117148dd8fa8d7418000c0000298451661c060971719c062849530cfd07f20782e8299faf6cc7cd090ad95265",
  };

  test("o identificador do dispositivo é SHA-256('SXK-DEVICE:' + série), 16 bytes", () => {
    const id = createHash("sha256").update("SXK-DEVICE:" + GOLDEN.serial).digest().subarray(0, 16).toString("hex");
    assert.equal(id, GOLDEN.deviceId);
  });

  test("vetor de referência: a prova AUTH sai igual à que o firmware aceitou", () => {
    const challengeWire = new Uint8Array([0, 0, 0, GOLDEN.counter, ...hexToBytes(GOLDEN.nonce)]);
    const challenge = decodeChallenge(challengeWire);
    assert.equal(challenge.counter, 2);
    const ctx = contextFromPosition({ latitude: 38.7223, longitude: -9.1393, accuracy: 12, speed: 0 });
    const msg = buildProofMessage("A", hexToBytes(GOLDEN.deviceId), challenge, ctx);
    assert.equal(msg.length, 54);
    const tag = createHmac("sha256", base64ToBytes(GOLDEN.auth)).update(msg).digest();
    const wire = encodeProof(GOLDEN.phoneId, "A", ctx, new Uint8Array(tag));
    assert.equal(Buffer.from(wire).toString("hex"), GOLDEN.wire);
  });

  test("mensagem SXK2: campos nas posições do firmware, big-endian, coordenadas negativas", () => {
    const ch = { counter: 0x01020304, nonce: new Uint8Array(16).fill(0xaa) };
    const ctx = { hasLocation: true, latE7: -1, lonE7: 0x12345678, accuracyM: 0x0a0b, speedDms: 0x0c0d, moving: true };
    const m = buildProofMessage("P", new Uint8Array(16).fill(0x11), ch, ctx);
    assert.equal(Buffer.from(m.subarray(0, 5)).toString("latin1"), "SXK2P");
    assert.deepEqual([...m.subarray(37, 41)], [1, 2, 3, 4]);
    assert.equal(m[41], 3);
    assert.deepEqual([...m.subarray(42, 46)], [0xff, 0xff, 0xff, 0xff]);
    assert.deepEqual([...m.subarray(46, 50)], [0x12, 0x34, 0x56, 0x78]);
    assert.deepEqual([...m.subarray(50, 54)], [0x0a, 0x0b, 0x0c, 0x0d]);
  });

  test("sem posição: coordenadas a zero na mensagem e no pacote, mas a velocidade continua assinada", () => {
    const ch = { counter: 7, nonce: new Uint8Array(16) };
    const ctx = { ...NO_CONTEXT, latE7: 999, lonE7: 999, accuracyM: 9, speedDms: 5 };
    const m = buildProofMessage("P", new Uint8Array(16), ch, ctx);
    assert.deepEqual([...m.subarray(41, 54)], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5]);
    const w = encodeProof(1, "P", ctx, new Uint8Array(32));
    assert.equal(w.length, 47);
    assert.deepEqual([...w.subarray(2, 15)], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5]);
  });

  test("contexto da posição: limites, velocidade em décimas e movimento pelo GPS", () => {
    const c = contextFromPosition({ latitude: 38.5, longitude: -9.25, accuracy: 1e9, speed: 2.04 });
    assert.equal(c.latE7, 385000000);
    assert.equal(c.lonE7, -92500000);
    assert.equal(c.accuracyM, 0xffff);
    assert.equal(c.speedDms, 20);
    assert.equal(c.moving, true);
    assert.equal(contextFromPosition({ latitude: 1, longitude: 1, speed: 0.5 }).moving, false);
    assert.equal(contextFromPosition(null, true).hasLocation, false);
    assert.equal(contextFromPosition(null, true).moving, true);
  });

  test("rejeita tamanhos e índices errados; nome anunciado e base64", () => {
    assert.throws(() => decodeChallenge(new Uint8Array(19)));
    assert.throws(() => encodeProof(0, "P", NO_CONTEXT, new Uint8Array(32)));
    assert.throws(() => encodeProof(256, "P", NO_CONTEXT, new Uint8Array(32)));
    assert.throws(() => encodeProof(1, "P", NO_CONTEXT, new Uint8Array(31)));
    assert.throws(() => hexToBytes("abc"));
    assert.equal(advertisedName("SX-3948C79741"), "SentriX-9741");
    assert.equal(bytesToBase64(base64ToBytes(GOLDEN.auth)), GOLDEN.auth);
  });
});

// ── Abertura e guia de boas-vindas: quando aparecem ──
describe("intro", () => {
  class MemoryStorage {
    private m = new Map<string, string>();
    getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
    setItem(k: string, v: string) { this.m.set(k, String(v)); }
    removeItem(k: string) { this.m.delete(k); }
    clear() { this.m.clear(); }
  }
  const g = globalThis as unknown as { localStorage: MemoryStorage; sessionStorage: MemoryStorage };

  test("guia: só depois de criar a conta (web) ou na 1.ª vez na app Android, e nunca duas vezes", async () => {
    g.localStorage = new MemoryStorage();
    g.sessionStorage = new MemoryStorage();
    const t = await import("../src/lib/intro.ts");
    assert.equal(t.shouldShowTour(false), false, "conta antiga no site: sem guia");
    assert.equal(t.shouldShowTour(true), true, "primeira vez na app Android: guia");
    t.markTourPending();
    assert.equal(t.shouldShowTour(false), true, "conta acabada de criar: guia");
    t.markTourSeen();
    assert.equal(t.shouldShowTour(false), false);
    assert.equal(t.shouldShowTour(true), false, "já visto neste aparelho");
    t.resetTour();
    assert.equal(t.shouldShowTour(false), true, "guia rápido pedido outra vez");
  });

  test("abertura: uma vez por arranque (sessão)", async () => {
    g.sessionStorage = new MemoryStorage();
    const t = await import("../src/lib/intro.ts");
    assert.equal(t.introAlreadyShown(), false);
    t.markIntroShown();
    assert.equal(t.introAlreadyShown(), true);
  });
});

// ── RouteGuard ───────────────────────────────────────────────────────────
import {
  buildMapRoute, compareToFastest, describeTolls, describeVehicleOnRoute, distanceToRouteMeters, fastestRouteId,
  formatRouteDistance, formatRouteDuration, routeBounds, type RouteOption,
} from "../src/lib/routeGuard.ts";

function rgRoute(id: string, durationS: number, coordinates: Array<[number, number]> = [[-9.14, 38.72], [-9.14, 38.73]]): RouteOption {
  return {
    id, distanceM: 1000, durationS, bbox: null, instructions: [],
    geometry: { type: "LineString", coordinates },
    tolls: { available: true, hasTolls: false, tollDistanceM: 0 },
  };
}

describe("RouteGuard", () => {
  test("formata distâncias e durações", () => {
    assert.equal(formatRouteDistance(320), "320 m");
    assert.equal(formatRouteDistance(1810), "1,8 km");
    assert.equal(formatRouteDistance(29_030), "29 km");
    assert.equal(formatRouteDistance(313_400), "313 km");
    assert.equal(formatRouteDuration(312), "5 min");
    assert.equal(formatRouteDuration(20), "1 min");
    assert.equal(formatRouteDuration(3600), "1 h");
    assert.equal(formatRouteDuration(10_860), "3 h 01 min");
    assert.equal(formatRouteDistance(Number.NaN), "—");
  });

  test("descreve as portagens sem inventar", () => {
    assert.equal(describeTolls({ available: true, hasTolls: false, tollDistanceM: 0 }), "Sem portagens");
    assert.equal(describeTolls({ available: true, hasTolls: true, tollDistanceM: 11_027 }), "Com portagens (11 km)");
    assert.equal(describeTolls({ available: false, hasTolls: null, tollDistanceM: null }), "Portagens: sem informação");
  });

  test("mais rápido e diferença para o mais rápido", () => {
    const routes = [rgRoute("route-1", 1716), rgRoute("route-2", 2346)];
    assert.equal(fastestRouteId(routes), "route-1");
    assert.equal(compareToFastest(routes[1], routes), "+11 min");
    assert.equal(compareToFastest(routes[0], routes), null);
    assert.equal(fastestRouteId([]), null);
  });

  test("percurso para o mapa: escolhido, alternativas e extremos", () => {
    const routes = [rgRoute("route-1", 100, [[-9.1, 38.7], [-9.2, 38.8]]), rgRoute("route-2", 200, [[-9.1, 38.7], [-9.3, 38.8]])];
    const map = buildMapRoute("k", routes, "route-2");
    assert.ok(map);
    assert.deepEqual(map.selected, [[-9.1, 38.7], [-9.3, 38.8]]);
    assert.equal(map.alternatives.length, 1);
    assert.deepEqual(map.origin, [-9.1, 38.7]);
    assert.deepEqual(map.destination, [-9.3, 38.8]);
    assert.equal(buildMapRoute("k", [], null), null);
    assert.deepEqual(routeBounds([map.selected, ...map.alternatives]), [-9.3, 38.7, -9.1, 38.8]);
  });

  test("distância do veículo ao percurso", () => {
    const line: Array<[number, number]> = [[-9.14, 38.72], [-9.14, 38.73]];
    // Em cima da linha.
    assert.ok((distanceToRouteMeters([-9.14, 38.725], line) ?? 99) < 1);
    // ~0,001° de longitude a 38,7° ≈ 87 m.
    const off = distanceToRouteMeters([-9.139, 38.725], line) ?? 0;
    assert.ok(off > 80 && off < 95, String(off));
    // Para lá do fim conta a distância ao extremo (~111 m).
    const beyond = distanceToRouteMeters([-9.14, 38.731], line) ?? 0;
    assert.ok(beyond > 105 && beyond < 115, String(beyond));
    assert.equal(distanceToRouteMeters([-9.14, 38.72], []), null);
  });

  test("veículo no percurso tem margem para o GNSS", () => {
    assert.equal(describeVehicleOnRoute(40), "Veículo no percurso");
    assert.equal(describeVehicleOnRoute(87), "Veículo a 90 m do percurso");
    assert.equal(describeVehicleOnRoute(87, 50), "Veículo no percurso");
    assert.equal(describeVehicleOnRoute(1240), "Veículo a 1,2 km do percurso");
    assert.equal(describeVehicleOnRoute(null), null);
  });
});

// ── RouteGuard: locais guardados ─────────────────────────────────────────
import { canAddCustom, findKind, parseSavedPlaces, removePlace, storageKey, upsertPlace } from "../src/lib/savedPlaces.ts";

describe("RouteGuard: locais guardados", () => {
  const lazaro = { label: "Praceta de São Lázaro", detail: "Marvila, Santarém, 2000-230", latitude: 39.23, longitude: -8.6846 };
  const dragao = { label: "Estádio do Dragão", detail: null, latitude: 41.16, longitude: -8.58 };

  test("Casa e Trabalho são únicos; guardar outra vez substitui", () => {
    let places = upsertPlace([], "home", "", lazaro);
    places = upsertPlace(places, "work", "", dragao);
    places = upsertPlace(places, "home", "", dragao);
    assert.equal(places.filter((place) => place.kind === "home").length, 1);
    assert.deepEqual(findKind(places, "home")?.point, dragao);
    assert.equal(findKind(places, "home")?.label, "Casa");
    assert.equal(findKind(places, "work")?.label, "Trabalho");
  });

  test("locais novos acumulam até 8 e podem ser apagados", () => {
    let places = upsertPlace([], "custom", "Ginásio", lazaro);
    assert.equal(places[0].label, "Ginásio");
    for (let index = 0; index < 10; index++) places = upsertPlace(places, "custom", `L${index}`, dragao);
    assert.equal(places.length, 8);
    assert.equal(canAddCustom(places), false);
    places = removePlace(places, places[0].id);
    assert.equal(places.length, 7);
    assert.equal(canAddCustom(places), true);
  });

  test("lê o que está guardado e ignora entradas estragadas", () => {
    const stored = JSON.stringify([
      { id: "home", kind: "home", label: "Casa", point: lazaro },
      { id: "x", kind: "outro", label: "X", point: lazaro },
      { id: "y", kind: "custom", label: "Y", point: { ...lazaro, latitude: 200 } },
      "lixo",
    ]);
    const places = parseSavedPlaces(stored);
    assert.equal(places.length, 1);
    assert.deepEqual(places[0].point, lazaro);
    assert.deepEqual(parseSavedPlaces("não é json"), []);
    assert.deepEqual(parseSavedPlaces(null), []);
  });

  test("separados por conta", () => {
    assert.notEqual(storageKey(1), storageKey(2));
  });
});

// ── Tarefas: morada da pesquisa → campos ─────────────────────────────────
import { splitAddress } from "../src/lib/addressParts.ts";

describe("Tarefas: morada", () => {
  test("Nominatim: rua, freguesia, cidade e código postal", () => {
    assert.deepEqual(
      splitAddress({ name: "Praceta de São Lázaro", address: "Praceta de São Lázaro, Marvila, Santarém, 2000-230" }),
      { address: "Praceta de São Lázaro, Marvila", postalCode: "2000-230", locality: "Santarém" },
    );
  });
  test("ORS: sem código postal e com o código do distrito", () => {
    assert.deepEqual(
      splitAddress({ name: "Rua de Santa Catarina", address: "Rua de Santa Catarina, Vila do Conde, PO, Portugal" }),
      { address: "Rua de Santa Catarina", postalCode: "", locality: "Vila do Conde" },
    );
  });
});

// ── Encomendas: valores em euros ─────────────────────────────────────────
import { parseEuros } from "../src/lib/money.ts";

describe("Encomendas: preço", () => {
  test("aceita vírgula ou ponto e o símbolo do euro", () => {
    assert.equal(parseEuros("149,90"), 14990);
    assert.equal(parseEuros("149.9"), 14990);
    assert.equal(parseEuros(" 40 € "), 4000);
    assert.equal(parseEuros("0,07"), 7);
  });
  test("recusa o que não é um preço", () => {
    for (const bad of ["", "abc", "1,999", "-5", "1234567", "12,3,4"]) assert.equal(parseEuros(bad), null, bad);
  });
});

describe("toast (avisos flutuantes)", () => {
  test("mostra no máximo 3, não repete a mesma mensagem e fecha-se à mão", () => {
    let shown: ToastItem[] = [];
    const stop = subscribeToasts((list) => { shown = list; });
    toast.success("Um");
    toast.success("Um");
    assert.equal(shown.length, 1, "a mesma mensagem não aparece duas vezes");
    toast.info("Dois");
    toast.error("Três");
    toast.success("Quatro");
    assert.deepEqual(shown.map((t) => t.message), ["Dois", "Três", "Quatro"]);
    toast.success("   ");
    assert.equal(shown.length, 3, "texto vazio não cria aviso");
    for (const t of [...shown]) dismissToast(t.id);
    assert.equal(shown.length, 0);
    stop();
  });
});

describe("latestCarEvent (anel do carro no mapa)", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  const ev = (id: number, type: string, minutesAgo: number, metadata?: Record<string, unknown>) =>
    ({ id, type, source: "DEVICE", occurredAt: new Date(now - minutesAgo * 60_000).toISOString(), metadata }) as never;

  test("usa o tipo de movimento medido (pancada, inclinação, reboque)", () => {
    assert.equal(latestCarEvent([ev(7, "MOVEMENT_DETECTED", 2, { kind: "IMPACT" })], now)?.label, "Pancada");
    assert.equal(latestCarEvent([ev(8, "MOVEMENT_DETECTED", 2, { kind: "TOW" })], now)?.label, "Possível reboque");
  });

  test("ignora eventos com mais de 10 minutos e tipos sem ícone", () => {
    assert.equal(latestCarEvent([ev(1, "IGNITION_ON", 11)], now), null);
    const glyph = latestCarEvent([ev(3, "MODE_CHANGED", 1), ev(2, "ACCESS_SUSPECTED", 4)], now);
    assert.equal(glyph?.label, "Porta aberta");
    assert.equal(glyph?.key, "2");
  });
});

describe("tinta do tema", () => {
  const points = (shape: string) => [...shape.matchAll(/(-?[\d.]+)px (-?[\d.]+)px/g)].map((m) => [Number(m[1]), Number(m[2])]);
  test("começa no botão e acaba a cobrir os quatro cantos, sempre com os mesmos pontos", () => {
    const frames = inkFrames(80, 60, 375, 812);
    assert.equal(new Set(frames.map((f) => points(f).length)).size, 1);
    assert.ok(points(frames[0]).every(([x, y]) => Math.hypot(x - 80, y - 60) < 2));
    const far = Math.hypot(375 - 80, 812 - 60);
    assert.ok(points(frames.at(-1)!).every(([x, y]) => Math.hypot(x - 80, y - 60) > far));
  });
});

describe("eventos arquivados", () => {
  test("arquivar e repor, separado por veículo; dados estragados não partem a lista", () => {
    const store = new Map<string, string>();
    const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    try {
      setArchived(1, 10, true);
      setArchived(1, 11, true);
      setArchived(1, 10, true);
      assert.deepEqual(readArchived(1), [11, 10]);
      assert.deepEqual(readArchived(2), []);
      assert.deepEqual(setArchived(1, 11, false), [10]);
      store.set("sentrix_archived_events_1", "{estragado");
      assert.deepEqual(readArchived(1), []);
    } finally {
      if (before) Object.defineProperty(globalThis, "localStorage", before);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
