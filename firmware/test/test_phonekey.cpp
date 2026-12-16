// SentriX — testes nativos da chave do telemóvel (lib/sxkey). Executados a partir do main() de test_blackbox.cpp.

#ifdef NATIVE_TEST

#include <unity.h>
#include <string.h>
#include <stddef.h>
#include <stdio.h>
#include <sxk_crypto.h>
#include <sxk_phonekey.h>
#include <sxk_wire.h>

using namespace sxk;

static void hex(const uint8_t* b, size_t n, char* out) {
    for (size_t i = 0; i < n; ++i) sprintf(out + 2 * i, "%02x", b[i]);
    out[2 * n] = '\0';
}
static void sha(const char* s, char* out) {
    uint8_t d[32]; sha256((const uint8_t*)s, strlen(s), d); hex(d, 32, out);
}

// ── Criptografia: vetores oficiais ──
void test_K01_sha256_nist_vectors() {
    char h[65];
    sha("abc", h);
    TEST_ASSERT_EQUAL_STRING("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", h);
    sha("", h);
    TEST_ASSERT_EQUAL_STRING("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", h);
    sha("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", h);
    TEST_ASSERT_EQUAL_STRING("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", h);
    // Em pedaços de tamanhos variados dá o mesmo resultado.
    const char* m = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
    Sha256 s; uint8_t d[32];
    s.update((const uint8_t*)m, 3); s.update((const uint8_t*)m + 3, 50); s.update((const uint8_t*)m + 53, strlen(m) - 53);
    s.finish(d); hex(d, 32, h);
    TEST_ASSERT_EQUAL_STRING("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", h);
}

void test_K02_hmac_rfc4231_vectors() {
    uint8_t out[32]; char h[65];
    uint8_t k1[20]; memset(k1, 0x0b, sizeof(k1));
    hmacSha256(k1, 20, (const uint8_t*)"Hi There", 8, out); hex(out, 32, h);
    TEST_ASSERT_EQUAL_STRING("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7", h);
    const char* d2 = "what do ya want for nothing?";
    hmacSha256((const uint8_t*)"Jefe", 4, (const uint8_t*)d2, strlen(d2), out); hex(out, 32, h);
    TEST_ASSERT_EQUAL_STRING("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843", h);
    uint8_t k6[131]; memset(k6, 0xaa, sizeof(k6));
    const char* d6 = "Test Using Larger Than Block-Size Key - Hash Key First";
    hmacSha256(k6, 131, (const uint8_t*)d6, strlen(d6), out); hex(out, 32, h);
    TEST_ASSERT_EQUAL_STRING("60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54", h);
}

void test_K03_constant_time_compare() {
    uint8_t a[32], b[32];
    memset(a, 7, 32); memcpy(b, a, 32);
    TEST_ASSERT_TRUE(equalConstTime(a, b, 32));
    b[31] ^= 1; TEST_ASSERT_FALSE(equalConstTime(a, b, 32));
    b[31] ^= 1; b[0] ^= 0x80; TEST_ASSERT_FALSE(equalConstTime(a, b, 32));
}

// ── Desafio-resposta ──
static const PhoneContext NOCTX;
static const uint8_t DEV[DEVICE_ID_LEN] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
static PhoneKey phone(uint8_t id, uint8_t seed) {
    PhoneKey k; k.id = id;
    for (size_t i = 0; i < SECRET_LEN; ++i) { k.presenceSecret[i] = (uint8_t)(seed + i); k.authSecret[i] = (uint8_t)(seed * 3 + 7 * i); }
    return k;
}
static Challenge issue(KeyVerifier& v, uint32_t now, uint8_t r) {
    uint8_t rnd[NONCE_LEN]; memset(rnd, r, sizeof(rnd));
    return v.issue(now, rnd);
}

void test_K04_valid_proofs_accepted_once() {
    KeyVerifier v(DEV);
    PhoneKey p = phone(5, 40); v.setPhones(&p, 1);
    const Challenge c = issue(v, 1000, 0x11);
    uint8_t tagA[TAG_LEN], tagP[TAG_LEN];
    computeProof(p.authSecret, ProofKind::AUTH, DEV, c, NOCTX, tagA);
    computeProof(p.presenceSecret, ProofKind::PRESENCE, DEV, c, NOCTX, tagP);
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::OK, (int)v.verify(1500, 5, ProofKind::PRESENCE, NOCTX, tagP));
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::OK, (int)v.verify(1600, 5, ProofKind::AUTH, NOCTX, tagA));
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::REPLAY, (int)v.verify(1700, 5, ProofKind::AUTH, NOCTX, tagA));       // repetição
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::REPLAY, (int)v.verify(1700, 5, ProofKind::PRESENCE, NOCTX, tagP));
}

void test_K05_wrong_key_kind_device_or_challenge_rejected() {
    KeyVerifier v(DEV);
    PhoneKey ps[2] = {phone(5, 40), phone(9, 90)}; v.setPhones(ps, 2);
    const Challenge c = issue(v, 0, 0x22);
    uint8_t t[TAG_LEN];
    computeProof(ps[0].presenceSecret, ProofKind::AUTH, DEV, c, NOCTX, t);              // chave de presença a fingir AUTH
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::BAD_TAG, (int)v.verify(10, 5, ProofKind::AUTH, NOCTX, t));
    computeProof(ps[0].authSecret, ProofKind::AUTH, DEV, c, NOCTX, t);                  // resposta certa, telemóvel errado
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::BAD_TAG, (int)v.verify(10, 9, ProofKind::AUTH, NOCTX, t));
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::UNKNOWN_KEY, (int)v.verify(10, 7, ProofKind::AUTH, NOCTX, t));
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::UNKNOWN_KEY, (int)v.verify(10, 0, ProofKind::AUTH, NOCTX, t));
    uint8_t other[DEVICE_ID_LEN]; memcpy(other, DEV, sizeof(other)); other[0] ^= 1;   // outro dispositivo
    computeProof(ps[0].authSecret, ProofKind::AUTH, other, c, NOCTX, t);
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::BAD_TAG, (int)v.verify(10, 5, ProofKind::AUTH, NOCTX, t));
    // Resposta a um desafio antigo não serve depois de um novo desafio.
    uint8_t old[TAG_LEN]; computeProof(ps[0].authSecret, ProofKind::AUTH, DEV, c, NOCTX, old);
    issue(v, 100, 0x33);
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::BAD_TAG, (int)v.verify(110, 5, ProofKind::AUTH, NOCTX, old));
    // Um só bit trocado.
    const Challenge c2 = issue(v, 200, 0x44);
    computeProof(ps[1].authSecret, ProofKind::AUTH, DEV, c2, NOCTX, t); t[TAG_LEN - 1] ^= 1;
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::BAD_TAG, (int)v.verify(210, 9, ProofKind::AUTH, NOCTX, t));
    t[TAG_LEN - 1] ^= 1;
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::OK, (int)v.verify(210, 9, ProofKind::AUTH, NOCTX, t));   // erro não gasta
}

