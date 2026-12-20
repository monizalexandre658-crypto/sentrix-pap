// SentriX — testes nativos do acelerómetro e do interruptor da caixa (lib/sxsense/sxs_motion). Executados a
// partir do main() de test_blackbox.cpp. Amostras a 25 Hz (40 ms), gravidade no eixo z (carro direito).

#ifdef NATIVE_TEST

#include <unity.h>
#include <math.h>
#include <sxs_motion.h>

using namespace sxs;

static const uint32_t DT = 40;
static const uint32_t SEC = 1000;

struct MSim {
    MotionMonitor m;
    uint32_t t = 0;
    int ign = 0;
    float tiltDeg = 0;          // inclinação atual (rotação em torno do eixo x)
    int counts[5] = {0, 0, 0, 0, 0};
    bool sawDriving = false;
    explicit MSim(uint32_t start = 0) : t(start) {}
    Accel vec(float extraZ = 0) const {
        const float r = tiltDeg / 57.2957795f;
        Accel a; a.x = 0; a.y = (int16_t)lroundf(1000.0f * sinf(r)); a.z = (int16_t)lroundf(1000.0f * cosf(r) + extraZ);
        return a;
    }
    void feed(const Accel& a) {
        const MotionOutput o = m.update(t, a, ign);
        if (o.event != MotionKind::NONE) counts[(int)o.event]++;
        if (o.driving) sawDriving = true;
        t += DT;
    }
    // Quieto, com ruído pequeno e determinístico (±4 mg).
    void still(uint32_t ms) { for (uint32_t e = 0; e < ms; e += DT) feed(vec((float)((int)((t / DT) % 9) - 4))); }
    // Vibração senoidal de amplitude amp (mg) a 5 Hz no eixo z.
    void vibrate(uint32_t ms, float amp) {
        for (uint32_t e = 0; e < ms; e += DT) feed(vec(amp * sinf(2.0f * 3.14159265f * 5.0f * (float)t / 1000.0f)));
    }
    int n(MotionKind k) const { return counts[(int)k]; }
    int total() const { return counts[1] + counts[2] + counts[3] + counts[4]; }
};

void test_A01_parked_still_no_events_and_reference_taken() {
    MSim s;
    s.still(20 * SEC);
    TEST_ASSERT_FALSE(s.m.hasReference());
    s.still(15 * SEC);
    TEST_ASSERT_TRUE(s.m.hasReference());
    s.still(3600 * SEC);
    TEST_ASSERT_EQUAL_INT(0, s.total());
}

void test_A02_impact_with_cooldown() {
    MSim s;
    s.still(40 * SEC);
    Accel hit = s.vec(900); s.feed(hit);                      // 1,9 g
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::IMPACT));
    s.still(30 * SEC);
    s.feed(hit);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::IMPACT));         // espera de 2 min
    s.still(100 * SEC);
    s.feed(hit);
    TEST_ASSERT_EQUAL_INT(2, s.n(MotionKind::IMPACT));
    Accel soft = s.vec(500); s.still(130 * SEC); s.feed(soft);  // 0,5 g: abaixo do limiar
    TEST_ASSERT_EQUAL_INT(2, s.n(MotionKind::IMPACT));
}

void test_A03_impact_ignored_while_driving() {
    MSim s;
    s.ign = 1;
    s.still(40 * SEC);
    s.feed(s.vec(900));
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::IMPACT));
}

void test_A04_jack_lifting_gives_tilt_once() {
    MSim s;
    s.still(40 * SEC);
    for (int i = 0; i <= 20; ++i) { s.tiltDeg = 0.3f * i; s.vibrate(1 * SEC, 60); }   // a dar ao macaco até 6°
    s.still(10 * SEC);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::TILT));
    s.still(60 * SEC);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::TILT));
}

void test_A05_small_tilt_is_ignored() {
    MSim s;
    s.still(40 * SEC);
    s.tiltDeg = 2.0f;                                           // alguém sentado, carga na mala
    s.still(60 * SEC);
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::TILT));
}

