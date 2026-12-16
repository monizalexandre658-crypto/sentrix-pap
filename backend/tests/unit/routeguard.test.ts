// RouteGuard — testes unitários. O OpenRouteService é SIMULADO: as respostas abaixo seguem o formato
// documentado (GeoJSON de /v2/directions e Pelias de /geocode/search), mas não vieram do serviço real.
// Estes testes não usam Internet, chave real, base de dados nem Redis. A integração real com o ORS
// tem de ser validada à parte, com uma chave autorizada.
import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ValidationError } from "../../src/errors/validation-error.js";
import {
  OpenRouteServiceProvider,
  RouteGuardError,
  convertOrsRoutes,
  convertOrsPlaces,
  instructionKind,
} from "../../src/services/routeguard/route-provider.service.js";
import {
  RouteGuardService,
  parseRouteRequest,
  parseGeocodeQuery,
  ROUTES_TTL_S,
  GEOCODE_TTL_S,
  type RouteGuardCache,
  type RouteGuardQuota,
} from "../../src/services/routeguard/routeguard.service.js";

const FAKE_KEY = "chave-ors-de-teste-que-nunca-pode-aparecer";
const LISBOA = { latitude: 38.7223, longitude: -9.1393 };
const SALDANHA = { latitude: 38.7369, longitude: -9.1427 };
const PORTO = { latitude: 41.1579, longitude: -8.6291 };

// ── Respostas simuladas ─────────────────────────────────────────────────────

function orsRoute(options: { distance?: number; duration?: number; tolls?: Array<[number, number]> | null } = {}) {
  const properties: Record<string, unknown> = {
    summary: { distance: options.distance ?? 2150.4, duration: options.duration ?? 312.7 },
    segments: [
      {
        distance: options.distance ?? 2150.4,
        duration: options.duration ?? 312.7,
        steps: [
          { distance: 120.5, duration: 20.1, type: 11, instruction: "Siga para norte na Rua Augusta", name: "Rua Augusta", way_points: [0, 1] },
          { distance: 2029.9, duration: 292.6, type: 1, instruction: "Vire à direita na Avenida da República", name: "Avenida da República", way_points: [1, 2] },
          { distance: 0, duration: 0, type: 10, instruction: "Chegou ao destino", name: "-", way_points: [2, 2] },
        ],
      },
    ],
    way_points: [0, 2],
  };
  if (options.tolls !== null) {
    const tolls = options.tolls ?? [[0, 2150.4]];
    properties.extras = {
      tollways: {
        values: [[0, 2, 0]],
        summary: tolls.map(([value, distance]) => ({ value, distance, amount: 100 })),
      },
    };
  }
  return {
    type: "Feature",
    bbox: [-9.1427, 38.7223, -9.1393, 38.7369],
    geometry: { type: "LineString", coordinates: [[-9.1393, 38.7223], [-9.1410, 38.7300], [-9.1427, 38.7369]] },
    properties,
  };
}

const orsRoutes = (...features: unknown[]) => ({ type: "FeatureCollection", features, metadata: { attribution: "openrouteservice.org" } });

const orsPlaces = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [-9.1427, 38.7369] },
      properties: { name: "Saldanha", label: "Saldanha, Lisboa, Portugal", layer: "neighbourhood", confidence: 1 },
    },
    // Coordenadas fora dos limites: tem de ser ignorado.
    { type: "Feature", geometry: { type: "Point", coordinates: [-200, 99] }, properties: { name: "X", label: "X" } },
    // Camada desconhecida: fica como "place".
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [-9.15, 38.74] },
      properties: { name: "Praça\u0007 Duque", label: "Praça Duque de Saldanha, Lisboa", layer: "qualquer" },
    },
  ],
};

// ── Simulador do fetch ──────────────────────────────────────────────────────

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
let calls: { url: string; init: RequestInit }[] = [];
let handler: Handler;