void test_K06_expiry_no_challenge_and_revocation() {
    KeyVerifier v(DEV);
    PhoneKey p = phone(5, 40); v.setPhones(&p, 1);
    uint8_t t[TAG_LEN]; memset(t, 0, sizeof(t));
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::NO_CHALLENGE, (int)v.verify(0, 5, ProofKind::AUTH, NOCTX, t));
    const Challenge c = issue(v, 0xFFFFF000UL, 0x55);                             // dá a volta aos 32 bits
    computeProof(p.authSecret, ProofKind::AUTH, DEV, c, NOCTX, t);
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::OK, (int)v.verify(0xFFFFF000UL + 5000, 5, ProofKind::AUTH, NOCTX, t));
    const Challenge c2 = issue(v, 100, 0x66);
    computeProof(p.authSecret, ProofKind::AUTH, DEV, c2, NOCTX, t);
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::EXPIRED, (int)v.verify(5101, 5, ProofKind::AUTH, NOCTX, t));
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::NO_CHALLENGE, (int)v.verify(5102, 5, ProofKind::AUTH, NOCTX, t));
    // Revogação: o servidor deixa de enviar o telemóvel.
    const Challenge c3 = issue(v, 6000, 0x77);
    computeProof(p.authSecret, ProofKind::AUTH, DEV, c3, NOCTX, t);
    v.setPhones(nullptr, 0);
    TEST_ASSERT_EQUAL_INT(0, v.phoneCount());
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::UNKNOWN_KEY, (int)v.verify(6001, 5, ProofKind::AUTH, NOCTX, t));
    // Lista com mais do que o máximo e entradas vazias.
    PhoneKey many[6] = {phone(1, 1), phone(0, 2), phone(2, 3), phone(3, 4), phone(4, 5), phone(5, 6)};
    v.setPhones(many, 6);
    TEST_ASSERT_EQUAL_INT(MAX_PHONES, v.phoneCount());
}

void test_K07_proof_message_layout() {
    Challenge c; c.counter = 0x01020304; memset(c.nonce, 0xAB, NONCE_LEN);
    PhoneContext x; x.hasLocation = true; x.latE7 = 387223000; x.lonE7 = -91393000; x.accuracyM = 0x0123;
    x.speedDms = 0x0456; x.moving = true;
    uint8_t m[PROOF_MSG_LEN];
    TEST_ASSERT_EQUAL_UINT32(54, PROOF_MSG_LEN);
    buildProofMessage(ProofKind::AUTH, DEV, c, x, m);
    TEST_ASSERT_EQUAL_MEMORY("SXK2", m, 4);
    TEST_ASSERT_EQUAL_UINT8('A', m[4]);
    TEST_ASSERT_EQUAL_MEMORY(DEV, m + 5, DEVICE_ID_LEN);
    TEST_ASSERT_EQUAL_UINT8(0xAB, m[21]);
    TEST_ASSERT_EQUAL_UINT8(0x01, m[37]); TEST_ASSERT_EQUAL_UINT8(0x04, m[40]);
    TEST_ASSERT_EQUAL_UINT8(0x03, m[41]);                                   // posição + em movimento
    const uint32_t lat = ((uint32_t)m[42] << 24) | ((uint32_t)m[43] << 16) | ((uint32_t)m[44] << 8) | m[45];
    const uint32_t lon = ((uint32_t)m[46] << 24) | ((uint32_t)m[47] << 16) | ((uint32_t)m[48] << 8) | m[49];
    TEST_ASSERT_EQUAL_INT32(387223000, (int32_t)lat);
    TEST_ASSERT_EQUAL_INT32(-91393000, (int32_t)lon);
    TEST_ASSERT_EQUAL_UINT8(0x01, m[50]); TEST_ASSERT_EQUAL_UINT8(0x23, m[51]);
    TEST_ASSERT_EQUAL_UINT8(0x04, m[52]); TEST_ASSERT_EQUAL_UINT8(0x56, m[53]);
    buildProofMessage(ProofKind::PRESENCE, DEV, c, NOCTX, m);
    TEST_ASSERT_EQUAL_UINT8('P', m[4]);
    TEST_ASSERT_EQUAL_UINT8(0x00, m[41]);
    for (int i = 42; i < 52; ++i) TEST_ASSERT_EQUAL_UINT8(0, m[i]);           // sem posição: zeros
}

// ── Regras ──
static const uint32_t S = 1000;
struct KSim {
    KeyMonitor m;
    uint32_t t = 100 * S;
    int ign = 0; bool moving = false; bool enrolled = true;
    CarState car;                         // posição/velocidade GNSS do carro (car.hasFix)
    PhoneContext ctx;                     // contexto que o telemóvel envia
    int counts[KEY_EVENT_COUNT] = {0, 0, 0, 0, 0, 0};
    KeyOutput last;
    void step(uint32_t ms, uint32_t dt = S) {
        for (uint32_t e = 0; e < ms; e += dt) {
            car.ignition = ign; car.moving = moving;
            last = m.update(t, car, enrolled);
            if (last.event != KeyEvent::NONE) counts[(int)last.event]++;
            t += dt;
        }
    }
    // Telemóvel a responder a cada 5 s durante ms.
    void withPhone(uint32_t ms, ProofKind k) {
        for (uint32_t e = 0; e < ms; e += 5 * S) { m.onProof(t, k, ctx); step(5 * S); }
    }
    int n(KeyEvent e) const { return counts[(int)e]; }
};