void test_A06_pushing_without_tilt_gives_motion() {
    MSim s;
    s.still(40 * SEC);
    s.vibrate(15 * SEC, 100);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::MOTION));
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::TOW));
}

void test_A07_tilted_then_moving_is_tow() {
    MSim s;
    s.still(40 * SEC);
    s.tiltDeg = 8.0f;
    s.still(7 * SEC);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::TILT));
    s.vibrate(15 * SEC, 100);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::TOW));
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::MOTION));
}

void test_A08_driving_is_not_an_event() {
    MSim s;
    s.still(40 * SEC);
    s.ign = 1;
    s.vibrate(120 * SEC, 120);
    TEST_ASSERT_EQUAL_INT(0, s.total());
    TEST_ASSERT_TRUE(s.sawDriving);
}

void test_A09_short_bump_and_light_vibration_are_ignored() {
    MSim s;
    s.still(40 * SEC);
    s.vibrate(2 * SEC, 100);                                    // 2 s: alguém encostou-se
    s.still(20 * SEC);
    s.vibrate(60 * SEC, 30);                                    // camião a passar / vento (σ ≈ 21 mg)
    s.still(10 * SEC);
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::MOTION));
}

void test_A10_slow_settling_follows_reference() {
    MSim s;
    s.still(40 * SEC);
    for (int i = 0; i < 60; ++i) { s.tiltDeg += 0.1f; s.still(30 * SEC); }   // 6° em 30 min (pneu a esvaziar)
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::TILT));
}

void test_A11_last_activity_and_reset_reference() {
    MSim s;
    s.still(40 * SEC);
    TEST_ASSERT_EQUAL_UINT32(0, s.m.lastActivityMs());
    s.vibrate(3 * SEC, 100);
    const uint32_t act = s.m.lastActivityMs();
    TEST_ASSERT_TRUE(act > 40 * SEC && act <= s.t);
    s.m.resetReference();
    TEST_ASSERT_FALSE(s.m.hasReference());
    s.still(35 * SEC);
    TEST_ASSERT_TRUE(s.m.hasReference());
}

void test_A12_tamper_switch() {
    TamperMonitor t;
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::NONE, (int)t.update(0, false));         // fechada ao arrancar
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::NONE, (int)t.update(100, true));        // ressalto de 100 ms
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::NONE, (int)t.update(200, false));
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::NONE, (int)t.update(1000, true));
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::NONE, (int)t.update(1199, true));
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::OPENED, (int)t.update(1200, true));
    TEST_ASSERT_TRUE(t.open());
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::NONE, (int)t.update(5000, true));
    t.update(6000, false);
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::CLOSED, (int)t.update(6200, false));
    TamperMonitor boot;
    TEST_ASSERT_EQUAL_INT((int)TamperEvent::OPENED, (int)boot.update(0, true));     // aberta enquanto dormia
}

void test_A15_brief_tilt_is_ignored() {
    MSim s;
    s.still(40 * SEC);
    s.tiltDeg = 6.0f;                                           // alguém a entrar / encostar-se: 3 s
    s.still(3 * SEC);
    s.tiltDeg = 0.0f;
    s.still(30 * SEC);
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::TILT));
}

void test_A13_millis_wraparound() {
    MSim s(0xFFFFFFFFUL - 20000UL);
    s.still(40 * SEC);                                          // dá a volta aqui
    TEST_ASSERT_TRUE(s.m.hasReference());
    s.vibrate(15 * SEC, 100);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::MOTION));
}

void test_A14_kind_names() {
    TEST_ASSERT_EQUAL_STRING("IMPACT", motionKindStr(MotionKind::IMPACT));
    TEST_ASSERT_EQUAL_STRING("TILT", motionKindStr(MotionKind::TILT));
    TEST_ASSERT_EQUAL_STRING("MOTION", motionKindStr(MotionKind::MOTION));
    TEST_ASSERT_EQUAL_STRING("TOW", motionKindStr(MotionKind::TOW));
    TEST_ASSERT_EQUAL_STRING("NONE", motionKindStr(MotionKind::NONE));
}

