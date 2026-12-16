/**
 * Web Push (iPhone com a app no ecrã principal e browsers) — WP1–WP9.
 * A cifra é verificada contra o exemplo do RFC 8291 (apêndice A); o envio usa um duplo. Só sentrix_test.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createECDH, createPublicKey, createDecipheriv, createHmac, verify } from "node:crypto";
import {
  startServer, stopServer, testPrisma, createActiveTestUser, cleanupTestUser, httpRequest, authHeader,
} from "./helpers.js";
import { generateToken } from "../../src/lib/jwt.js";
import { redisNamespace } from "../../src/lib/redis-namespace.js";
import {
  b64url, encryptWebPush, isAllowedPushEndpoint, parseWebSubscription, vapidAuthorization, webPayload,
} from "../../src/services/push/web-push.js";
import { PushService, type PushMessage } from "../../src/services/push/push.service.js";

// RFC 8291, apêndice A.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

/** Lado do browser: decifra o corpo com a chave privada dele (para provar a ida e volta com chaves aleatórias). */
function decryptAsBrowser(body: Buffer, uaPrivate: Buffer, uaPublic: Buffer, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const idLen = body[20];
  const asPublic = body.subarray(21, 21 + idLen);
  const ct = body.subarray(21 + idLen);
  const ecdh = createECDH("prime256v1"); ecdh.setPrivateKey(uaPrivate);
  const shared = ecdh.computeSecret(asPublic);
  const h = (k: Buffer, d: Buffer) => createHmac("sha256", k).update(d).digest();
  const ikm = h(h(auth, shared), Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = h(salt, ikm);
  const cek = h(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = h(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, "delimitador do último registo");
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

function browserKeys() {
  const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
  const auth = Buffer.from("0123456789abcdef");
  return { priv: ecdh.getPrivateKey(), pub: ecdh.getPublicKey(), auth };
}
const APPLE = "https://web.push.apple.com/QGuQyavXutnMrewh_9GDgPKyrmxZ_example";

describe("Web Push: cifra, VAPID e validação", () => {
  test("WP1: a cifra reproduz byte a byte o exemplo do RFC 8291", () => {
    const out = encryptWebPush(Buffer.from(RFC.plaintext), RFC.uaPublic, RFC.auth, {
      asPrivate: b64url.decode(RFC.asPrivate), salt: b64url.decode(RFC.salt),
    });
    assert.equal(b64url.encode(out), RFC.body);
  });

  test("WP2: com chaves aleatórias, o browser decifra exatamente a mensagem", () => {
    const k = browserKeys();
    const m: PushMessage = { title: "Alerta SentriX", body: "A ignição foi ligada - AA-00-AA", urgent: true, data: { vehicleId: "7" } };
    const out = encryptWebPush(webPayload(m), b64url.encode(k.pub), b64url.encode(k.auth));
    const back = JSON.parse(decryptAsBrowser(out, k.priv, k.pub, k.auth));
    assert.deepEqual(back, { title: m.title, body: m.body, urgent: true, data: { vehicleId: "7" } });
  });

  test("WP3: o JWT VAPID é ES256 válido para a origem do serviço e dura 12 horas", () => {
    const ecdh = createECDH("prime256v1"); ecdh.generateKeys();
    const keys = { publicKey: b64url.encode(ecdh.getPublicKey()), privateKey: b64url.encode(ecdh.getPrivateKey()) };
    const h = vapidAuthorization(APPLE, keys, 1_000_000);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h);
    assert.ok(m, h);
    assert.equal(m[4], keys.publicKey);
    const claims = JSON.parse(b64url.decode(m[2]).toString());
    assert.deepEqual(claims, { aud: "https://web.push.apple.com", exp: 1_000_000 + 12 * 3600, sub: "https://sentrixguard.pt" });
    const pub = ecdh.getPublicKey();
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64url.encode(pub.subarray(1, 33)), y: b64url.encode(pub.subarray(33)) }, format: "jwk" });
    assert.ok(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, b64url.decode(m[3])));
  });

  test("WP4: só endereços dos serviços de push dos browsers são aceites", () => {
    for (const ok of [APPLE, "https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-db5p.notify.windows.com/w/?token=x"]) {
      assert.equal(isAllowedPushEndpoint(ok), true, ok);
    }
    for (const bad of ["http://web.push.apple.com/x", "https://127.0.0.1/x", "https://localhost/x", "https://evil.com/web.push.apple.com",
      "https://web.push.apple.com.evil.com/x", "https://web.push.apple.com:8443/x", "https://user:p@fcm.googleapis.com/x", "nada"]) {
      assert.equal(isAllowedPushEndpoint(bad), false, bad);
    }
  });

  test("WP5: subscrições com chaves erradas são recusadas", () => {
    const k = browserKeys();
    const good = { endpoint: APPLE, keys: { p256dh: b64url.encode(k.pub), auth: b64url.encode(k.auth) } };
    assert.deepEqual(parseWebSubscription(JSON.stringify(good)), good);
    assert.throws(() => parseWebSubscription({ ...good, keys: { ...good.keys, auth: "curto" } }));
    assert.throws(() => parseWebSubscription({ ...good, keys: { ...good.keys, p256dh: b64url.encode(k.pub.subarray(1)) } }));
    assert.throws(() => parseWebSubscription({ ...good, endpoint: "https://intranet.local/x" }));
    assert.throws(() => parseWebSubscription("{"));
  });
});