void test_K08_owner_unlocks_before_or_after_ignition() {
    KSim s;
    s.withPhone(20 * S, ProofKind::PRESENCE);
    s.m.onProof(s.t, ProofKind::AUTH);                    // desbloqueou ao chegar
    s.step(40 * S);                                       // ainda não ligou (40 s)
    s.ign = 1; s.withPhone(120 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    TEST_ASSERT_TRUE(s.last.cycleAuthorized);
    // Desbloqueia só 20 s depois de ligar: também autoriza.
    KSim l;
    l.ign = 1; l.withPhone(20 * S, ProofKind::PRESENCE);
    l.m.onProof(l.t, ProofKind::AUTH);
    l.withPhone(60 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, l.n(KeyEvent::IGNITION_WITHOUT_KEY));
}

void test_K09_ignition_without_key_alerts_once_after_grace() {
    KSim s;
    s.ign = 1;
    s.step(30 * S);                                       // avaliações aos 0…29 s
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    s.step(1 * S);                                        // aos 30 s
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    TEST_ASSERT_FALSE(s.last.ownerPresent);
    s.step(600 * S);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    // Novo ciclo: volta a avaliar.
    s.ign = 0; s.step(10 * S); s.ign = 1; s.step(31 * S);
    TEST_ASSERT_EQUAL_INT(2, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
}

void test_K10_locked_owner_phone_present_still_alerts() {
    // O ladrão levou o telemóvel bloqueado (ou ficou esquecido no carro): presença sim, AUTH não.
    KSim s;
    s.ign = 1;
    s.withPhone(35 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    TEST_ASSERT_TRUE(s.last.ownerPresent);
}

void test_K11_old_auth_does_not_count() {
    KSim s;
    s.m.onProof(s.t, ProofKind::AUTH);
    s.step(61 * S);                                       // AUTH há 61 s
    s.ign = 1; s.step(31 * S);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    KSim e;                                               // limite: 60 s ainda conta
    e.m.onProof(e.t, ProofKind::AUTH);
    e.step(60 * S);
    e.ign = 1; e.step(31 * S);
    TEST_ASSERT_EQUAL_INT(0, e.n(KeyEvent::IGNITION_WITHOUT_KEY));
}

void test_K12_forgotten_phone() {
    KSim s;
    s.ign = 1; s.m.onProof(s.t, ProofKind::AUTH); s.withPhone(60 * S, ProofKind::PRESENCE);
    s.ign = 0;                                            // estacionou; o telemóvel ficou lá dentro
    s.withPhone(295 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::PHONE_FORGOTTEN));
    s.withPhone(10 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::PHONE_FORGOTTEN));
    s.withPhone(600 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::PHONE_FORGOTTEN));
    // O dono saiu com o telemóvel: nada.
    KSim o;
    o.ign = 1; o.m.onProof(o.t, ProofKind::AUTH); o.withPhone(60 * S, ProofKind::PRESENCE);
    o.ign = 0; o.withPhone(10 * S, ProofKind::PRESENCE);
    o.step(600 * S);
    TEST_ASSERT_EQUAL_INT(0, o.n(KeyEvent::PHONE_FORGOTTEN));
    // Saiu e voltou a meio (foi às compras e voltou): não é esquecido.
    KSim b;
    b.ign = 0; b.withPhone(10 * S, ProofKind::PRESENCE);
    b.step(120 * S);
    b.withPhone(600 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, b.n(KeyEvent::PHONE_FORGOTTEN));
    // A ser rebocado (movimento): não é altura deste aviso.
    KSim r;
    r.ign = 0; r.moving = true; r.withPhone(600 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, r.n(KeyEvent::PHONE_FORGOTTEN));
}

void test_K13_restart_without_leaving_is_fine() {
    // Dono desliga e volta a ligar o motor sem sair, com o telemóvel desbloqueado: sem alertas.
    KSim s;
    s.ign = 1; s.m.onProof(s.t, ProofKind::AUTH); s.withPhone(60 * S, ProofKind::PRESENCE);
    s.ign = 0; s.withPhone(20 * S, ProofKind::PRESENCE);
    s.m.onProof(s.t, ProofKind::AUTH);
    s.ign = 1; s.withPhone(60 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::PHONE_FORGOTTEN));
}

void test_K14_phone_leaves_moving_car() {
    KSim s;
    s.ign = 1; s.m.onProof(s.t, ProofKind::AUTH);
    s.moving = true; s.withPhone(60 * S, ProofKind::PRESENCE);
    // O dono é tirado do carro com o telemóvel; o carro segue. Última resposta agora.
    s.m.onProof(s.t, ProofKind::PRESENCE);
    s.step(20 * S);                                       // avaliações aos 0…19 s sem resposta
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::PHONE_LEFT_MOVING));
    s.step(1 * S);                                        // aos 20 s
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::PHONE_LEFT_MOVING));
    s.step(300 * S);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::PHONE_LEFT_MOVING));
    // Parado com a ignição ligada (dono saiu para abrir o portão): nada.
    KSim p;
    p.ign = 1; p.m.onProof(p.t, ProofKind::AUTH); p.withPhone(30 * S, ProofKind::PRESENCE);
    p.moving = false; p.step(120 * S);
    TEST_ASSERT_EQUAL_INT(0, p.n(KeyEvent::PHONE_LEFT_MOVING));
    // Ciclo não autorizado: já houve IGNITION_WITHOUT_KEY; não repete com PHONE_LEFT_MOVING.
    KSim u;
    u.ign = 1; u.moving = true; u.withPhone(40 * S, ProofKind::PRESENCE); u.step(120 * S);
    TEST_ASSERT_EQUAL_INT(1, u.n(KeyEvent::IGNITION_WITHOUT_KEY));
    TEST_ASSERT_EQUAL_INT(0, u.n(KeyEvent::PHONE_LEFT_MOVING));
}

void test_K15_no_phones_or_unknown_ignition_means_no_rules() {
    KSim s; s.enrolled = false;
    s.ign = 1; s.step(120 * S);
    s.ign = 0; s.withPhone(600 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::IGNITION_WITHOUT_KEY) + s.n(KeyEvent::PHONE_FORGOTTEN));
    KSim u; u.ign = -1; u.withPhone(600 * S, ProofKind::PRESENCE); u.step(600 * S);
    TEST_ASSERT_EQUAL_INT(0, u.n(KeyEvent::IGNITION_WITHOUT_KEY) + u.n(KeyEvent::PHONE_FORGOTTEN) + u.n(KeyEvent::PHONE_LEFT_MOVING));
}

