// RouteGuard — testes por HTTP (Express + autenticação + Redis de teste + sentrix_test).
// O OpenRouteService é SIMULADO (fetch substituído para api.heigit.org): não se gasta quota,
// não sai nenhum pedido para a Internet e não é usada nenhuma chave real. Isto NÃO é um teste de integração
// com o fornecedor real: esse tem de ser feito à parte, com uma chave autorizada.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  TEST_DB_URL,
  authHeader,
  cleanupTestUser,
  createActiveTestUser,
  httpRequest,
  startServer,
  stopServer,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";

const STAMP = Date.now().toString().slice(-7);
const FAKE_KEY = "chave-ors-integracao-que-nunca-pode-sair";
const emails: string[] = [];
let token = "";
let calls: { url: string; init: RequestInit }[] = [];
let ors: (url: string, init: RequestInit) => Response | Promise<Response>;
const realFetch = globalThis.fetch;
let osmCalls: string[] = [];
let osm: (url: string) => Response | Promise<Response>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const ROUTE = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      bbox: [-9.1427, 38.7223, -9.1393, 38.7369],
      geometry: { type: "LineString", coordinates: [[-9.1393, 38.7223], [-9.141, 38.73], [-9.1427, 38.7369]] },
      properties: {
        summary: { distance: 2150.4, duration: 312.7 },
        segments: [{ steps: [{ distance: 2150.4, duration: 312.7, type: 11, instruction: "Siga pela Avenida", name: "Avenida" }] }],
        extras: { tollways: { values: [[0, 2, 0]], summary: [{ value: 0, distance: 2150.4, amount: 100 }] } },
      },
    },
  ],
};

const PLACES = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", geometry: { type: "Point", coordinates: [-9.1427, 38.7369] }, properties: { name: "Saldanha", label: "Saldanha, Lisboa", layer: "neighbourhood" } },
  ],
};

// Cada teste usa pontos próprios, para nunca apanhar uma resposta guardada na cache por outro teste.
let pointSeq = 0;
function trip() {
  pointSeq += 1;
  const offset = (Number(STAMP) % 1000) / 1e5 + pointSeq / 1e3;
  return {
    origin: { latitude: 38.7 + offset, longitude: -9.14 },
    destination: { latitude: 38.75 + offset, longitude: -9.15 },
  };
}

const routes = (body: unknown, auth: string | null = token) =>
  httpRequest({ method: "POST", path: "/api/routeguard/routes", body, headers: auth ? authHeader(auth) : {} });

const geocode = (q: string | null, auth: string | null = token) =>
  httpRequest({
    method: "GET",
    path: `/api/routeguard/geocode${q === null ? "" : `?q=${encodeURIComponent(q)}`}`,
    headers: auth ? authHeader(auth) : {},
  });

const code = (body: unknown) => (body as { code?: string }).code;

before(async () => {
  assert.equal(new URL(TEST_DB_URL).pathname, "/sentrix_test");
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.heigit.org")) {
      calls.push({ url, init: init ?? {} });
      return ors(url, init ?? {});
    }
    // Nominatim (segunda fonte de moradas) também simulado: nunca vai à Internet nos testes.
    if (url.startsWith("https://nominatim.openstreetmap.org")) {
      osmCalls.push(url);
      return osm(url);
    }
    return realFetch(input, init);
  }) as typeof fetch;

  await startServer();
  const user = await createActiveTestUser(`rg${STAMP}`);
  emails.push(user.email);
  token = generateToken(user.id);
});

