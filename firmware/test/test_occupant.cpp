// SentriX — testes nativos de "Ninguém fica para trás" (lib/sxsense/sxs_occupant). Executados a partir do main()
// de test_blackbox.cpp.

#ifdef NATIVE_TEST

#include <unity.h>
#include <sxs_occupant.h>

using namespace sxs;

static const uint32_t S = 1000, MIN = 60000;

// Carro desligado aos 0 s; o dono leva o telemóvel (fora de alcance desde os 5 s); alguém fica lá dentro.
static OccupantInputs at(uint32_t t, int phoneNear = 0, bool presence = true) {
    OccupantInputs in;
    in.nowMs = t; in.enabled = true; in.ignition = 0; in.phoneNear = phoneNear;
    in.radarOk = true; in.presence = presence; in.tempValid = true; in.tempC = 26.0f;
    return in;
}

// Corre de segundo a segundo de from até to (inclusive) e devolve a primeira ação que não seja NONE.
static OccupantOutput runUntil(OccupantMonitor& m, uint32_t from, uint32_t to, OccupantInputs (*mk)(uint32_t), uint32_t* when = nullptr) {
    OccupantOutput last;
    for (uint32_t t = from; t <= to; t += S) {
        last = m.update(mk(t));
        if (last.action != OccupantAction::NONE) { if (when) *when = t; return last; }
    }
    if (when) *when = 0;
    return last;
}

static OccupantInputs leftChild(uint32_t t) { return at(t, t < 5 * S ? 1 : 0); }

void test_OC01_detects_after_owner_walks_away() {
    OccupantMonitor m;
    uint32_t when = 0;
    const OccupantOutput o = runUntil(m, 0, 2 * MIN, leftChild, &when);
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::LEFT_BEHIND, (int)o.action);
    TEST_ASSERT_EQUAL_INT((int)OccupantTrigger::PHONE_AWAY, (int)o.trigger);
    TEST_ASSERT_EQUAL_UINT32(30 * S, when);                     // ignição desligada há 30 s (telemóvel fora há 25 s)
    TEST_ASSERT_TRUE(o.stayAwake);
    TEST_ASSERT_TRUE(o.tempValid);
    TEST_ASSERT_TRUE(m.active());
}

static OccupantInputs ownerStays(uint32_t t) { return at(t, 1); }
static OccupantInputs nobody(uint32_t t) { return at(t, 0, false); }

void test_OC02_no_alert_while_owner_near_or_car_empty() {
    OccupantMonitor a;
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::NONE, (int)runUntil(a, 0, 10 * MIN, ownerStays).action);
    OccupantMonitor b;
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::NONE, (int)runUntil(b, 0, 10 * MIN, nobody).action);
    TEST_ASSERT_FALSE(b.update(nobody(10 * MIN + S)).stayAwake);
}

static OccupantInputs briefPresence(uint32_t t) { return at(t, 0, t >= 40 * S && t < 50 * S); }   // 10 s só

void test_OC03_short_presence_is_not_enough_but_small_gaps_are_tolerated() {
    OccupantMonitor a;
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::NONE, (int)runUntil(a, 0, 5 * MIN, briefPresence).action);
    // Quem dorme: o radar perde-o 3 s em cada 8 — continua a contar como presença contínua.
    OccupantMonitor b;
    uint32_t when = 0;
    OccupantOutput o;
    for (uint32_t t = 0; t <= 2 * MIN && o.action == OccupantAction::NONE; t += S) {
        o = b.update(at(t, 0, (t / S) % 8 >= 3));
        when = t;
    }
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::LEFT_BEHIND, (int)o.action);
    TEST_ASSERT_TRUE(when <= 35 * S);
}

static OccupantInputs noKey(uint32_t t) { return at(t, -1); }

void test_OC04_without_phone_key_waits_three_minutes_parked() {
    OccupantMonitor m;
    uint32_t when = 0;
    const OccupantOutput o = runUntil(m, 0, 10 * MIN, noKey, &when);
    TEST_ASSERT_EQUAL_INT((int)OccupantTrigger::PARKED_TIMEOUT, (int)o.trigger);
    TEST_ASSERT_EQUAL_UINT32(3 * MIN, when);
}