void test_K16_millis_wraparound() {
    KSim s; s.t = 0xFFFFFFFFUL - 10 * S;
    s.ign = 1; s.step(31 * S);                            // dá a volta
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    KSim a; a.t = 0xFFFFFFFFUL - 30 * S;
    a.m.onProof(a.t, ProofKind::AUTH);
    a.step(20 * S); a.ign = 1; a.step(40 * S);
    TEST_ASSERT_EQUAL_INT(0, a.n(KeyEvent::IGNITION_WITHOUT_KEY));
}

void test_K17_names() {
    TEST_ASSERT_EQUAL_STRING("IGNITION_WITHOUT_KEY", keyEventStr(KeyEvent::IGNITION_WITHOUT_KEY));
    TEST_ASSERT_EQUAL_STRING("PHONE_FORGOTTEN", keyEventStr(KeyEvent::PHONE_FORGOTTEN));
    TEST_ASSERT_EQUAL_STRING("PHONE_LEFT_MOVING", keyEventStr(KeyEvent::PHONE_LEFT_MOVING));
    TEST_ASSERT_EQUAL_STRING("NONE", keyEventStr(KeyEvent::NONE));
    TEST_ASSERT_EQUAL_STRING("RELAY_SUSPECTED", keyEventStr(KeyEvent::RELAY_SUSPECTED));
    TEST_ASSERT_EQUAL_STRING("MOVING_WITHOUT_KEY", keyEventStr(KeyEvent::MOVING_WITHOUT_KEY));
    TEST_ASSERT_EQUAL_STRING("REPLAY", verifyResultStr(VerifyResult::REPLAY));
}

void test_K18_auth_proof_also_counts_as_presence() {
    // A app pode responder só com AUTH (telemóvel desbloqueado na mão): conta como presença.
    KSim s;
    s.ign = 1; s.moving = true; s.withPhone(60 * S, ProofKind::AUTH);
    TEST_ASSERT_TRUE(s.last.ownerPresent);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::IGNITION_WITHOUT_KEY));
    s.m.onProof(s.t, ProofKind::AUTH);
    s.step(21 * S);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::PHONE_LEFT_MOVING));
}

// ── Contexto assinado e relay ──
void test_K19_context_is_signed() {
    KeyVerifier v(DEV);
    PhoneKey p = phone(5, 40); v.setPhones(&p, 1);
    const Challenge c = issue(v, 0, 0x12);
    PhoneContext here; here.hasLocation = true; here.latE7 = 387223000; here.lonE7 = -91393000; here.accuracyM = 15;
    uint8_t t[TAG_LEN];
    computeProof(p.authSecret, ProofKind::AUTH, DEV, c, here, t);
    PhoneContext moved = here; moved.latE7 += 100000;                          // ~1,1 km: alguém mexeu na posição
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::BAD_TAG, (int)v.verify(10, 5, ProofKind::AUTH, moved, t));
    PhoneContext fast = here; fast.speedDms = 150;
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::BAD_TAG, (int)v.verify(10, 5, ProofKind::AUTH, fast, t));
    PhoneContext mv = here; mv.moving = true;
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::BAD_TAG, (int)v.verify(10, 5, ProofKind::AUTH, mv, t));
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::OK, (int)v.verify(10, 5, ProofKind::AUTH, here, t));
}

void test_K20_distance_helper() {
    // 0,001° de latitude ≈ 111 m; em Lisboa, 0,001° de longitude ≈ 87 m.
    const uint32_t dLat = distanceM(387223000, -91393000, 387233000, -91393000);
    TEST_ASSERT_TRUE(dLat >= 108 && dLat <= 114);
    const uint32_t dLon = distanceM(387223000, -91393000, 387223000, -91383000);
    TEST_ASSERT_TRUE(dLon >= 84 && dLon <= 90);
    TEST_ASSERT_EQUAL_UINT32(0, distanceM(387223000, -91393000, 387223000, -91393000));
}

static void carAt(KSim& s, int32_t lat, int32_t lon, float kmh) {
    s.car.hasFix = true; s.car.latE7 = lat; s.car.lonE7 = lon; s.car.accuracyM = 10; s.car.speedKmh = kmh;
}
static void phoneAt(KSim& s, int32_t lat, int32_t lon, bool moving, uint16_t dms) {
    s.ctx.hasLocation = true; s.ctx.latE7 = lat; s.ctx.lonE7 = lon; s.ctx.accuracyM = 20; s.ctx.moving = moving; s.ctx.speedDms = dms;
}

void test_K21_relay_by_distance() {
    // O dono está em casa a 3 km; o relay pela internet entrega as respostas desbloqueadas ao carro.
    KSim s;
    carAt(s, 387223000, -91393000, 0);
    phoneAt(s, 387493000, -91393000, false, 0);                                // ~3 km
    s.ign = 1;
    s.m.onProof(s.t, ProofKind::AUTH, s.ctx); s.step(5 * S);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::RELAY_SUSPECTED));                 // uma amostra não chega
    s.m.onProof(s.t, ProofKind::AUTH, s.ctx); s.step(5 * S);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::RELAY_SUSPECTED));
    TEST_ASSERT_FALSE(s.last.cycleAuthorized);
    s.withPhone(300 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::RELAY_SUSPECTED));
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::IGNITION_WITHOUT_KEY));             // não repete com outro alerta
    // Uma amostra longe e a seguinte perto (GPS do telemóvel a saltar dentro de casa): nada.
    KSim j;
    carAt(j, 387223000, -91393000, 0);
    j.ign = 1;
    for (int i = 0; i < 20; ++i) {
        phoneAt(j, (i % 2) ? 387493000 : 387223500, -91393000, false, 0);
        j.m.onProof(j.t, ProofKind::AUTH, j.ctx); j.step(5 * S);
    }
    TEST_ASSERT_EQUAL_INT(0, j.n(KeyEvent::RELAY_SUSPECTED));
}

void test_K22_relay_by_motion_mismatch() {
    // O carro anda a 50 km/h e o telemóvel diz estar parado (relay que segue o carro e manda posições sem fix).
    KSim s;
    s.ign = 1; s.moving = true;
    carAt(s, 387223000, -91393000, 50);
    s.ctx = PhoneContext(); s.ctx.moving = false; s.ctx.speedDms = 0;          // sem posição
    s.m.onProof(s.t, ProofKind::AUTH, s.ctx); s.step(5 * S);
    s.m.onProof(s.t, ProofKind::AUTH, s.ctx); s.step(5 * S);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::RELAY_SUSPECTED));
    s.m.onProof(s.t, ProofKind::AUTH, s.ctx); s.step(5 * S);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::RELAY_SUSPECTED));
}