beforeEach(() => {
  calls = [];
  process.env.ORS_API_KEY = FAKE_KEY;
  process.env.ROUTEGUARD_TIMEOUT_MS = "2000";
  process.env.ROUTEGUARD_GEOCODE_RATE_LIMIT = "100000";
  process.env.ROUTEGUARD_ROUTES_RATE_LIMIT = "100000";
  process.env.ROUTEGUARD_ORS_ROUTES_PER_MIN = "100000";
  process.env.ROUTEGUARD_ORS_ROUTES_PER_DAY = "100000";
  process.env.ROUTEGUARD_ORS_GEOCODE_PER_MIN = "100000";
  process.env.ROUTEGUARD_ORS_GEOCODE_PER_DAY = "100000";
  ors = (url) => json(200, url.includes("/pelias/") ? PLACES : ROUTE);
  osmCalls = [];
  osm = () => json(200, []);
});

after(async () => {
  globalThis.fetch = realFetch;
  for (const name of Object.keys(process.env)) {
    if (name === "ORS_API_KEY" || name.startsWith("ROUTEGUARD_")) delete process.env[name];
  }
  for (const email of emails) await cleanupTestUser(email).catch(() => {});
  await stopServer();
});

describe("RouteGuard HTTP: pedidos válidos", () => {
  test("geocodificação devolve resultados normalizados, sem dados internos", async () => {
    // Pesquisa única: a cache do Redis de teste guarda moradas 24 h e a limpeza dos testes não a apaga.
    const { status, body, headers } = await geocode(`Saldanha Lisboa ${STAMP}`);
    assert.equal(status, 200);
    const result = body as { success: boolean; results: unknown[]; cached: boolean; attribution: string };
    assert.equal(result.success, true);
    assert.deepEqual(result.results, [
      { id: "place-1", name: "Saldanha", address: "Saldanha, Lisboa", latitude: 38.7369, longitude: -9.1427, kind: "neighbourhood" },
    ]);
    assert.match(result.attribution, /OpenStreetMap/);
    assert.equal(headers["cache-control"], "no-store");
    assert.ok(!JSON.stringify(body).includes(FAKE_KEY));
    assert.equal(new Headers(calls[0].init.headers).get("Authorization"), FAKE_KEY);
  });

  test("percursos devolvem o contrato normalizado", async () => {
    const { status, body } = await routes({ ...trip(), avoidTolls: false });
    assert.equal(status, 200);
    const result = body as {
      success: boolean; avoidTolls: boolean; cached: boolean;
      routes: Array<Record<string, unknown>>; limitations: Array<{ code: string; message: string }>;
    };
    assert.equal(result.success, true);
    assert.equal(result.avoidTolls, false);
    assert.equal(result.cached, false);
    assert.equal(result.routes.length, 1);
    assert.deepEqual(Object.keys(result.routes[0]).sort(), ["bbox", "distanceM", "durationS", "geometry", "id", "instructions", "tolls"]);
    assert.equal((result.routes[0].geometry as { type: string }).type, "LineString");
    assert.deepEqual(result.routes[0].tolls, { available: true, hasTolls: false, tollDistanceM: 0 });
    assert.ok(result.limitations.some((item) => item.code === "NO_ALTERNATIVES_FOUND"));
    assert.ok(!JSON.stringify(body).includes(FAKE_KEY));
  });

  test("o mesmo pedido vem da cache (Redis de teste) sem novo pedido ao fornecedor", async () => {
    const same = trip();
    assert.equal((await routes(same)).status, 200);
    const second = await routes(same);
    assert.equal(second.status, 200);
    assert.equal((second.body as { cached: boolean }).cached, true);
    assert.equal(calls.length, 1);
  });

  test("evitar portagens chega ao fornecedor", async () => {
    const { status } = await routes({ ...trip(), avoidTolls: true });
    assert.equal(status, 200);
    assert.deepEqual(JSON.parse(String(calls[0].init.body)).options, { avoid_features: ["tollways"] });
  });
});

