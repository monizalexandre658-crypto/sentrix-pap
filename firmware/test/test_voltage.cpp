// SentriX — testes nativos da tensão do veículo (lib/sxsense/sxs_voltage). Executados a partir do main() de
// test_blackbox.cpp. Amostras a 10 Hz, como no dispositivo.

#ifdef NATIVE_TEST

#include <unity.h>
#include <stdlib.h>
#include <sxs_voltage.h>

using namespace sxs;

static const uint32_t TICK = 100;   // ms

struct Sim {
    VoltageMonitor m;
    uint32_t t = 0;
    int counts[6] = {0, 0, 0, 0, 0, 0};
    uint32_t lastEventAt[6] = {0, 0, 0, 0, 0, 0};
    int32_t lastDrop = 0;
    explicit Sim(uint32_t start = 0) : t(start) {}
    // Mantém `mv` durante `ms`.
    void hold(int32_t mv, uint32_t ms) {
        for (uint32_t e = 0; e < ms; e += TICK, t += TICK) {
            const VoltageOutput o = m.update(t, mv);
            if (o.event != VoltageEvent::NONE) {
                counts[(int)o.event]++;
                lastEventAt[(int)o.event] = t;
                if (o.event == VoltageEvent::ACCESS_SUSPECTED) lastDrop = o.dropMv;
            }
        }
    }
    // Rampa linear de a até b durante ms.
    void ramp(int32_t a, int32_t b, uint32_t ms) {
        for (uint32_t e = 0; e < ms; e += TICK, t += TICK) {
            const int32_t mv = a + (int32_t)((int64_t)(b - a) * e / ms);
            const VoltageOutput o = m.update(t, mv);
            if (o.event != VoltageEvent::NONE) { counts[(int)o.event]++; lastEventAt[(int)o.event] = t; }
        }
    }
    int n(VoltageEvent e) const { return counts[(int)e]; }
    int total() const { int s = 0; for (int i = 1; i < 6; ++i) s += counts[i]; return s; }
};

static const uint32_t MIN = 60000;

void test_V01_stable_parked_battery_no_events() {
    Sim s;
    s.hold(12600, 60 * MIN);
    TEST_ASSERT_EQUAL_INT(0, s.total());
    TEST_ASSERT_INT_WITHIN(5, 12600, s.m.supplyMv());
    TEST_ASSERT_TRUE(s.m.powered());
    TEST_ASSERT_FALSE(s.m.ignitionOn());
}

void test_V02_engine_start_gives_ignition_on_once() {
    Sim s;
    s.hold(12600, 2 * MIN);
    s.hold(10500, 1000);                 // motor de arranque
    const uint32_t running = s.t;
    s.hold(14200, 2 * MIN);              // alternador
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::IGNITION_ON));
    const uint32_t after = s.lastEventAt[(int)VoltageEvent::IGNITION_ON] - running;
    TEST_ASSERT_TRUE_MESSAGE(after >= 5000 && after <= 7000, "IGNITION_ON entre 5 e 7 s depois de o motor pegar");
    TEST_ASSERT_TRUE(s.m.ignitionOn());
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));   // a queda do arranque não é uma porta
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::POWER_LOST));
}

void test_V03_engine_stop_gives_ignition_off_and_no_access() {
    Sim s;
    s.hold(12600, MIN);
    s.hold(14200, 2 * MIN);
    const uint32_t stop = s.t;
    s.hold(12750, 10 * MIN);             // motor parado (carga superficial da bateria)
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::IGNITION_OFF));
    const uint32_t after = s.lastEventAt[(int)VoltageEvent::IGNITION_OFF] - stop;
    TEST_ASSERT_TRUE(after >= 30000 && after <= 32000);
    TEST_ASSERT_FALSE(s.m.ignitionOn());
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));
}

void test_V04_short_ignition_blip_is_ignored() {
    Sim s;
    s.hold(12600, MIN);
    s.hold(13600, 3000);                 // 3 s acima: não chega aos 5 s
    s.hold(12600, MIN);
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::IGNITION_ON));
}