const fakeFetch = async (url: string, init: RequestInit) => {
  calls.push({ url, init });
  return handler(url, init);
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const sentBody = (index = 0) => JSON.parse(String(calls[index].init.body)) as Record<string, unknown>;

function memoryCache(): RouteGuardCache & { store: Map<string, { value: string; ttl: number }> } {
  const store = new Map<string, { value: string; ttl: number }>();
  return {
    store,
    async get(key) { return store.get(key)?.value ?? null; },
    async set(key, value, ttl) { store.set(key, { value, ttl }); },
  };
}

const brokenCache: RouteGuardCache = {
  async get() { throw new Error("ECONNREFUSED"); },
  async set() { throw new Error("ECONNREFUSED"); },
};

let quotaAllowed = true;
let quotaTaken: string[] = [];
const quota: RouteGuardQuota = {
  async take(kind) { quotaTaken.push(kind); return quotaAllowed; },
};

function provider(options: { key?: string | undefined; timeoutMs?: number } = {}) {
  return new OpenRouteServiceProvider({
    fetch: fakeFetch,
    apiKey: () => ("key" in options ? options.key : FAKE_KEY),
    timeoutMs: () => options.timeoutMs ?? 2_000,
    language: () => "pt",
    geocodeCountry: () => "PT",
  });
}

function service(options: { cache?: RouteGuardCache; key?: string | undefined; timeoutMs?: number; quota?: RouteGuardQuota } = {}) {
  return new RouteGuardService({
    provider: provider(options),
    cache: options.cache ?? memoryCache(),
    quota: options.quota ?? quota,
    namespace: () => "sentrix_test",
  });
}

async function rejectsWith(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof RouteGuardError, `esperava RouteGuardError, veio ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

// Guarda as mensagens de erro do console para confirmar que não levam a chave nem os pedidos.
function captureLogs() {
  const lines: string[] = [];
  const original = { error: console.error, warn: console.warn };
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  return { lines, restore: () => Object.assign(console, original) };
}

beforeEach(() => {
  calls = [];
  quotaAllowed = true;
  quotaTaken = [];
  handler = () => json(200, orsRoutes(orsRoute(), orsRoute({ distance: 2600, duration: 380, tolls: [[0, 1000], [1, 1600]] })));
});

// ── 1. Geocodificação ──────────────────────────────────────────────────────

describe("RouteGuard: geocodificação", () => {
  test("1. pesquisa bem-sucedida devolve nome, morada e coordenadas validadas", async () => {
    handler = () => json(200, orsPlaces);
    const { results, cached } = await service().geocode("  Saldanha   Lisboa ");

    assert.equal(cached, false);
    assert.equal(results.length, 2, "o resultado com coordenadas inválidas é ignorado");
    assert.deepEqual(results[0], {
      id: "place-1", name: "Saldanha", address: "Saldanha, Lisboa, Portugal",
      latitude: 38.7369, longitude: -9.1427, kind: "neighbourhood",
    });
    assert.equal(results[1].kind, "place");
    assert.equal(results[1].name, "Praça Duque", "caracteres de controlo removidos");

    const url = new URL(calls[0].url);
    assert.equal(url.origin + url.pathname, "https://api.heigit.org/pelias/v1/search");
    assert.equal(url.searchParams.get("text"), "Saldanha Lisboa", "pesquisa normalizada");
    assert.equal(url.searchParams.get("boundary.country"), "PT");
    assert.equal(url.searchParams.get("lang"), "pt");
    assert.equal(calls[0].init.method, "GET");
  });

  test("ponto de referência: resultados perto primeiro, arredondado a ~1 km", async () => {
    handler = () => json(200, orsPlaces);
    await service().geocode("Rua de Santa Catarina", "41.14963", "-8.61094");
    const url = new URL(calls[0].url);
    assert.equal(url.searchParams.get("focus.point.lat"), "41.15");
    assert.equal(url.searchParams.get("focus.point.lon"), "-8.61");
    assert.equal(url.searchParams.get("boundary.country"), "PT", "continua a ser todo o país");
    assert.equal(url.searchParams.get("size"), "10");

    await service().geocode("Rua de Santa Catarina");
    assert.equal(new URL(calls[1].url).searchParams.get("focus.point.lat"), null, "sem referência, não envia nenhuma");
  });

  test("ponto de referência inválido não chega ao fornecedor", async () => {
    for (const [lat, lon] of [["41.1", undefined], [undefined, "-8.6"], ["91", "0"], ["0", "181"], ["41,1", "-8.6"], ["abc", "1"], [41.1, -8.6]]) {
      await assert.rejects(service().geocode("Porto", lat, lon), ValidationError, `${lat} ${lon}`);
    }
    assert.equal(calls.length, 0);
  });

  test("a cache distingue pesquisas com referências diferentes", async () => {
    handler = () => json(200, orsPlaces);
    const guard = service();
    await guard.geocode("Rua Direita", "41.15", "-8.61");
    await guard.geocode("Rua Direita", "37.02", "-7.93");
    await guard.geocode("Rua Direita", "41.151", "-8.612");
    assert.equal(calls.length, 2, "a mesma zona (~1 km) usa a cache");
  });

  test("moradas repetidas (troços da mesma rua) aparecem uma vez, até 8", () => {
    const feature = (label: string, lon: number) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [lon, 41.15] }, properties: { name: label.split(",")[0], label, layer: "street" },
    });
    const places = convertOrsPlaces({
      features: [
        feature("Rua de Santa Catarina, Porto, Portugal", -8.606),
        feature("Rua de Santa Catarina, Porto, Portugal", -8.607),
        ...Array.from({ length: 10 }, (_, index) => feature(`Rua de Santa Catarina, Localidade ${index}, Portugal`, -8 - index / 10)),
      ],
    });
    assert.equal(places.length, 8);
    assert.equal(places.filter((place) => place.address === "Rua de Santa Catarina, Porto, Portugal").length, 1);
    assert.equal(places[0].longitude, -8.606, "fica o primeiro troço");
  });

  test("a chave vai no cabeçalho, nunca no endereço", async () => {
    handler = () => json(200, orsPlaces);
    await service().geocode("Saldanha");
    assert.equal(new Headers(calls[0].init.headers).get("Authorization"), FAKE_KEY);
    assert.ok(!calls[0].url.includes(FAKE_KEY));
  });

  test("pesquisa inválida não chega ao fornecedor", async () => {
    for (const value of [undefined, "", "ab", "   a  ", "x".repeat(201), "Rua\u0000A", ["Lisboa"], 123]) {
      await assert.rejects(service().geocode(value), ValidationError);
    }
    assert.equal(calls.length, 0);
    assert.equal(parseGeocodeQuery("  Rua   Augusta "), "Rua Augusta");
  });
});

// ── 2–4. Percursos e conversão ─────────────────────────────────────────────

describe("RouteGuard: percursos", () => {
  test("2. percurso bem-sucedido com alternativas", async () => {
    const result = await service().routes({ origin: LISBOA, destination: SALDANHA, avoidTolls: false });

    assert.equal(result.cached, false);
    assert.equal(result.routes.length, 2);
    assert.deepEqual(result.routes.map((route) => route.id), ["route-1", "route-2"]);
    assert.equal(result.routes[0].distanceM, 2150.4);
    assert.equal(result.routes[0].durationS, 312.7);

    const body = sentBody();
    assert.equal(calls[0].url, "https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson");
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(body.coordinates, [[-9.1393, 38.7223], [-9.1427, 38.7369]], "ordem [longitude, latitude]");
    assert.deepEqual(body.extra_info, ["tollways"]);
    assert.equal(body.language, "pt");
    assert.ok(body.alternative_routes, "pede alternativas em percursos curtos");
    assert.equal(body.options, undefined, "sem evitar portagens por omissão");
  });

  test("3. conversão correta do GeoJSON", () => {
    const [route] = convertOrsRoutes(orsRoutes(orsRoute()));
    assert.deepEqual(route.geometry, {
      type: "LineString",
      coordinates: [[-9.1393, 38.7223], [-9.141, 38.73], [-9.1427, 38.7369]],
    });
    assert.deepEqual(route.bbox, [-9.1427, 38.7223, -9.1393, 38.7369]);
    assert.deepEqual(route.tolls, { available: true, hasTolls: false, tollDistanceM: 0 });

    const [, withTolls] = convertOrsRoutes(orsRoutes(orsRoute(), orsRoute({ tolls: [[0, 1000], [1, 1600.25]] })));
    assert.deepEqual(withTolls.tolls, { available: true, hasTolls: true, tollDistanceM: 1600.3 });

    const [noInfo] = convertOrsRoutes(orsRoutes(orsRoute({ tolls: null })));
    assert.deepEqual(noInfo.tolls, { available: false, hasTolls: null, tollDistanceM: null });
  });

  test("4. conversão das instruções", () => {
    const [route] = convertOrsRoutes(orsRoutes(orsRoute()));
    assert.deepEqual(route.instructions, [
      { text: "Siga para norte na Rua Augusta", kind: "depart", street: "Rua Augusta", distanceM: 120.5, durationS: 20.1 },
      { text: "Vire à direita na Avenida da República", kind: "right", street: "Avenida da República", distanceM: 2029.9, durationS: 292.6 },
      { text: "Chegou ao destino", kind: "arrive", street: null, distanceM: 0, durationS: 0 },
    ]);
    assert.equal(instructionKind(7), "enter_roundabout");
    assert.equal(instructionKind(99), "other");
    assert.equal(instructionKind("1"), "other");
  });

  test("percurso com mais de 3 alternativas fica limitado a 3", () => {
    const routes = convertOrsRoutes(orsRoutes(
      orsRoute({ distance: 2000 }), orsRoute({ distance: 2500 }), orsRoute({ distance: 3000 }), orsRoute({ distance: 3500 }),
    ));
    assert.equal(routes.length, 3);
  });

  test("alternativas praticamente iguais são juntadas (caso real Lisboa → Cascais)", () => {
    const routes = convertOrsRoutes(orsRoutes(
      orsRoute({ distance: 29_030, duration: 1716, tolls: [[0, 18_003], [1, 11_027]] }),
      orsRoute({ distance: 36_760, duration: 2346, tolls: [[0, 32_498], [1, 4262.1]] }),
      orsRoute({ distance: 36_760, duration: 2370, tolls: [[0, 32_498], [1, 4262.1]] }),
    ));
    assert.deepEqual(routes.map((route) => [route.id, route.distanceM]), [["route-1", 29_030], ["route-2", 36_760]]);
  });

  test("mesma distância mas portagens diferentes não é duplicado", () => {
    const routes = convertOrsRoutes(orsRoutes(orsRoute(), orsRoute({ tolls: [[0, 1000], [1, 1150.4]] })));
    assert.equal(routes.length, 2);
  });
});

// ── 5–6. Validação de coordenadas ──────────────────────────────────────────

describe("RouteGuard: validação do pedido", () => {
  test("5. coordenadas inválidas", async () => {
    const invalid: unknown[] = [
      null,
      "texto",
      { destination: SALDANHA },
      { origin: LISBOA },
      { origin: { latitude: "38.72", longitude: -9.13 }, destination: SALDANHA },
      { origin: { latitude: Number.NaN, longitude: -9.13 }, destination: SALDANHA },
      { origin: { latitude: 38.72 }, destination: SALDANHA },
      { origin: [38.72, -9.13], destination: SALDANHA },
      { origin: { ...LISBOA, altitude: 10 }, destination: SALDANHA },
      { origin: LISBOA, destination: SALDANHA, extra: true },
      { origin: LISBOA, destination: SALDANHA, avoidTolls: "sim" },
      { origin: LISBOA, destination: LISBOA },
      { origin: LISBOA, destination: { latitude: 52.52, longitude: 13.405 } },
    ];
    for (const body of invalid) {
      await assert.rejects(service().routes(body), ValidationError, JSON.stringify(body));
    }
    assert.equal(calls.length, 0, "nenhum pedido inválido chega ao fornecedor");
  });

  test("6. latitude e longitude fora dos limites", () => {
    for (const point of [
      { latitude: 90.0001, longitude: 0 }, { latitude: -91, longitude: 0 },
      { latitude: 0, longitude: 180.5 }, { latitude: 0, longitude: -181 },
      { latitude: Infinity, longitude: 0 },
    ]) {
      assert.throws(() => parseRouteRequest({ origin: point, destination: SALDANHA }), ValidationError);
      assert.throws(() => parseRouteRequest({ origin: LISBOA, destination: point }), ValidationError);
    }
  });

  test("coordenadas são arredondadas a ~1 m antes de sair do servidor", async () => {
    await service().routes({ origin: { latitude: 38.722312345, longitude: -9.139398765 }, destination: SALDANHA });
    assert.deepEqual((sentBody().coordinates as number[][])[0], [-9.1394, 38.72231]);
  });
});

// ── 9–11. Falhas do fornecedor ─────────────────────────────────────────────

describe("RouteGuard: falhas do fornecedor", () => {
  test("9. fornecedor indisponível (erro 5xx e falha de rede)", async () => {
    handler = () => json(502, { error: "detalhe interno do fornecedor" });
    await rejectsWith(service().routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_UNAVAILABLE");
    handler = () => { throw new TypeError("fetch failed"); };
    await rejectsWith(service().geocode("Saldanha"), "ROUTEGUARD_UNAVAILABLE");
  });

  test("endereço desativado (410) é falha do serviço, não \"sem percurso\"", async () => {
    handler = () => new Response("<html>Deprecated HeiGIT API URL</html>", { status: 410 });
    await rejectsWith(service().routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_UNAVAILABLE");
    assert.equal(calls.length, 1, "sem nova tentativa inútil");
    await rejectsWith(service().geocode("Saldanha"), "ROUTEGUARD_UNAVAILABLE");
  });

  test("quota do fornecedor esgotada (429 por minuto, 403 por dia)", async () => {
    handler = () => json(429, {});
    await rejectsWith(service().routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_QUOTA");
    handler = () => json(403, {});
    await rejectsWith(service().geocode("Saldanha"), "ROUTEGUARD_QUOTA");
  });

  test("sem percurso possível (404 do fornecedor)", async () => {
    handler = () => json(404, { error: { code: 2009, message: "Route could not be found" } });
    await rejectsWith(service().routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_NO_ROUTE");
    assert.equal(calls.length, 2, "uma nova tentativa, sem alternativas");
    assert.equal(sentBody(1).alternative_routes, undefined);
  });

  test("10. timeout", async () => {
    handler = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const started = Date.now();
    await rejectsWith(service({ timeoutMs: 50 }).routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_TIMEOUT");
    assert.ok(Date.now() - started < 2_000, "não fica à espera indefinidamente");
  });

  test("11. resposta externa inválida", async () => {
    const invalid: unknown[] = [
      "não é json",
      {},
      { features: "x" },
      orsRoutes({ type: "Feature", geometry: { type: "Point", coordinates: [0, 0] }, properties: {} }),
      orsRoutes({ ...orsRoute(), geometry: { type: "LineString", coordinates: [[-9.1, 38.7], [500, 38.7]] } }),
      orsRoutes({ ...orsRoute(), geometry: { type: "LineString", coordinates: [[-9.1, 38.7]] } }),
      orsRoutes({ ...orsRoute(), properties: { summary: { distance: -5, duration: 10 } } }),
      orsRoutes({ ...orsRoute(), properties: { summary: { distance: "2 km", duration: 10 } } }),
    ];
    for (const body of invalid) {
      handler = () => (typeof body === "string" ? new Response(body, { status: 200 }) : json(200, body));
      await rejectsWith(service().routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_UNAVAILABLE");
    }
    handler = () => json(200, { features: [] });
    await rejectsWith(service().routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_NO_ROUTE");
    handler = () => json(200, { nada: true });
    await rejectsWith(service().geocode("Saldanha"), "ROUTEGUARD_UNAVAILABLE");
    assert.deepEqual(convertOrsPlaces({ features: [{ geometry: { type: "Point", coordinates: ["a", "b"] }, properties: { label: "X" } }] }), []);
  });

  test("resposta demasiado grande é recusada", async () => {
    handler = () => new Response("{}", { status: 200, headers: { "content-length": String(50 * 1024 * 1024) } });
    await rejectsWith(service().routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_UNAVAILABLE");
  });

  test("os registos de erro não levam a chave, a morada nem as coordenadas", async () => {
    const logs = captureLogs();
    try {
      handler = () => json(500, { error: `eco ${FAKE_KEY}` });
      await service().geocode("Rua Secreta 12").catch(() => {});
      await service().routes({ origin: LISBOA, destination: SALDANHA }).catch(() => {});
    } finally {
      logs.restore();
    }
    assert.ok(logs.lines.length > 0);
    const text = logs.lines.join("\n");
    assert.ok(!text.includes(FAKE_KEY));
    assert.ok(!text.includes("Rua Secreta"));
    assert.ok(!text.includes("38.72"));
  });
});

// ── 12–13. Cache ───────────────────────────────────────────────────────────

describe("RouteGuard: cache", () => {
  test("12. cache funcional (percursos e moradas)", async () => {
    const cache = memoryCache();
    const guard = service({ cache });

    const first = await guard.routes({ origin: LISBOA, destination: SALDANHA });
    const second = await guard.routes({ origin: { latitude: 38.722300001, longitude: -9.1393 }, destination: SALDANHA });
    assert.equal(first.cached, false);
    assert.equal(second.cached, true, "o mesmo pedido (arredondado) vem da cache");
    assert.deepEqual(second.routes, first.routes);
    assert.equal(calls.length, 1);

    handler = () => json(200, orsPlaces);
    await guard.geocode("Saldanha");
    const again = await guard.geocode("  SALDANHA ");
    assert.equal(again.cached, true, "pesquisa normalizada: maiúsculas e espaços não contam");
    assert.equal(calls.length, 2);

    const entries = [...cache.store.entries()];
    assert.equal(entries.length, 2);
    for (const [key] of entries) {
      assert.match(key, /^sentrix_test:routeguard:cache:v1:openrouteservice:(geo|route):[0-9a-f]{64}$/);
      assert.ok(!key.toLowerCase().includes("saldanha"), "a morada não fica em claro na chave");
    }
    assert.deepEqual(entries.map(([, entry]) => entry.ttl).sort(), [ROUTES_TTL_S, GEOCODE_TTL_S].sort());
  });

  test("evitar portagens é um pedido diferente na cache", async () => {
    const guard = service();
    await guard.routes({ origin: LISBOA, destination: SALDANHA });
    await guard.routes({ origin: LISBOA, destination: SALDANHA, avoidTolls: true });
    assert.equal(calls.length, 2);
  });

  test("entrada estragada na cache é ignorada", async () => {
    const cache = memoryCache();
    const guard = service({ cache });
    await guard.routes({ origin: LISBOA, destination: SALDANHA });
    for (const key of cache.store.keys()) cache.store.set(key, { value: "{\"estragado\":true}", ttl: 1 });
    const result = await guard.routes({ origin: LISBOA, destination: SALDANHA });
    assert.equal(result.cached, false);
    assert.equal(calls.length, 2);
  });

  test("13. cache indisponível: o pedido continua sem cache", async () => {
    const logs = captureLogs();
    try {
      const guard = service({ cache: brokenCache });
      const first = await guard.routes({ origin: LISBOA, destination: SALDANHA });
      const second = await guard.routes({ origin: LISBOA, destination: SALDANHA });
      assert.equal(first.routes.length, 2);
      assert.equal(second.cached, false);
      assert.equal(calls.length, 2);
    } finally {
      logs.restore();
    }
    assert.equal(logs.lines.filter((line) => line.includes("cache indisponível")).length, 1, "um só aviso por minuto");
  });
});

// ── Quota global ───────────────────────────────────────────────────────────

describe("RouteGuard: quota global do fornecedor", () => {
  test("8. sem quota disponível, nada é enviado ao fornecedor", async () => {
    quotaAllowed = false;
    await rejectsWith(service().routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_QUOTA");
    await rejectsWith(service().geocode("Saldanha"), "ROUTEGUARD_QUOTA");
    assert.equal(calls.length, 0);
  });

  test("respostas da cache não gastam quota", async () => {
    const guard = service();
    await guard.routes({ origin: LISBOA, destination: SALDANHA });
    await guard.routes({ origin: LISBOA, destination: SALDANHA });
    assert.deepEqual(quotaTaken, ["routes"]);
  });

  test("contador de quota indisponível: recusa (falha fechada)", async () => {
    const broken: RouteGuardQuota = { async take() { throw new Error("ECONNREFUSED"); } };
    const logs = captureLogs();
    try {
      await rejectsWith(service({ quota: broken }).routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_UNAVAILABLE");
    } finally {
      logs.restore();
    }
    assert.equal(calls.length, 0);
  });
});

// ── 14–16 ──────────────────────────────────────────────────────────────────

describe("RouteGuard: configuração, portagens e alternativas", () => {
  test("14. sem API Key: não contacta o fornecedor", async () => {
    await rejectsWith(service({ key: undefined }).routes({ origin: LISBOA, destination: SALDANHA }), "ROUTEGUARD_NOT_CONFIGURED");
    await rejectsWith(service({ key: undefined }).geocode("Saldanha"), "ROUTEGUARD_NOT_CONFIGURED");
    assert.equal(calls.length, 0);
  });

  test("14b. a chave é lida do ambiente do backend (ORS_API_KEY)", async () => {
    const previous = process.env.ORS_API_KEY;
    try {
      delete process.env.ORS_API_KEY;
      const envProvider = new OpenRouteServiceProvider({ fetch: fakeFetch });
      await rejectsWith(envProvider.geocode("Saldanha"), "ROUTEGUARD_NOT_CONFIGURED");
      process.env.ORS_API_KEY = "   ";
      await rejectsWith(envProvider.geocode("Saldanha"), "ROUTEGUARD_NOT_CONFIGURED");
      process.env.ORS_API_KEY = FAKE_KEY;
      handler = () => json(200, orsPlaces);
      await envProvider.geocode("Saldanha");
      assert.equal(new Headers(calls[0].init.headers).get("Authorization"), FAKE_KEY);
    } finally {
      if (previous === undefined) delete process.env.ORS_API_KEY;
      else process.env.ORS_API_KEY = previous;
    }
  });

  test("15. evitar portagens", async () => {
    handler = () => json(200, orsRoutes(orsRoute({ tolls: [[0, 2150.4]] })));
    const result = await service().routes({ origin: LISBOA, destination: SALDANHA, avoidTolls: true });
    assert.deepEqual(sentBody().options, { avoid_features: ["tollways"] });
    assert.equal(result.avoidTolls, true);
    assert.equal(result.routes[0].tolls.hasTolls, false);
    assert.ok(!result.limitations.some((item) => item.code === "TOLLS_NOT_AVOIDED"));
  });

  test("15b. portagens que não foi possível evitar são assinaladas", async () => {
    handler = () => json(200, orsRoutes(orsRoute({ tolls: [[0, 1000], [1, 1150]] })));
    const result = await service().routes({ origin: LISBOA, destination: SALDANHA, avoidTolls: true });
    assert.ok(result.limitations.some((item) => item.code === "TOLLS_NOT_AVOIDED"));
  });

  test("16. percurso sem alternativas disponíveis", async () => {
    handler = () => json(200, orsRoutes(orsRoute()));
    const result = await service().routes({ origin: LISBOA, destination: SALDANHA });
    assert.equal(result.routes.length, 1);
    const codes = result.limitations.map((item) => item.code);
    assert.ok(codes.includes("NO_ALTERNATIVES_FOUND"));
    assert.ok(codes.includes("NO_LIVE_TRAFFIC"));
    assert.ok(codes.includes("NO_TOLL_PRICES"));
  });

  test("16b. percurso longo: não pede alternativas (limite de 100 km do ORS)", async () => {
    handler = () => json(200, orsRoutes(orsRoute({ distance: 313_000, duration: 10_800 })));
    const result = await service().routes({ origin: LISBOA, destination: PORTO });
    assert.equal(sentBody().alternative_routes, undefined);
    assert.ok(result.limitations.some((item) => item.code === "ALTERNATIVES_NOT_AVAILABLE_FOR_DISTANCE"));
  });

  test("16c. o fornecedor recusa as alternativas: uma nova tentativa só com o percurso principal", async () => {
    let attempt = 0;
    handler = () => (++attempt === 1 ? json(400, { error: { code: 2004 } }) : json(200, orsRoutes(orsRoute())));
    const result = await service().routes({ origin: LISBOA, destination: SALDANHA });
    assert.equal(calls.length, 2);
    assert.ok(sentBody(0).alternative_routes);
    assert.equal(sentBody(1).alternative_routes, undefined);
    assert.equal(result.routes.length, 1);
  });
});

// ── Segunda fonte de moradas (Nominatim, SIMULADO) ────────────────────────
import {
  NominatimPlaceSearch,
  convertNominatimPlaces,
  matchScore,
  nameScore,
  withParticle,
  type PlaceSearchProvider,
} from "../../src/services/routeguard/nominatim-places.service.js";
import { mergePlaces } from "../../src/services/routeguard/routeguard.service.js";
import type { PlaceResult } from "../../src/services/routeguard/route-provider.service.js";

// Formato real do Nominatim (jsonv2 + addressdetails), com os valores do caso de 2026-11-30.
const NOMINATIM_LAZARO = [{
  lat: "39.2300353", lon: "-8.6846000", name: "Praceta de São Lázaro", addresstype: "road", type: "residential",
  display_name: "Praceta de São Lázaro, Marvila, Cidade de Santarém, Santarém, 2000-230, Portugal",
  address: { road: "Praceta de São Lázaro", suburb: "Marvila", city: "Santarém", postcode: "2000-230", country: "Portugal" },
}];
const NOMINATIM_BRAGA = [{
  lat: "41.55", lon: "-8.42", name: "Praceta André Soares", addresstype: "road", type: "residential",
  display_name: "Praceta André Soares, São José de São Lázaro, Braga, 4715-402, Portugal",
  address: { road: "Praceta André Soares", suburb: "São José de São Lázaro", city: "Braga", postcode: "4715-402" },
}];

function place(name: string, address: string, latitude = 41, longitude = -8): PlaceResult {
  return { id: "x", name, address, latitude, longitude, kind: "street" };
}

describe("RouteGuard: Nominatim (segunda fonte de moradas)", () => {
  test("converte para o formato SentriX com morada curta", () => {
    const [lazaro] = convertNominatimPlaces(NOMINATIM_LAZARO);
    assert.deepEqual(lazaro, {
      id: "osm-1", name: "Praceta de São Lázaro", address: "Praceta de São Lázaro, Marvila, Santarém, 2000-230",
      latitude: 39.230035, longitude: -8.6846, kind: "street",
    });
    assert.deepEqual(convertNominatimPlaces([{ lat: "x", lon: "1", display_name: "X" }, { lat: "95", lon: "1", display_name: "Y" }]), []);
    assert.throws(() => convertNominatimPlaces({ erro: true }));
  });

  test("acrescenta o 'de' só quando falta a seguir ao tipo de via", () => {
    assert.equal(withParticle("praceta são lázaro 9"), "praceta de são lázaro 9");
    assert.equal(withParticle("Rua Santa Catarina, Porto"), "Rua de Santa Catarina, Porto");
    assert.equal(withParticle("Praceta de São Lázaro"), null);
    assert.equal(withParticle("Rua do Almada"), null);
    assert.equal(withParticle("Estádio do Dragão"), null);
  });

  test("pontua pelo nome: palavras só na freguesia não contam como acerto", () => {
    const braga = place("Praceta André Soares", "Praceta André Soares, São José de São Lázaro, Braga");
    const santarem = place("Praceta de São Lázaro", "Praceta de São Lázaro, Marvila, Santarém");
    assert.equal(matchScore("praceta são lázaro 9", braga), 1, "na morada inteira estão todas");
    assert.ok(nameScore("praceta são lázaro 9", braga) < 1, "mas não no nome da rua");
    assert.equal(nameScore("praceta são lázaro 9", santarem), 1, "sem acentos, sem 'de' e sem o número");
    assert.equal(nameScore("Rua de Santa Catarina, Porto", place("Rua de Santa Catarina", "Rua de Santa Catarina, Porto")), 1);
  });

  test("sem acerto no nome, tenta uma vez com 'de' (caso real Praceta de São Lázaro)", async () => {
    const queries: string[] = [];
    const nominatim = new NominatimPlaceSearch({
      fetch: async (url) => {
        const q = new URL(url).searchParams.get("q") ?? "";
        queries.push(q);
        return json(200, q.includes(" de ") ? NOMINATIM_LAZARO : NOMINATIM_BRAGA);
      },
      throttle: (work) => work(),
      enabled: () => true,
    });
    const results = await nominatim.search("praceta são lázaro 9", { latitude: 41.15, longitude: -8.61 });
    assert.deepEqual(queries, ["praceta são lázaro 9", "praceta de são lázaro 9"]);
    assert.equal(results[0].name, "Praceta de São Lázaro");
  });

  test("envia identificação, país, língua e preferência pela zona, sem excluir o resto", async () => {
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const nominatim = new NominatimPlaceSearch({
      fetch: async (url, init) => { sent.push({ url, init }); return json(200, NOMINATIM_LAZARO); },
      throttle: (work) => work(),
      enabled: () => true,
    });
    await nominatim.search("Praceta de São Lázaro", { latitude: 41.15, longitude: -8.61 });
    const params = new URL(sent[0].url).searchParams;
    assert.equal(new URL(sent[0].url).origin, "https://nominatim.openstreetmap.org");
    assert.equal(params.get("countrycodes"), "pt");
    assert.equal(params.get("accept-language"), "pt");
    assert.equal(params.get("bounded"), "0");
    assert.match(new Headers(sent[0].init.headers).get("User-Agent") ?? "", /^SentriX\//);
  });

  test("junta as fontes: o nome certo primeiro, sem troços nem números repetidos", () => {
    const merged = mergePlaces(
      "praceta são lázaro 9",
      [place("Praceta André Soares", "Praceta André Soares, São José de São Lázaro, Braga", 41.55, -8.42),
        place("Praceta de São Lázaro", "Praceta de São Lázaro, Marvila, Santarém", 39.23, -8.68)],
      [place("Praceta São João 9", "Praceta São João 9, Barra", 40.63, -8.74),
        place("Praceta São João 6", "Praceta São João 6, Barra", 40.6301, -8.7401),
        place("Praceta de São Lázaro", "Praceta de São Lázaro, Santarém, Portugal", 39.2302, -8.6849)],
    );
    assert.deepEqual(merged.map((item) => item.name), ["Praceta de São Lázaro", "Praceta São João 9", "Praceta André Soares"]);
    assert.deepEqual(merged.map((item) => item.id), ["place-1", "place-2", "place-3"]);
  });

  test("desligado por configuração (ROUTEGUARD_NOMINATIM=off): não faz pedidos", async () => {
    let called = false;
    const nominatim = new NominatimPlaceSearch({ fetch: async () => { called = true; return json(200, []); }, enabled: () => false });
    assert.deepEqual(await nominatim.search("Porto", null), []);
    assert.equal(called, false);
  });
});

describe("RouteGuard: pesquisa com as duas fontes", () => {
  function withSecondary(secondary: PlaceSearchProvider, options: { key?: string | undefined; cache?: RouteGuardCache } = {}) {
    return new RouteGuardService({
      provider: provider(options), places: secondary, cache: options.cache ?? memoryCache(), quota, namespace: () => "sentrix_test",
    });
  }
  const osmOk: PlaceSearchProvider = { name: "osm", search: async () => convertNominatimPlaces(NOMINATIM_LAZARO) };
  const osmDown: PlaceSearchProvider = { name: "osm", search: async () => { throw new RouteGuardError("ROUTEGUARD_UNAVAILABLE"); } };

  test("o ORS não tem a rua mas o Nominatim tem: aparece em primeiro", async () => {
    handler = () => json(200, orsPlaces);
    const { results } = await withSecondary(osmOk).geocode("praceta são lázaro 9");
    assert.equal(results[0].name, "Praceta de São Lázaro");
  });

  test("o ORS falha (ou não tem chave): o Nominatim chega", async () => {
    handler = () => json(500, {});
    const logs = captureLogs();
    try {
      assert.equal((await withSecondary(osmOk).geocode("Praceta de São Lázaro")).results.length, 1);
      assert.equal((await withSecondary(osmOk, { key: undefined }).geocode("Praceta de São Lázaro")).results.length, 1);
    } finally {
      logs.restore();
    }
  });

  test("as duas fontes falham: erro, e uma resposta incompleta não fica na cache", async () => {
    handler = () => json(500, {});
    const logs = captureLogs();
    try {
      await rejectsWith(withSecondary(osmDown).geocode("Saldanha"), "ROUTEGUARD_UNAVAILABLE");
      handler = () => json(200, orsPlaces);
      const cache = memoryCache();
      const guard = withSecondary(osmDown, { cache });
      assert.equal((await guard.geocode("Saldanha")).results.length, 2);
      assert.equal(cache.store.size, 0, "só o ORS respondeu: não guarda");
    } finally {
      logs.restore();
    }
  });
});