describe("RouteGuard HTTP: validação e segurança", () => {
  test("7. sem autenticação: 401 e nada sai para o fornecedor", async () => {
    assert.equal((await routes(trip(), null)).status, 401);
    assert.equal((await geocode("Saldanha", null)).status, 401);
    assert.equal((await routes(trip(), "token-invalido")).status, 401);
    assert.equal(calls.length, 0);
  });

  test("coordenadas inválidas e fora dos limites: 400", async () => {
    for (const body of [
      {},
      { origin: { latitude: 91, longitude: 0 }, destination: { latitude: 38.7, longitude: -9.1 } },
      { origin: { latitude: 38.7, longitude: -181 }, destination: { latitude: 38.7, longitude: -9.1 } },
      { origin: { latitude: "38.7", longitude: -9.1 }, destination: { latitude: 38.8, longitude: -9.1 } },
      { ...trip(), avoidTolls: "não" },
    ]) {
      const { status, body: response } = await routes(body);
      assert.equal(status, 400, JSON.stringify(body));
      assert.equal(code(response), "VALIDATION_ERROR");
    }
    assert.equal((await geocode(null)).status, 400);
    assert.equal((await geocode("ab")).status, 400);
    assert.equal(calls.length, 0);
  });

  test("8. limite de pedidos por conta: 429", async () => {
    const limited = await createActiveTestUser(`rgl${STAMP}`);
    emails.push(limited.email);
    const auth = generateToken(limited.id);
    process.env.ROUTEGUARD_ROUTES_RATE_LIMIT = "1";
    assert.equal((await routes(trip(), auth)).status, 200);
    const second = await routes(trip(), auth);
    assert.equal(second.status, 429);
    assert.equal(code(second.body), "ROUTEGUARD_RATE_LIMITED");
    assert.equal(calls.length, 1);
  });

  test("quota global do fornecedor esgotada: 503 sem pedido ao fornecedor", async () => {
    process.env.ROUTEGUARD_ORS_ROUTES_PER_MIN = "1";
    // O contador do minuto pode já ter pedidos de testes anteriores: só o segundo é garantido.
    await routes(trip());
    const before = calls.length;
    const second = await routes(trip());
    assert.equal(second.status, 503);
    assert.equal(code(second.body), "ROUTEGUARD_QUOTA");
    assert.equal(calls.length, before);
  });
});