describe("Web Push: registo e envio", () => {
  const RUN = "wp" + Date.now().toString(36);
  let email = "";
  let userId = 0;
  let token = "";
  const k = browserKeys();
  const sub = { endpoint: `${APPLE}-${RUN}`, keys: { p256dh: b64url.encode(k.pub), auth: b64url.encode(k.auth) } };

  before(async () => {
    if (redisNamespace() !== "sentrix_test") throw new Error("ABORT: estes testes só correm em sentrix_test");
    await startServer();
    const u = await createActiveTestUser(RUN);
    email = u.email; userId = u.id; token = generateToken(u.id);
  });
  after(async () => {
    await testPrisma.pushToken.deleteMany({ where: { userId } });
    await cleanupTestUser(email);
    await stopServer();
  });

  test("WP6: a chave pública VAPID é pública e diz se o Web Push está ligado", async () => {
    const res = await httpRequest({ method: "GET", path: "/api/push/web-key" });
    assert.equal(res.status, 200);
    assert.ok("publicKey" in (res.body as Record<string, unknown>));
  });

  test("WP7: o browser regista a subscrição como plataforma web; endereços estranhos dão 400", async () => {
    const ok = await httpRequest({ method: "POST", path: "/api/push/tokens", headers: authHeader(token), body: { token: JSON.stringify(sub), platform: "web" } });
    assert.equal(ok.status, 200);
    const row = await testPrisma.pushToken.findFirst({ where: { userId } });
    assert.equal(row?.platform, "web");
    assert.deepEqual(JSON.parse(row!.token), sub);
    const bad = await httpRequest({ method: "POST", path: "/api/push/tokens", headers: authHeader(token),
      body: { token: JSON.stringify({ ...sub, endpoint: "https://10.0.0.1/x" }), platform: "web" } });
    assert.equal(bad.status, 400);
    const noAuth = await httpRequest({ method: "POST", path: "/api/push/tokens", body: { token: JSON.stringify(sub), platform: "web" } });
    assert.equal(noAuth.status, 401);
  });

  test("WP8: cada plataforma vai pelo seu remetente; subscrição expirada é apagada", async () => {
    await testPrisma.pushToken.create({ data: { userId, token: `android-${RUN}-xxxxxxxxxxxxxxxxxxxx`, platform: "android" } });
    const viaWeb: string[] = [], viaAndroid: string[] = [];
    const svc = new PushService({
      prisma: testPrisma,
      sender: async (t) => { viaAndroid.push(t); return "SENT"; },
      webSender: async (t) => { viaWeb.push(t); return "INVALID_TOKEN"; },
    });
    const n = await svc.sendToUser(userId, { title: "SentriX", body: "teste" });
    assert.equal(n, 1);
    assert.equal(viaAndroid.length, 1);
    assert.equal(viaWeb.length, 1);
    assert.deepEqual(JSON.parse(viaWeb[0]), sub);
    assert.equal(await testPrisma.pushToken.count({ where: { userId, platform: "web" } }), 0);
  });

  test("WP9: sem remetente web configurado, as subscrições web são ignoradas sem erro", async () => {
    await testPrisma.pushToken.create({ data: { userId, token: JSON.stringify(sub), platform: "web" } });
    const svc = new PushService({ prisma: testPrisma, sender: async () => "SENT", webSender: null });
    assert.equal(await svc.sendToUser(userId, { title: "SentriX", body: "teste" }), 1);
    assert.equal(await testPrisma.pushToken.count({ where: { userId, platform: "web" } }), 1);
  });
});
