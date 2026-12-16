// SentriX — testes nativos da gestão de energia (lib/sxsense/sxs_power). Executados a partir do main() de
// test_blackbox.cpp.

#ifdef NATIVE_TEST

#include <unity.h>
#include <sxs_power.h>

using namespace sxs;

static const uint32_t S = 1000, MIN = 60000;

// Estacionado, acordado há 5 min, sem nada pendente, relatório daqui a 1 h.
static PowerInputs parked() {
    PowerInputs in;
    in.awakeSinceMs = 10 * MIN; in.nowMs = 15 * MIN;
    in.ignition = 0; in.msUntilNextReport = 60 * MIN; in.supplyMv = 12600;
    return in;
}

void test_P01_parked_idle_sleeps_until_before_next_report() {
    const PowerDecision d = decidePower(parked());
    TEST_ASSERT_TRUE(d.sleep);
    TEST_ASSERT_EQUAL_INT((int)PowerReason::SLEEP, (int)d.reason);
    TEST_ASSERT_EQUAL_UINT32(60 * MIN - 90 * S, d.sleepMs);
    TEST_ASSERT_FALSE(d.lowSupply);
}

void test_P02_reasons_to_stay_awake_in_priority_order() {
    PowerInputs in = parked();
    in.ignition = 1;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::IGNITION, (int)decidePower(in).reason);
    in = parked(); in.theftActive = true;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::THEFT, (int)decidePower(in).reason);
    in = parked(); in.episodeActive = true;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::EPISODE, (int)decidePower(in).reason);
    in = parked(); in.tamperOpen = true;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::TAMPER, (int)decidePower(in).reason);
    in = parked(); in.awakeSinceMs = in.nowMs - 2 * MIN;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::BOOT_GRACE, (int)decidePower(in).reason);
    in = parked(); in.lastActivityMs = in.nowMs - 90 * S;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::ACTIVITY, (int)decidePower(in).reason);
    in = parked(); in.pendingUploads = 12; in.netAvailable = true;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::UPLOADING, (int)decidePower(in).reason);
}

void test_P03_boundaries() {
    PowerInputs in = parked();
    in.awakeSinceMs = in.nowMs - 3 * MIN;                      // exatamente 3 min: já pode dormir
    TEST_ASSERT_TRUE(decidePower(in).sleep);
    in = parked(); in.lastActivityMs = in.nowMs - 2 * MIN;     // movimento há exatamente 2 min
    TEST_ASSERT_TRUE(decidePower(in).sleep);
    in = parked(); in.lastActivityMs = in.nowMs - 2 * MIN + 1;
    TEST_ASSERT_FALSE(decidePower(in).sleep);
    in = parked(); in.pendingUploads = 3; in.netAvailable = true; in.awakeSinceMs = in.nowMs - 10 * MIN;
    TEST_ASSERT_TRUE(decidePower(in).sleep);                   // 10 min a tentar enviar: desiste e dorme
    in = parked(); in.pendingUploads = 3; in.netAvailable = false;
    TEST_ASSERT_TRUE(decidePower(in).sleep);                   // sem rede não vale a pena ficar acordado
}

void test_P04_low_car_battery_protects_car() {
    PowerInputs in = parked();
    in.supplyMv = 11700;
    in.theftActive = true;
    PowerDecision d = decidePower(in);
    TEST_ASSERT_TRUE(d.lowSupply);
    TEST_ASSERT_TRUE(d.sleep);                                  // nem com roubo declarado gasta a bateria do carro
    in.pendingUploads = 50; in.netAvailable = true;
    TEST_ASSERT_TRUE(decidePower(in).sleep);
    in.ignition = 1;                                            // a andar, o alternador carrega: fica acordado
    TEST_ASSERT_FALSE(decidePower(in).sleep);
    in = parked(); in.supplyMv = -1; in.theftActive = true;     // tensão desconhecida: não se presume fraca
    TEST_ASSERT_FALSE(decidePower(in).sleep);
    in = parked(); in.supplyMv = 11800;
    TEST_ASSERT_FALSE(decidePower(in).lowSupply);
}

void test_P05_never_wakes_after_the_promised_report() {
    PowerInputs in = parked();
    in.msUntilNextReport = 30 * MIN;                            // modo sensível
    TEST_ASSERT_EQUAL_UINT32(30 * MIN - 90 * S, decidePower(in).sleepMs);
    in.msUntilNextReport = 150 * S;                             // 90 s de antecedência + 1 min de sono: ainda dá
    PowerDecision d = decidePower(in);
    TEST_ASSERT_TRUE(d.sleep);
    TEST_ASSERT_EQUAL_UINT32(60 * S, d.sleepMs);
    in.msUntilNextReport = 149 * S;                             // já não dá: fica e envia
    d = decidePower(in);
    TEST_ASSERT_FALSE(d.sleep);
    TEST_ASSERT_EQUAL_INT((int)PowerReason::REPORT_DUE, (int)d.reason);
    in.msUntilNextReport = 0;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::REPORT_DUE, (int)decidePower(in).reason);
    // Para qualquer prazo, acordar (agora + sono) acontece pelo menos 90 s antes do relatório.
    for (uint32_t r = 0; r <= 8 * 3600 * S; r += 7 * S) {
        in.msUntilNextReport = r;
        d = decidePower(in);
        if (d.sleep) TEST_ASSERT_TRUE(d.sleepMs + 90 * S <= r);
    }
}

void test_P06_max_sleep_is_six_hours() {
    PowerInputs in = parked();
    in.msUntilNextReport = 12 * 3600 * S;
    TEST_ASSERT_EQUAL_UINT32(6 * 3600 * S, decidePower(in).sleepMs);
}

void test_P07_millis_wraparound() {
    PowerInputs in = parked();
    in.awakeSinceMs = 0xFFFFFFFFUL - 60 * S;
    in.nowMs = in.awakeSinceMs + 4 * MIN;                       // já deu a volta
    TEST_ASSERT_TRUE(decidePower(in).sleep);
    in.lastActivityMs = in.nowMs - 30 * S;
    TEST_ASSERT_EQUAL_INT((int)PowerReason::ACTIVITY, (int)decidePower(in).reason);
}

void test_P08_reason_names() {
    TEST_ASSERT_EQUAL_STRING("SLEEP", powerReasonStr(PowerReason::SLEEP));
    TEST_ASSERT_EQUAL_STRING("REPORT_DUE", powerReasonStr(PowerReason::REPORT_DUE));
    TEST_ASSERT_EQUAL_STRING("IGNITION", powerReasonStr(PowerReason::IGNITION));
}

void run_power_tests() {
    RUN_TEST(test_P01_parked_idle_sleeps_until_before_next_report);
    RUN_TEST(test_P02_reasons_to_stay_awake_in_priority_order);
    RUN_TEST(test_P03_boundaries);
    RUN_TEST(test_P04_low_car_battery_protects_car);
    RUN_TEST(test_P05_never_wakes_after_the_promised_report);
    RUN_TEST(test_P06_max_sleep_is_six_hours);
    RUN_TEST(test_P07_millis_wraparound);
    RUN_TEST(test_P08_reason_names);
}

#endif