describe("RouteGuard HTTP: falhas", () => {
  test("14. sem ORS_API_KEY: 503 ROUTEGUARD_NOT_CONFIGURED", async () => {
    delete process.env.ORS_API_KEY;
    const { status, body } = await routes(trip());
    assert.equal(status, 503);
    assert.equal(code(body), "ROUTEGUARD_NOT_CONFIGURED");
    assert.equal(calls.length, 0);
  });

  test("9. fornecedor indisponível: 503 sem detalhes internos", async () => {
    ors = () => json(500, { error: "stack trace interno do fornecedor" });
    const { status, body } = await routes(trip());
    assert.equal(status, 503);
    assert.equal(code(body), "ROUTEGUARD_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(body), /stack trace|openrouteservice\.org\/v2/);
  });

  test("10. timeout: 504", async () => {
    process.env.ROUTEGUARD_TIMEOUT_MS = "100";
    ors = (_url, init) =>
      new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    const { status, body } = await routes(trip());
    assert.equal(status, 504);
    assert.equal(code(body), "ROUTEGUARD_TIMEOUT");
  });

  test("moradas: o ORS demora demais mas o Nominatim responde (200)", async () => {
    process.env.ROUTEGUARD_TIMEOUT_MS = "100";
    ors = (_url, init) =>
      new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    osm = () => json(200, [{
      lat: "39.2300353", lon: "-8.6846", name: "Praceta de São Lázaro", addresstype: "road", type: "residential",
      display_name: "Praceta de São Lázaro, Marvila, Santarém, 2000-230, Portugal",
      address: { road: "Praceta de São Lázaro", suburb: "Marvila", city: "Santarém", postcode: "2000-230" },
    }]);
    const { status, body } = await geocode(`Praceta de São Lázaro ${STAMP}`);
    assert.equal(status, 200);
    const results = (body as { results: Array<{ name: string; address: string }> }).results;
    assert.equal(results[0].name, "Praceta de São Lázaro");
    assert.equal(results[0].address, "Praceta de São Lázaro, Marvila, Santarém, 2000-230");
    assert.ok(osmCalls.length >= 1);
    assert.match(new URL(osmCalls[0]).searchParams.get("countrycodes") ?? "", /pt/);
  });

  test("moradas: as duas fontes falham → 503", async () => {
    ors = () => json(500, {});
    osm = () => json(503, {});
    const { status, body } = await geocode(`Rua Inexistente ${STAMP}`);
    assert.equal(status, 503);
    assert.equal(code(body), "ROUTEGUARD_UNAVAILABLE");
  });

  test("11. resposta externa inválida: 503", async () => {
    ors = () => json(200, { features: [{ type: "Feature", geometry: { type: "LineString", coordinates: [[999, 999], [0, 0]] }, properties: {} }] });
    const { status, body } = await routes(trip());
    assert.equal(status, 503);
    assert.equal(code(body), "ROUTEGUARD_UNAVAILABLE");
  });

  test("sem percurso entre os pontos: 422", async () => {
    ors = () => json(404, { error: { code: 2009 } });
    const { status, body } = await routes(trip());
    assert.equal(status, 422);
    assert.equal(code(body), "ROUTEGUARD_NO_ROUTE");
  });
});

describe("RouteGuard HTTP: locais guardados na conta", () => {
  const home = { kind: "home", label: "Casa", point: { label: "Praceta de São Lázaro", detail: "Marvila, Santarém, 2000-230", latitude: 39.230035, longitude: -8.6846 } };
  const gym = { kind: "custom", label: "Ginásio", point: { label: "Estádio do Dragão", detail: null, latitude: 41.16, longitude: -8.58 } };
  const put = (places: unknown, auth: string | null = token) =>
    httpRequest({ method: "PUT", path: "/api/routeguard/places", body: { places }, headers: auth ? authHeader(auth) : {} });
  const list = (auth: string = token) => httpRequest({ method: "GET", path: "/api/routeguard/places", headers: authHeader(auth) });

  test("guardar e ler a lista (aparece em qualquer dispositivo da conta)", async () => {
    assert.equal((await list()).status, 200);
    const r = await put([home, gym]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const places = ((await list()).body as { places: Array<{ id: string; kind: string; label: string; point: { latitude: number } }> }).places;
    assert.deepEqual(places.map((p) => [p.kind, p.label]), [["home", "Casa"], ["custom", "Ginásio"]]);
    assert.equal(places[0].id, "home");
    assert.match(places[1].id, /^custom-\d+$/);
    assert.equal(places[0].point.latitude, 39.230035);
  });

  test("validação: uma só Casa, coordenadas, máximo de 10, sem sessão", async () => {
    assert.equal((await put([home, home])).status, 400);
    assert.equal((await put([{ ...gym, point: { ...gym.point, latitude: 95 } }])).status, 400);
    assert.equal((await put(Array.from({ length: 11 }, () => gym))).status, 400);
    assert.equal((await put("lista")).status, 400);
    assert.equal((await put([home], null)).status, 401);
  });

  test("cada conta só vê os seus; guardar substitui a lista", async () => {
    const other = await createActiveTestUser(`rgp${STAMP}`);
    emails.push(other.email);
    const otherToken = generateToken(other.id);
    assert.deepEqual(((await list(otherToken)).body as { places: unknown[] }).places, []);
    assert.equal((await put([gym], otherToken)).status, 200);
    assert.equal(((await list()).body as { places: unknown[] }).places.length, 2, "a primeira conta não muda");
    assert.equal((await put([])).status, 200);
    assert.deepEqual(((await list()).body as { places: unknown[] }).places, []);
  });
});