void test_OC05_repeats_every_minute_and_sooner_when_hotter() {
    OccupantMonitor m;
    uint32_t t0 = 0;
    runUntil(m, 0, 2 * MIN, leftChild, &t0);
    OccupantInputs in = at(t0 + 30 * S); in.tempC = 27.0f;
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::NONE, (int)m.update(in).action);       // +1 °C: espera
    in = at(t0 + 40 * S); in.tempC = 28.1f;
    OccupantOutput o = m.update(in);
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::REPEAT, (int)o.action);                 // +2,1 °C: logo
    in = at(t0 + 41 * S); in.tempC = 28.2f;
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::NONE, (int)m.update(in).action);
    in = at(t0 + 100 * S); in.tempC = 28.2f;
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::REPEAT, (int)m.update(in).action);      // 60 s depois da última
}

void test_OC06_owner_returns_clears() {
    OccupantMonitor m;
    uint32_t t0 = 0;
    runUntil(m, 0, 2 * MIN, leftChild, &t0);
    OccupantOutput o = m.update(at(t0 + 70 * S, 1));
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::CLEARED, (int)o.action);
    TEST_ASSERT_EQUAL_INT((int)OccupantClear::OWNER_RETURNED, (int)o.clear);
    TEST_ASSERT_FALSE(m.active());
    // Ignição ligada também é o dono de volta.
    OccupantMonitor n;
    runUntil(n, 0, 2 * MIN, leftChild, &t0);
    OccupantInputs in = at(t0 + 5 * S); in.ignition = 1;
    TEST_ASSERT_EQUAL_INT((int)OccupantClear::OWNER_RETURNED, (int)n.update(in).clear);
}

void test_OC07_no_presence_for_a_minute_clears_but_silent_radar_does_not() {
    OccupantMonitor m;
    uint32_t t0 = 0;
    runUntil(m, 0, 2 * MIN, leftChild, &t0);
    // Radar calado 5 min: o episódio continua (e continua a repetir).
    bool repeated = false;
    for (uint32_t t = t0 + S; t <= t0 + 5 * MIN; t += S) {
        OccupantInputs in = at(t); in.radarOk = false; in.presence = false;
        const OccupantOutput o = m.update(in);
        TEST_ASSERT_TRUE(o.action != OccupantAction::CLEARED);
        repeated = repeated || o.action == OccupantAction::REPEAT;
    }
    TEST_ASSERT_TRUE(repeated);
    TEST_ASSERT_TRUE(m.active());
    // O radar volta e não sente ninguém: termina só ao fim de 60 s.
    const uint32_t back = t0 + 5 * MIN + S;
    TEST_ASSERT_TRUE(m.update(at(back + 30 * S, 0, false)).action != OccupantAction::CLEARED);
    const OccupantOutput o = m.update(at(back + 61 * S, 0, false));
    TEST_ASSERT_EQUAL_INT((int)OccupantAction::CLEARED, (int)o.action);
    TEST_ASSERT_EQUAL_INT((int)OccupantClear::NO_PRESENCE, (int)o.clear);
}

void test_OC08_disabled_never_alerts_and_disabling_clears() {
    OccupantMonitor m;
    for (uint32_t t = 0; t <= 5 * MIN; t += S) {
        OccupantInputs in = leftChild(t); in.enabled = false;
        TEST_ASSERT_EQUAL_INT((int)OccupantAction::NONE, (int)m.update(in).action);
    }
    OccupantMonitor n;
    uint32_t t0 = 0;
    runUntil(n, 0, 2 * MIN, leftChild, &t0);
    OccupantInputs in = at(t0 + S); in.enabled = false;
    TEST_ASSERT_EQUAL_INT((int)OccupantClear::DISABLED, (int)n.update(in).clear);
}