void test_K23_no_relay_false_positives() {
    // Dono a conduzir: telemóvel no carro, a mexer-se com ele.
    KSim d;
    d.ign = 1; d.moving = true;
    carAt(d, 387223000, -91393000, 60);
    phoneAt(d, 387223300, -91393200, true, 165);
    d.withPhone(600 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(0, d.n(KeyEvent::RELAY_SUSPECTED));
    // Carro junto a casa (40 m), ainda parado: não se distingue e não alerta.
    KSim h;
    h.ign = 1; carAt(h, 387223000, -91393000, 0);
    phoneAt(h, 387226000, -91393000, false, 0);
    h.withPhone(120 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(0, h.n(KeyEvent::RELAY_SUSPECTED));
    // Precisões más somam-se à margem: ~450 m com precisões de 400 m e 10 m (limite 510 m) não é relay.
    KSim a;
    a.ign = 1; carAt(a, 387223000, -91393000, 0); a.car.accuracyM = 400;
    phoneAt(a, 387263500, -91393000, false, 0); a.ctx.accuracyM = 10;
    a.withPhone(60 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(0, a.n(KeyEvent::RELAY_SUSPECTED));
    // Mínimo de 300 m mesmo com boas precisões: ~200 m (limite pelas precisões seria 130 m) não é relay.
    KSim m;
    m.ign = 1; carAt(m, 387223000, -91393000, 0);
    phoneAt(m, 387241000, -91393000, false, 0);
    m.withPhone(60 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(0, m.n(KeyEvent::RELAY_SUSPECTED));
    // Telemóvel sem GPS próprio (velocidade 0) mas os sensores dizem que se mexe: não é relay.
    KSim q;
    q.ign = 1; q.moving = true; carAt(q, 387223000, -91393000, 50);
    q.ctx = PhoneContext(); q.ctx.moving = true; q.ctx.speedDms = 0;
    q.withPhone(120 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(0, q.n(KeyEvent::RELAY_SUSPECTED));
    // Trânsito lento (15 km/h) com o telemóvel parado no suporte: abaixo dos 20 km/h, nada.
    KSim t;
    t.ign = 1; t.moving = true; carAt(t, 387223000, -91393000, 15);
    t.ctx = PhoneContext();
    t.withPhone(120 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(0, t.n(KeyEvent::RELAY_SUSPECTED));
    // Com a ignição desligada não se avalia relay.
    KSim p;
    p.ign = 0; carAt(p, 387223000, -91393000, 0); phoneAt(p, 387493000, -91393000, false, 0);
    p.withPhone(120 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(0, p.n(KeyEvent::RELAY_SUSPECTED));
}

// ── Sem sensor de tensão ──
void test_K24_moving_without_key_when_ignition_unknown() {
    KSim s;
    s.ign = -1; s.moving = true;
    s.step(60 * S);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::MOVING_WITHOUT_KEY));
    s.step(1 * S);                                                              // aos 60 s
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::MOVING_WITHOUT_KEY));
    // Semáforo de 2 min e volta a andar: o mesmo episódio, não repete.
    s.moving = false; s.step(120 * S); s.moving = true; s.step(120 * S);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::MOVING_WITHOUT_KEY));
    // 5 min parado termina o episódio; a seguir, novo episódio volta a alertar.
    s.moving = false; s.step(301 * S); s.moving = true; s.step(61 * S);
    TEST_ASSERT_EQUAL_INT(2, s.n(KeyEvent::MOVING_WITHOUT_KEY));
    // Só GNSS (o acelerómetro não sente): 12 km/h também conta.
    KSim g; g.ign = -1; carAt(g, 387223000, -91393000, 12);
    g.step(61 * S);
    TEST_ASSERT_EQUAL_INT(1, g.n(KeyEvent::MOVING_WITHOUT_KEY));
    KSim w; w.ign = -1; carAt(w, 387223000, -91393000, 8);                     // 8 km/h (ruído do GNSS): nada
    w.step(120 * S);
    TEST_ASSERT_EQUAL_INT(0, w.n(KeyEvent::MOVING_WITHOUT_KEY));
}

void test_K25_moving_with_owner_key_when_ignition_unknown() {
    KSim s;
    s.ign = -1;
    s.m.onProof(s.t, ProofKind::AUTH); s.step(30 * S);                         // desbloqueou 30 s antes de arrancar
    s.moving = true; s.withPhone(300 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, s.n(KeyEvent::MOVING_WITHOUT_KEY));
    // A meio, o telemóvel desaparece com o carro a andar: PHONE_LEFT_MOVING.
    s.m.onProof(s.t, ProofKind::PRESENCE); s.step(21 * S);
    TEST_ASSERT_EQUAL_INT(1, s.n(KeyEvent::PHONE_LEFT_MOVING));
    // AUTH tardia (desbloqueou já a andar, 20 s depois) também autoriza.
    KSim l; l.ign = -1; l.moving = true;
    l.step(20 * S); l.m.onProof(l.t, ProofKind::AUTH); l.withPhone(120 * S, ProofKind::PRESENCE);
    TEST_ASSERT_EQUAL_INT(0, l.n(KeyEvent::MOVING_WITHOUT_KEY));
    // Relay também é avaliado sem ignição.
    KSim r; r.ign = -1; r.moving = true; carAt(r, 387223000, -91393000, 40);
    phoneAt(r, 387493000, -91393000, false, 0);
    r.withPhone(30 * S, ProofKind::AUTH);
    TEST_ASSERT_EQUAL_INT(1, r.n(KeyEvent::RELAY_SUSPECTED));
    TEST_ASSERT_EQUAL_INT(0, r.n(KeyEvent::MOVING_WITHOUT_KEY));
}

// ── Mensagens Bluetooth, lista do servidor e registo NVS ──
void test_K26_challenge_and_proof_wire_roundtrip() {
    Challenge c; c.counter = 0xA1B2C3D4; for (size_t i = 0; i < NONCE_LEN; ++i) c.nonce[i] = (uint8_t)(i * 7);
    uint8_t w[CHALLENGE_WIRE_LEN];
    encodeChallenge(c, w);
    TEST_ASSERT_EQUAL_UINT8(0xA1, w[0]); TEST_ASSERT_EQUAL_UINT8(0xD4, w[3]);
    TEST_ASSERT_EQUAL_MEMORY(c.nonce, w + 4, NONCE_LEN);
    ProofPacket p; p.phoneId = 3; p.kind = ProofKind::AUTH;
    p.ctx.hasLocation = true; p.ctx.moving = true; p.ctx.latE7 = -91393000; p.ctx.lonE7 = 387223000; p.ctx.accuracyM = 1234; p.ctx.speedDms = 4321;
    for (size_t i = 0; i < TAG_LEN; ++i) p.tag[i] = (uint8_t)(255 - i);
    uint8_t b[PROOF_WIRE_LEN];
    encodeProof(p, b);
    ProofPacket q;
    TEST_ASSERT_TRUE(decodeProof(b, sizeof(b), &q));
    TEST_ASSERT_EQUAL_UINT8(3, q.phoneId);
    TEST_ASSERT_EQUAL_INT((int)ProofKind::AUTH, (int)q.kind);
    TEST_ASSERT_TRUE(q.ctx.hasLocation); TEST_ASSERT_TRUE(q.ctx.moving);
    TEST_ASSERT_EQUAL_INT32(-91393000, q.ctx.latE7); TEST_ASSERT_EQUAL_INT32(387223000, q.ctx.lonE7);
    TEST_ASSERT_EQUAL_UINT16(1234, q.ctx.accuracyM); TEST_ASSERT_EQUAL_UINT16(4321, q.ctx.speedDms);
    TEST_ASSERT_EQUAL_MEMORY(p.tag, q.tag, TAG_LEN);
    // Inválidos: tamanho, tipo, flags reservadas.
    TEST_ASSERT_FALSE(decodeProof(b, sizeof(b) - 1, &q));
    TEST_ASSERT_FALSE(decodeProof(nullptr, sizeof(b), &q));
    uint8_t bad[PROOF_WIRE_LEN]; memcpy(bad, b, sizeof(b)); bad[1] = 'X';
    TEST_ASSERT_FALSE(decodeProof(bad, sizeof(bad), &q));
    memcpy(bad, b, sizeof(b)); bad[2] = 0x04;
    TEST_ASSERT_FALSE(decodeProof(bad, sizeof(bad), &q));
}

void test_K27_full_flow_over_the_wire() {
    // A "app" lê o desafio, assina com o contexto e escreve a prova; o dispositivo descodifica e verifica.
    uint8_t dev[DEVICE_ID_LEN];
    deviceIdFromSerial("SX-0001", dev);
    KeyVerifier v(dev);
    PhoneKey k = phone(4, 60); v.setPhones(&k, 1);
    uint8_t rnd[NONCE_LEN]; memset(rnd, 0x5A, sizeof(rnd));
    const Challenge c = v.issue(1000, rnd);
    uint8_t cw[CHALLENGE_WIRE_LEN]; encodeChallenge(c, cw);
    Challenge seen; seen.counter = ((uint32_t)cw[0] << 24) | ((uint32_t)cw[1] << 16) | ((uint32_t)cw[2] << 8) | cw[3];
    memcpy(seen.nonce, cw + 4, NONCE_LEN);
    ProofPacket p; p.phoneId = 4; p.kind = ProofKind::AUTH; p.ctx.hasLocation = true; p.ctx.latE7 = 411500000; p.ctx.lonE7 = -86100000; p.ctx.accuracyM = 12;
    computeProof(k.authSecret, ProofKind::AUTH, dev, seen, p.ctx, p.tag);
    uint8_t b[PROOF_WIRE_LEN]; encodeProof(p, b);
    ProofPacket q; TEST_ASSERT_TRUE(decodeProof(b, sizeof(b), &q));
    TEST_ASSERT_EQUAL_INT((int)VerifyResult::OK, (int)v.verify(1200, q.phoneId, q.kind, q.ctx, q.tag));
    // O mesmo pacote com outro número de série (outro dispositivo) não serve.
    uint8_t other[DEVICE_ID_LEN]; deviceIdFromSerial("SX-0002", other);
    TEST_ASSERT_FALSE(memcmp(dev, other, DEVICE_ID_LEN) == 0);
}

void test_K28_device_id_matches_server() {
    // Servidor: createHash("sha256").update("SXK-DEVICE:SX-0001").digest().subarray(0, 16).
    uint8_t d[DEVICE_ID_LEN]; deviceIdFromSerial("SX-0001", d);
    uint8_t full[32]; const char* m = "SXK-DEVICE:SX-0001"; sha256((const uint8_t*)m, strlen(m), full);
    TEST_ASSERT_EQUAL_MEMORY(full, d, DEVICE_ID_LEN);
}

void test_K29_base64_decode() {
    uint8_t o[64];
    TEST_ASSERT_EQUAL_INT(3, base64Decode("TWFu", o, sizeof(o))); TEST_ASSERT_EQUAL_MEMORY("Man", o, 3);
    TEST_ASSERT_EQUAL_INT(2, base64Decode("TWE=", o, sizeof(o))); TEST_ASSERT_EQUAL_MEMORY("Ma", o, 2);
    TEST_ASSERT_EQUAL_INT(1, base64Decode("TQ==", o, sizeof(o))); TEST_ASSERT_EQUAL_MEMORY("M", o, 1);
    TEST_ASSERT_EQUAL_INT(0, base64Decode("", o, sizeof(o)));
    TEST_ASSERT_EQUAL_INT(-1, base64Decode("TWF", o, sizeof(o)));            // tamanho
    TEST_ASSERT_EQUAL_INT(-1, base64Decode("TW=u", o, sizeof(o)));           // "=" no meio
    TEST_ASSERT_EQUAL_INT(-1, base64Decode("T===", o, sizeof(o)));           // 3 "="
    TEST_ASSERT_EQUAL_INT(-1, base64Decode("TWE*", o, sizeof(o)));           // carácter inválido
    TEST_ASSERT_EQUAL_INT(-1, base64Decode("TWFuTWFu", o, 5));               // não cabe
    TEST_ASSERT_EQUAL_INT(-1, base64Decode(nullptr, o, sizeof(o)));
    // 32 bytes (os segredos): 0x00..0x1F.
    TEST_ASSERT_EQUAL_INT(32, base64Decode("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=", o, 32));
    for (int i = 0; i < 32; ++i) TEST_ASSERT_EQUAL_UINT8(i, o[i]);
}

void test_K30_parse_phone_keys_from_server() {
    static const char S1[] = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    static const char S2[] = "//////////////////////////////////////////8=";
    char json[512];
    snprintf(json, sizeof(json), "{\"mode\":\"PROTECTED\",\"version\":3,\"phoneKeys\":[{\"index\":1,\"presenceSecret\":\"%s\",\"authSecret\":\"%s\"},{\"index\":7,\"presenceSecret\":\"%s\",\"authSecret\":\"%s\"}]}", S1, S2, S2, S1);
    PhoneKey out[MAX_PHONES]; uint8_t n = 99; bool present = false;
    TEST_ASSERT_TRUE(parsePhoneKeys(json, strlen(json), out, MAX_PHONES, &n, &present));
    TEST_ASSERT_TRUE(present);
    TEST_ASSERT_EQUAL_UINT8(2, n);
    TEST_ASSERT_EQUAL_UINT8(1, out[0].id); TEST_ASSERT_EQUAL_UINT8(7, out[1].id);
    TEST_ASSERT_EQUAL_UINT8(0x1F, out[0].presenceSecret[31]); TEST_ASSERT_EQUAL_UINT8(0xFF, out[0].authSecret[0]);
    // Campo ausente: mantém a lista (present=false). Lista vazia: revoga tudo (present=true, 0).
    TEST_ASSERT_TRUE(parsePhoneKeys("{\"mode\":\"PROTECTED\"}", 20, out, MAX_PHONES, &n, &present));
    TEST_ASSERT_FALSE(present);
    TEST_ASSERT_TRUE(parsePhoneKeys("{\"phoneKeys\":[]}", 16, out, MAX_PHONES, &n, &present));
    TEST_ASSERT_TRUE(present); TEST_ASSERT_EQUAL_UINT8(0, n);
    // Inválidos: nada muda.
    const char* bad[] = {
        "{\"phoneKeys\":{}}",
        "{\"phoneKeys\":[{\"index\":0,\"presenceSecret\":\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\",\"authSecret\":\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\"}]}",
        "{\"phoneKeys\":[{\"index\":2,\"presenceSecret\":\"TWFu\",\"authSecret\":\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\"}]}",
        "{\"phoneKeys\":[{\"index\":2,\"presenceSecret\":\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\"}]}",
        "{\"phoneKeys\":[{\"index\":\"2\",\"presenceSecret\":\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\",\"authSecret\":\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\"}]}",
        "não é json",
    };
    for (const char* b : bad) {
        PhoneKey keep[MAX_PHONES]; keep[0].id = 42; uint8_t kn = 1; bool kp = true;
        TEST_ASSERT_FALSE(parsePhoneKeys(b, strlen(b), keep, MAX_PHONES, &kn, &kp));
        TEST_ASSERT_EQUAL_UINT8(42, keep[0].id);
    }
    // Índice repetido e mais do que o máximo.
    snprintf(json, sizeof(json), "{\"phoneKeys\":[{\"index\":1,\"presenceSecret\":\"%s\",\"authSecret\":\"%s\"},{\"index\":1,\"presenceSecret\":\"%s\",\"authSecret\":\"%s\"}]}", S1, S1, S1, S1);
    TEST_ASSERT_FALSE(parsePhoneKeys(json, strlen(json), out, MAX_PHONES, &n, &present));
    TEST_ASSERT_FALSE(parsePhoneKeys("{\"phoneKeys\":[{},{},{},{},{}]}", 31, out, MAX_PHONES, &n, &present));
}

void test_K31_nvs_record_and_alert_policy() {
    PhoneKey ks[2] = {phone(2, 11), phone(9, 22)};
    PhoneKeysRecord r = toRecord(ks, 2);
    PhoneKey out[MAX_PHONES]; uint8_t n = 0;
    TEST_ASSERT_TRUE(fromRecord(r, out, &n));
    TEST_ASSERT_EQUAL_UINT8(2, n);
    TEST_ASSERT_EQUAL_UINT8(9, out[1].id);
    TEST_ASSERT_EQUAL_MEMORY(ks[1].authSecret, out[1].authSecret, SECRET_LEN);
    PhoneKeysRecord bad = r; bad.keys[0].authSecret[5] ^= 1;               // um bit trocado na flash
    TEST_ASSERT_FALSE(fromRecord(bad, out, &n));
    bad = r; bad.magic = 0;
    TEST_ASSERT_FALSE(fromRecord(bad, out, &n));
    bad = r; bad.count = MAX_PHONES + 1;
    TEST_ASSERT_FALSE(fromRecord(bad, out, &n));
    // Alertas por modo: Protegido (ignição e movimento) / Oficina (nada) / Ausência longa e roubo (tudo).
    TEST_ASSERT_TRUE(keyEventAlert(KeyEvent::IGNITION_WITHOUT_KEY, true, true));
    TEST_ASSERT_FALSE(keyEventAlert(KeyEvent::IGNITION_WITHOUT_KEY, false, false));
    TEST_ASSERT_FALSE(keyEventAlert(KeyEvent::IGNITION_WITHOUT_KEY, false, true));
    TEST_ASSERT_TRUE(keyEventAlert(KeyEvent::RELAY_SUSPECTED, false, true));
    TEST_ASSERT_TRUE(keyEventAlert(KeyEvent::PHONE_LEFT_MOVING, true, false));
    TEST_ASSERT_TRUE(keyEventAlert(KeyEvent::MOVING_WITHOUT_KEY, true, false));
    TEST_ASSERT_FALSE(keyEventAlert(KeyEvent::MOVING_WITHOUT_KEY, false, false));
    TEST_ASSERT_TRUE(keyEventAlert(KeyEvent::PHONE_FORGOTTEN, false, true));
    TEST_ASSERT_FALSE(keyEventAlert(KeyEvent::PHONE_FORGOTTEN, true, false));
    TEST_ASSERT_FALSE(keyEventAlert(KeyEvent::NONE, true, true));
}

// Casos-limite encontrados pelos testes de mutação (W3, W12, P2, P5, P6, N1, N3, N4).
void test_K32_wire_edge_cases() {
    static const char S1[] = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    // Prova com um byte a mais também é recusada.
    uint8_t big[PROOF_WIRE_LEN + 1] = {0}; big[1] = 'P';
    ProofPacket q;
    TEST_ASSERT_TRUE(decodeProof(big, PROOF_WIRE_LEN, &q));
    TEST_ASSERT_FALSE(decodeProof(big, PROOF_WIRE_LEN + 1, &q));
    // "=" só no último grupo.
    uint8_t o[16];
    TEST_ASSERT_EQUAL_INT(-1, base64Decode("TQ==TWFu", o, sizeof(o)));
    TEST_ASSERT_EQUAL_INT(-1, base64Decode("TWE=TWFu", o, sizeof(o)));
    // Mais telemóveis do que o espaço pedido (cap), mesmo todos válidos.
    char json[640];
    snprintf(json, sizeof(json), "{\"phoneKeys\":[{\"index\":1,\"presenceSecret\":\"%s\",\"authSecret\":\"%s\"},{\"index\":2,\"presenceSecret\":\"%s\",\"authSecret\":\"%s\"}]}", S1, S1, S1, S1);
    PhoneKey out[MAX_PHONES]; uint8_t n = 0; bool present = false;
    TEST_ASSERT_FALSE(parsePhoneKeys(json, strlen(json), out, 1, &n, &present));
    TEST_ASSERT_TRUE(parsePhoneKeys(json, strlen(json), out, 2, &n, &present));
    TEST_ASSERT_EQUAL_UINT8(2, n);
    // Segredo de autorização curto; e lista com o primeiro válido e o segundo inválido: nada é escrito.
    snprintf(json, sizeof(json), "{\"phoneKeys\":[{\"index\":3,\"presenceSecret\":\"%s\",\"authSecret\":\"TWFu\"}]}", S1);
    PhoneKey keep[MAX_PHONES]; keep[0].id = 42; keep[0].authSecret[0] = 0x77;
    TEST_ASSERT_FALSE(parsePhoneKeys(json, strlen(json), keep, MAX_PHONES, &n, &present));
    TEST_ASSERT_EQUAL_UINT8(42, keep[0].id);
    snprintf(json, sizeof(json), "{\"phoneKeys\":[{\"index\":5,\"presenceSecret\":\"%s\",\"authSecret\":\"%s\"},{\"index\":0,\"presenceSecret\":\"%s\",\"authSecret\":\"%s\"}]}", S1, S1, S1, S1);
    TEST_ASSERT_FALSE(parsePhoneKeys(json, strlen(json), keep, MAX_PHONES, &n, &present));
    TEST_ASSERT_EQUAL_UINT8(42, keep[0].id);
    TEST_ASSERT_EQUAL_UINT8(0x77, keep[0].authSecret[0]);
    // Registo NVS: verificação com os 8 bytes, "magic" verificado mesmo com a verificação certa, e
    // toRecord nunca guarda mais do que MAX_PHONES.
    PhoneKey ks[MAX_PHONES + 1];
    for (uint8_t i = 0; i <= MAX_PHONES; ++i) ks[i] = phone((uint8_t)(i + 1), (uint8_t)(10 * i));
    PhoneKeysRecord r = toRecord(ks, MAX_PHONES + 1);
    TEST_ASSERT_EQUAL_UINT8(MAX_PHONES, r.count);
    TEST_ASSERT_TRUE(fromRecord(r, out, &n));
    TEST_ASSERT_EQUAL_UINT8(MAX_PHONES, n);
    PhoneKeysRecord bad = r; bad.check[7] ^= 1;
    TEST_ASSERT_FALSE(fromRecord(bad, out, &n));
    bad = r; bad.magic = 0x6C;
    uint8_t d[SHA256_LEN];
    sha256((const uint8_t*)&bad, offsetof(PhoneKeysRecord, check), d);
    memcpy(bad.check, d, 8);                                     // lixo com a verificação recalculada
    TEST_ASSERT_FALSE(fromRecord(bad, out, &n));
}

void run_phonekey_tests() {
    RUN_TEST(test_K01_sha256_nist_vectors);
    RUN_TEST(test_K02_hmac_rfc4231_vectors);
    RUN_TEST(test_K03_constant_time_compare);
    RUN_TEST(test_K04_valid_proofs_accepted_once);
    RUN_TEST(test_K05_wrong_key_kind_device_or_challenge_rejected);
    RUN_TEST(test_K06_expiry_no_challenge_and_revocation);
    RUN_TEST(test_K07_proof_message_layout);
    RUN_TEST(test_K08_owner_unlocks_before_or_after_ignition);
    RUN_TEST(test_K09_ignition_without_key_alerts_once_after_grace);
    RUN_TEST(test_K10_locked_owner_phone_present_still_alerts);
    RUN_TEST(test_K11_old_auth_does_not_count);
    RUN_TEST(test_K12_forgotten_phone);
    RUN_TEST(test_K13_restart_without_leaving_is_fine);
    RUN_TEST(test_K14_phone_leaves_moving_car);
    RUN_TEST(test_K15_no_phones_or_unknown_ignition_means_no_rules);
    RUN_TEST(test_K16_millis_wraparound);
    RUN_TEST(test_K17_names);
    RUN_TEST(test_K18_auth_proof_also_counts_as_presence);
    RUN_TEST(test_K19_context_is_signed);
    RUN_TEST(test_K20_distance_helper);
    RUN_TEST(test_K21_relay_by_distance);
    RUN_TEST(test_K22_relay_by_motion_mismatch);
    RUN_TEST(test_K23_no_relay_false_positives);
    RUN_TEST(test_K24_moving_without_key_when_ignition_unknown);
    RUN_TEST(test_K25_moving_with_owner_key_when_ignition_unknown);
    RUN_TEST(test_K26_challenge_and_proof_wire_roundtrip);
    RUN_TEST(test_K27_full_flow_over_the_wire);
    RUN_TEST(test_K28_device_id_matches_server);
    RUN_TEST(test_K29_base64_decode);
    RUN_TEST(test_K30_parse_phone_keys_from_server);
    RUN_TEST(test_K31_nvs_record_and_alert_policy);
    RUN_TEST(test_K32_wire_edge_cases);
}

#endif