void test_V05_door_opening_gives_access_once_and_rearms() {
    Sim s;
    s.hold(12600, 2 * MIN);
    s.hold(12450, 20000);                // luz interior e módulos acordados: −150 mV durante 20 s
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::ACCESS_SUSPECTED));
    TEST_ASSERT_INT_WITHIN(20, 150, s.lastDrop);
    s.hold(12600, 20000);                // fecha: ainda não rearmou (30 s)
    s.hold(12450, 20000);
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::ACCESS_SUSPECTED));
    s.hold(12600, 40000);                // agora sim
    s.hold(12450, 20000);
    TEST_ASSERT_EQUAL_INT(2, s.n(VoltageEvent::ACCESS_SUSPECTED));
}

void test_V06_short_spike_and_small_dip_are_ignored() {
    Sim s;
    s.hold(12600, 2 * MIN);
    s.hold(12400, 500);                  // 0,5 s: pico (relé, ventilador)
    s.hold(12600, MIN);
    s.hold(12520, 30000);                // −80 mV: abaixo do limiar
    s.hold(12600, MIN);
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));
}

void test_V07_slow_decline_is_not_access() {
    Sim s;
    s.hold(12600, 2 * MIN);
    s.ramp(12600, 12250, 15 * MIN);      // bateria a descarregar devagar / frio da noite
    s.hold(12250, 5 * MIN);
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));
}

void test_V08_power_cut_and_recovery() {
    Sim s;
    s.hold(12600, MIN);
    const uint32_t cut = s.t;
    s.hold(300, 10000);                  // bateria desligada
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::POWER_LOST));
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));   // a descida do corte não é uma porta
    const uint32_t after = s.lastEventAt[(int)VoltageEvent::POWER_LOST] - cut;
    TEST_ASSERT_TRUE(after >= 2000 && after <= 3000);
    TEST_ASSERT_FALSE(s.m.powered());
    s.hold(12600, 10000);
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::POWER_RECOVERED));
    TEST_ASSERT_TRUE(s.m.powered());
    // Logo a seguir, a tensão ainda está a estabilizar: nada de "porta".
    s.hold(12450, 10000);
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));
    // Uma queda breve (1 s) não é corte.
    s.hold(12600, MIN);
    s.hold(300, 1000);
    s.hold(12600, MIN);
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::POWER_LOST));
}

void test_V09_power_cut_while_running_clears_ignition() {
    Sim s;
    s.hold(12600, MIN);
    s.hold(14200, MIN);
    TEST_ASSERT_TRUE(s.m.ignitionOn());
    s.hold(200, 5000);
    TEST_ASSERT_FALSE(s.m.ignitionOn());
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::IGNITION_OFF));   // sem alimentação não se afirma "desligou"
    s.hold(14200, MIN);                  // volta com o motor a trabalhar
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::POWER_RECOVERED));
    TEST_ASSERT_EQUAL_INT(2, s.n(VoltageEvent::IGNITION_ON));
}

void test_V10_invalid_readings_are_ignored() {
    Sim s;
    s.hold(12600, MIN);
    s.hold(-5, 10000);
    s.hold(40000, 10000);
    TEST_ASSERT_EQUAL_INT(0, s.total());
    TEST_ASSERT_INT_WITHIN(5, 12600, s.m.supplyMv());
    VoltageMonitor fresh;
    TEST_ASSERT_EQUAL_INT(-1, fresh.supplyMv());
    TEST_ASSERT_EQUAL_INT((int)VoltageEvent::NONE, (int)fresh.update(0, 99999).event);
    TEST_ASSERT_FALSE(fresh.hasReading());
}

void test_V11_adc_noise_does_not_trigger() {
    Sim s;
    srand(1234);
    for (int i = 0; i < 18000; ++i) {    // 30 min de ruído ±40 mV
        const int32_t noise = (rand() % 81) - 40;
        const VoltageOutput o = s.m.update(s.t, 12600 + noise);
        TEST_ASSERT_EQUAL_INT((int)VoltageEvent::NONE, (int)o.event);
        s.t += TICK;
    }
}

void test_V12_access_needs_ignition_off_and_waits_if_disarmed_too_long() {
    Sim s;
    s.hold(12600, MIN);
    s.hold(14200, 6 * MIN);              // a andar há algum tempo (a referência já acompanhou)
    s.hold(13950, 20000);                // ventoinha, luzes: quedas com a ignição ligada não são portas
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));
    // Porta deixada aberta 15 min: depois de 10 min a referência acompanha e volta a armar.
    Sim d;
    d.hold(12600, 2 * MIN);
    d.hold(12450, 15 * MIN);
    TEST_ASSERT_EQUAL_INT(1, d.n(VoltageEvent::ACCESS_SUSPECTED));
    d.hold(12300, 20000);                // nova queda a partir do novo nível
    TEST_ASSERT_EQUAL_INT(2, d.n(VoltageEvent::ACCESS_SUSPECTED));
}