// A referência renovava-se a cada 30 s quieto: uma inclinação a meio do ciclo podia ser "decorada" antes do aviso.
void test_A16_quiet_tilt_is_reported_at_any_moment() {
    for (uint32_t off = 0; off < 60; ++off) {
        MSim s;
        s.still(120 * SEC + off * 500);
        s.tiltDeg = 11.0f;
        s.still(600 * SEC);
        TEST_ASSERT_EQUAL_INT_MESSAGE(1, s.n(MotionKind::TILT), "inclinacao subita");
    }
}

void test_A17_slow_quiet_lift_is_reported() {
    const int secs[] = {10, 30, 60, 90, 180};
    for (int d : secs) {
        MSim s;
        s.still(130 * SEC);
        for (int i = 1; i <= d; ++i) { s.tiltDeg = 11.0f * (float)i / (float)d; s.still(1 * SEC); }
        s.still(300 * SEC);
        TEST_ASSERT_TRUE_MESSAGE(s.n(MotionKind::TILT) >= 1, "subida lenta");
    }
}

void test_A18_second_tilt_waits_for_cooldown() {
    MSim s;
    s.still(40 * SEC);
    s.tiltDeg = 8.0f; s.still(15 * SEC);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::TILT));
    s.tiltDeg = 0.0f; s.still(10 * SEC);
    s.tiltDeg = 8.0f; s.still(60 * SEC);
    TEST_ASSERT_EQUAL_INT(1, s.n(MotionKind::TILT));            // ainda dentro dos 2 min
    s.still(120 * SEC);
    TEST_ASSERT_EQUAL_INT(2, s.n(MotionKind::TILT));            // não se perde
    s.still(3600 * SEC);
    TEST_ASSERT_EQUAL_INT(2, s.n(MotionKind::TILT));            // nem se repete
}

void test_A19_parking_on_a_slope_is_not_a_tilt() {
    MSim s;
    s.still(40 * SEC);
    s.ign = 1;
    s.vibrate(60 * SEC, 120);
    s.tiltDeg = 8.0f; s.still(20 * SEC);                        // parou numa rampa, ainda ligado
    s.ign = 0; s.m.resetReference();                            // como faz o sense_service
    s.still(120 * SEC);
    TEST_ASSERT_TRUE(s.m.hasReference());
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::TILT));
    TEST_ASSERT_EQUAL_INT(0, s.n(MotionKind::TOW));
}

void run_motion_tests() {
    RUN_TEST(test_A01_parked_still_no_events_and_reference_taken);
    RUN_TEST(test_A02_impact_with_cooldown);
    RUN_TEST(test_A03_impact_ignored_while_driving);
    RUN_TEST(test_A04_jack_lifting_gives_tilt_once);
    RUN_TEST(test_A05_small_tilt_is_ignored);
    RUN_TEST(test_A06_pushing_without_tilt_gives_motion);
    RUN_TEST(test_A07_tilted_then_moving_is_tow);
    RUN_TEST(test_A08_driving_is_not_an_event);
    RUN_TEST(test_A09_short_bump_and_light_vibration_are_ignored);
    RUN_TEST(test_A10_slow_settling_follows_reference);
    RUN_TEST(test_A11_last_activity_and_reset_reference);
    RUN_TEST(test_A12_tamper_switch);
    RUN_TEST(test_A13_millis_wraparound);
    RUN_TEST(test_A14_kind_names);
    RUN_TEST(test_A15_brief_tilt_is_ignored);
    RUN_TEST(test_A16_quiet_tilt_is_reported_at_any_moment);
    RUN_TEST(test_A17_slow_quiet_lift_is_reported);
    RUN_TEST(test_A18_second_tilt_waits_for_cooldown);
    RUN_TEST(test_A19_parking_on_a_slope_is_not_a_tilt);
}

#endif