void test_OC09_ignition_on_blocks_detection_and_restarts_the_wait() {
    OccupantMonitor m;
    for (uint32_t t = 0; t <= 5 * MIN; t += S) {
        OccupantInputs in = at(t); in.ignition = 1;                 // a conduzir com passageiros
        TEST_ASSERT_EQUAL_INT((int)OccupantAction::NONE, (int)m.update(in).action);
    }
    uint32_t when = 0;
    runUntil(m, 5 * MIN + S, 10 * MIN, leftChild, &when);
    TEST_ASSERT_EQUAL_UINT32(5 * MIN + S + 30 * S, when);            // 30 s depois de desligar, não antes
}

// ── Tramas do radar ──
static void feedAll(Ld2410Parser& p, const uint8_t* b, size_t n, RadarReport& r, int& frames) {
    for (size_t i = 0; i < n; ++i) if (p.feed(b[i], r)) ++frames;
}

void test_OC10_ld2410_frames() {
    // Parado a 1,2 m (energia 55), ninguém a mexer-se; distância de deteção 1,25 m.
    const uint8_t still[] = {0xF4,0xF3,0xF2,0xF1, 0x0D,0x00, 0x02,0xAA, 0x02, 0x00,0x00, 0x00, 0x78,0x00, 55, 0x7D,0x00, 0x55,0x00, 0xF8,0xF7,0xF6,0xF5};
    Ld2410Parser p;
    RadarReport r;
    int frames = 0;
    const uint8_t noise[] = {0x00, 0xF4, 0x12, 0xF4, 0xF3, 0x99};      // lixo e cabeçalhos falsos antes
    feedAll(p, noise, sizeof(noise), r, frames);
    feedAll(p, still, sizeof(still), r, frames);
    TEST_ASSERT_EQUAL_INT(1, frames);
    TEST_ASSERT_TRUE(r.presence());
    TEST_ASSERT_EQUAL_UINT8(2, r.state);
    TEST_ASSERT_EQUAL_UINT16(120, r.stillCm);
    TEST_ASSERT_EQUAL_UINT8(55, r.stillEnergy);
    TEST_ASSERT_EQUAL_UINT16(125, r.detectCm);
    // Cauda errada: rejeitada e contada; a seguinte é aceite.
    uint8_t broken[sizeof(still)];
    for (size_t i = 0; i < sizeof(still); ++i) broken[i] = still[i];
    broken[sizeof(still) - 1] = 0x00;
    feedAll(p, broken, sizeof(broken), r, frames);
    TEST_ASSERT_EQUAL_INT(1, frames);
    TEST_ASSERT_EQUAL_UINT32(1, p.badFrames());
    uint8_t empty[sizeof(still)];
    for (size_t i = 0; i < sizeof(still); ++i) empty[i] = still[i];
    empty[8] = 0x00;                                                   // estado 0: ninguém
    feedAll(p, empty, sizeof(empty), r, frames);
    TEST_ASSERT_EQUAL_INT(2, frames);
    TEST_ASSERT_FALSE(r.presence());
    // Comprimento absurdo: rejeitado sem ler para fora do buffer.
    const uint8_t huge[] = {0xF4,0xF3,0xF2,0xF1, 0xFF,0x7F, 0x02,0xAA};
    feedAll(p, huge, sizeof(huge), r, frames);
    TEST_ASSERT_EQUAL_UINT32(2, p.badFrames());
    feedAll(p, still, sizeof(still), r, frames);
    TEST_ASSERT_EQUAL_INT(3, frames);
}

void run_occupant_tests() {
    RUN_TEST(test_OC01_detects_after_owner_walks_away);
    RUN_TEST(test_OC02_no_alert_while_owner_near_or_car_empty);
    RUN_TEST(test_OC03_short_presence_is_not_enough_but_small_gaps_are_tolerated);
    RUN_TEST(test_OC04_without_phone_key_waits_three_minutes_parked);
    RUN_TEST(test_OC05_repeats_every_minute_and_sooner_when_hotter);
    RUN_TEST(test_OC06_owner_returns_clears);
    RUN_TEST(test_OC07_no_presence_for_a_minute_clears_but_silent_radar_does_not);
    RUN_TEST(test_OC08_disabled_never_alerts_and_disabling_clears);
    RUN_TEST(test_OC09_ignition_on_blocks_detection_and_restarts_the_wait);
    RUN_TEST(test_OC10_ld2410_frames);
}

#endif