void test_V15_long_crank_and_smart_alternator_are_not_access() {
    Sim s;
    s.hold(12600, 2 * MIN);
    s.hold(10200, 1500);                 // arranque demorado (frio)
    s.hold(12600, 3000);                 // não pegou
    s.hold(10200, 1500);
    s.hold(13500, 3 * MIN);              // alternador "inteligente": só 13,5 V
    s.hold(12800, 10 * MIN);             // motor parado
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::IGNITION_ON));
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::IGNITION_OFF));
}

void test_V16_one_access_per_opening_while_voltage_stays_low() {
    Sim s;
    s.hold(12600, 2 * MIN);
    s.hold(12450, 3 * MIN);              // porta aberta
    s.hold(12300, 20000);                // outra carga com a porta ainda aberta: o mesmo episódio
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::ACCESS_SUSPECTED));
}

void test_V17_decline_over_a_minute_is_not_access() {
    Sim s;
    s.hold(12600, 2 * MIN);
    s.ramp(12600, 12300, MIN);           // −300 mV num minuto: nada que uma porta faça (essa é em < 1 s)
    s.hold(12300, 5 * MIN);
    TEST_ASSERT_EQUAL_INT(0, s.n(VoltageEvent::ACCESS_SUSPECTED));
}

void test_V13_millis_wraparound() {
    Sim s(0xFFFFFFFFUL - 90000UL);
    s.hold(12600, 2 * MIN);              // dá a volta aqui
    s.hold(12450, 20000);
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::ACCESS_SUSPECTED));
    s.hold(14200, MIN);
    TEST_ASSERT_EQUAL_INT(1, s.n(VoltageEvent::IGNITION_ON));
}

void test_V14_event_names() {
    TEST_ASSERT_EQUAL_STRING("IGNITION_ON", voltageEventStr(VoltageEvent::IGNITION_ON));
    TEST_ASSERT_EQUAL_STRING("IGNITION_OFF", voltageEventStr(VoltageEvent::IGNITION_OFF));
    TEST_ASSERT_EQUAL_STRING("POWER_LOST", voltageEventStr(VoltageEvent::POWER_LOST));
    TEST_ASSERT_EQUAL_STRING("POWER_RECOVERED", voltageEventStr(VoltageEvent::POWER_RECOVERED));
    TEST_ASSERT_EQUAL_STRING("ACCESS_SUSPECTED", voltageEventStr(VoltageEvent::ACCESS_SUSPECTED));
    TEST_ASSERT_EQUAL_STRING("NONE", voltageEventStr(VoltageEvent::NONE));
}

void run_voltage_tests() {
    RUN_TEST(test_V01_stable_parked_battery_no_events);
    RUN_TEST(test_V02_engine_start_gives_ignition_on_once);
    RUN_TEST(test_V03_engine_stop_gives_ignition_off_and_no_access);
    RUN_TEST(test_V04_short_ignition_blip_is_ignored);
    RUN_TEST(test_V05_door_opening_gives_access_once_and_rearms);
    RUN_TEST(test_V06_short_spike_and_small_dip_are_ignored);
    RUN_TEST(test_V07_slow_decline_is_not_access);
    RUN_TEST(test_V08_power_cut_and_recovery);
    RUN_TEST(test_V09_power_cut_while_running_clears_ignition);
    RUN_TEST(test_V10_invalid_readings_are_ignored);
    RUN_TEST(test_V11_adc_noise_does_not_trigger);
    RUN_TEST(test_V12_access_needs_ignition_off_and_waits_if_disarmed_too_long);
    RUN_TEST(test_V13_millis_wraparound);
    RUN_TEST(test_V14_event_names);
    RUN_TEST(test_V15_long_crank_and_smart_alternator_are_not_access);
    RUN_TEST(test_V16_one_access_per_opening_while_voltage_stays_low);
    RUN_TEST(test_V17_decline_over_a_minute_is_not_access);
}

#endif
