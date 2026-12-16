// SentriX — testes nativos do relatório de saúde (lib/sxnet/sxn_health). Executados a partir do main() de
// test_blackbox.cpp. Horas esperadas calculadas à parte com Date.UTC (node).

#ifdef NATIVE_TEST

#include <unity.h>
#include <string.h>
#include <ArduinoJson.h>
#include <sxn_health.h>

using namespace sxn;

static const char* TS = "2026-11-17T09:23:45.000Z";

void test_H01_body_full_is_valid_json_with_server_fields() {
    HealthSnapshot h;
    h.supplyMv = 12600; h.batteryMv = 3900; h.csq = 18; h.registered = 1; h.gnssFix = 0; h.gnssSatellites = 0;
    h.pendingEvents = 3; h.pendingPositions = 120; h.storageUsedPct = 7; h.uptimeSec = 86400; h.bootCount = 12;
    h.firmwareVersion = "0.6.0"; h.mode = "PARKED";
    char buf[512];
    const size_t n = buildHeartbeatBody(TS, 3600, h, buf, sizeof(buf));
    TEST_ASSERT_TRUE(n > 0);
    TEST_ASSERT_EQUAL_size_t(strlen(buf), n);
    JsonDocument d;
    TEST_ASSERT_FALSE(deserializeJson(d, buf));
    TEST_ASSERT_EQUAL_STRING(TS, d["deviceTimestamp"].as<const char*>());
    TEST_ASSERT_EQUAL_INT(3600, d["reportIntervalSec"].as<int>());
    TEST_ASSERT_EQUAL_INT(12600, d["health"]["supplyMv"].as<int>());
    TEST_ASSERT_EQUAL_INT(18, d["health"]["csq"].as<int>());
    TEST_ASSERT_TRUE(d["health"]["registered"].as<bool>());
    TEST_ASSERT_TRUE(d["health"]["gnssFix"].is<bool>());
    TEST_ASSERT_FALSE(d["health"]["gnssFix"].as<bool>());
    TEST_ASSERT_EQUAL_INT(120, d["health"]["pendingPositions"].as<int>());
    TEST_ASSERT_EQUAL_STRING("PARKED", d["health"]["mode"].as<const char*>());
    TEST_ASSERT_EQUAL_STRING("0.6.0", d["health"]["firmwareVersion"].as<const char*>());
}

void test_H02_unknown_values_are_omitted_not_zero() {
    HealthSnapshot h;              // tudo desconhecido
    h.uptimeSec = 5;
    char buf[256];
    TEST_ASSERT_TRUE(buildHeartbeatBody(TS, 1800, h, buf, sizeof(buf)) > 0);
    TEST_ASSERT_EQUAL_STRING("{\"deviceTimestamp\":\"2026-11-17T09:23:45.000Z\",\"reportIntervalSec\":1800,\"health\":{\"uptimeSec\":5}}", buf);
}

void test_H03_unsafe_or_out_of_range_values_are_dropped() {
    HealthSnapshot h;
    h.csq = 50;                    // fora de 0–31/99
    h.storageUsedPct = 150;
    h.mode = "A B";                // espaço
    h.firmwareVersion = "x\"y";    // aspas
    char buf[256];
    TEST_ASSERT_TRUE(buildHeartbeatBody(TS, 3600, h, buf, sizeof(buf)) > 0);
    TEST_ASSERT_NULL(strstr(buf, "csq"));
    TEST_ASSERT_NULL(strstr(buf, "storageUsedPct"));
    TEST_ASSERT_NULL(strstr(buf, "mode"));
    TEST_ASSERT_NULL(strstr(buf, "firmwareVersion"));
    h = HealthSnapshot(); h.csq = 99;
    TEST_ASSERT_TRUE(buildHeartbeatBody(TS, 3600, h, buf, sizeof(buf)) > 0);
    TEST_ASSERT_NOT_NULL(strstr(buf, "\"csq\":99"));
    TEST_ASSERT_TRUE(isSafeHealthText("PARKED"));
    TEST_ASSERT_TRUE(isSafeHealthText("12345678901234567890123456789012"));   // 32
    TEST_ASSERT_FALSE(isSafeHealthText("123456789012345678901234567890123")); // 33
    TEST_ASSERT_FALSE(isSafeHealthText(""));
}

void test_H04_body_refuses_bad_interval_timestamp_or_small_buffer() {
    HealthSnapshot h;
    char buf[256];
    TEST_ASSERT_EQUAL_size_t(0, buildHeartbeatBody(TS, 299, h, buf, sizeof(buf)));
    TEST_ASSERT_EQUAL_size_t(0, buildHeartbeatBody(TS, 21601, h, buf, sizeof(buf)));
    TEST_ASSERT_EQUAL_size_t(0, buildHeartbeatBody("", 3600, h, buf, sizeof(buf)));
    TEST_ASSERT_EQUAL_size_t(0, buildHeartbeatBody("2026\"x", 3600, h, buf, sizeof(buf)));
    TEST_ASSERT_EQUAL_size_t(0, buildHeartbeatBody(TS, 3600, h, buf, 40));
    TEST_ASSERT_TRUE(buildHeartbeatBody(TS, 300, h, buf, sizeof(buf)) > 0);
    TEST_ASSERT_TRUE(buildHeartbeatBody(TS, 21600, h, buf, sizeof(buf)) > 0);
}

void test_H05_parse_csq_and_registration() {
    TEST_ASSERT_EQUAL_INT(18, parseCsq("+CSQ: 18,99"));
    TEST_ASSERT_EQUAL_INT(99, parseCsq("+CSQ: 99,99"));
    TEST_ASSERT_EQUAL_INT(0, parseCsq("+CSQ: 0,0"));
    TEST_ASSERT_EQUAL_INT(-1, parseCsq("+CSQ: 40,99"));
    TEST_ASSERT_EQUAL_INT(-1, parseCsq("OK"));
    TEST_ASSERT_EQUAL_INT(1, parseRegistration("+CEREG: 0,1"));
    TEST_ASSERT_EQUAL_INT(1, parseRegistration("+CGREG: 2,5,\"1A2B\",\"01C3\""));
    TEST_ASSERT_EQUAL_INT(0, parseRegistration("+CEREG: 0,2"));
    TEST_ASSERT_EQUAL_INT(0, parseRegistration("+CEREG: 0,3"));
    TEST_ASSERT_EQUAL_INT(-1, parseRegistration("+CEREG: 0"));
    TEST_ASSERT_EQUAL_INT(-1, parseRegistration("+CSQ: 1,1"));
}

void test_H06_parse_cclk_to_utc() {
    // Hora local + fuso em quartos de hora → UTC.
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"26/11/17,10:23:45+04\"") == 1794907425000LL);   // +1 h
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"28/02/29,23:30:00+00\"") == 1835479800000LL);   // ano bissexto
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"25/12/31,22:00:00-20\"") == 1767236400000LL);   // −5 h, muda de ano
    // Relógio por acertar ou datas impossíveis → 0 (o relatório espera por hora válida).
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"80/01/06,00:00:00+00\"") == 0);
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"04/01/01,00:00:00+00\"") == 0);
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"99/12/31,23:59:59+00\"") == 0);
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"79/12/31,23:59:59+00\"") == 3471292799000LL);
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"27/02/29,00:00:00+00\"") == 0);
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"26/13/01,00:00:00+00\"") == 0);
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: \"26/04/31,00:00:00+00\"") == 0);
    TEST_ASSERT_TRUE(parseCclkUtcMs("+CCLK: 26/11/17,10:23:45+04") == 0);
    TEST_ASSERT_TRUE(parseCclkUtcMs("OK") == 0);
}

void test_H07_status_classification() {
    TEST_ASSERT_TRUE(classifyHeartbeatStatus(false, 0) == HealthSendResult::TRANSPORT_ERROR);
    TEST_ASSERT_TRUE(classifyHeartbeatStatus(true, 204) == HealthSendResult::OK);
    TEST_ASSERT_TRUE(classifyHeartbeatStatus(true, 200) == HealthSendResult::OK);
    TEST_ASSERT_TRUE(classifyHeartbeatStatus(true, 429) == HealthSendResult::RATE_LIMITED);
    TEST_ASSERT_TRUE(classifyHeartbeatStatus(true, 401) == HealthSendResult::AUTH_ERROR);
    TEST_ASSERT_TRUE(classifyHeartbeatStatus(true, 403) == HealthSendResult::AUTH_ERROR);
    TEST_ASSERT_TRUE(classifyHeartbeatStatus(true, 422) == HealthSendResult::REJECTED);
    TEST_ASSERT_TRUE(classifyHeartbeatStatus(true, 500) == HealthSendResult::SERVER_ERROR);
}

static const uint32_t MIN = 60UL * 1000UL;

void test_H08_schedule_normal_first_delay_then_hourly() {
    HealthScheduler s; s.begin(1000);
    TEST_ASSERT_FALSE(s.due(1000));
    TEST_ASSERT_TRUE(s.due(1000 + HEALTH_FIRST_DELAY_MS));
    TEST_ASSERT_EQUAL_UINT32(3600, s.intervalToDeclareSec());
    const uint32_t t = 1000 + HEALTH_FIRST_DELAY_MS;
    s.onResult(t, HealthSendResult::OK, 3600);
    TEST_ASSERT_FALSE(s.due(t + 59 * MIN));
    TEST_ASSERT_TRUE(s.due(t + 60 * MIN));
}

void test_H09_failure_retries_in_5_min_auth_blocks() {
    HealthScheduler s; s.begin(0);
    s.onResult(MIN, HealthSendResult::OK, 3600);
    const uint32_t t = MIN + 60 * MIN;
    s.onResult(t, HealthSendResult::TRANSPORT_ERROR, 3600);
    TEST_ASSERT_FALSE(s.due(t + 4 * MIN));
    TEST_ASSERT_TRUE(s.due(t + 5 * MIN));
    s.onResult(t + 5 * MIN, HealthSendResult::RATE_LIMITED, 3600);
    TEST_ASSERT_TRUE(s.due(t + 10 * MIN));
    s.onResult(t + 10 * MIN, HealthSendResult::AUTH_ERROR, 3600);
    TEST_ASSERT_TRUE(s.blocked());
    TEST_ASSERT_FALSE(s.due(t + 1000 * MIN));
    // Sem hora válida: tenta outra vez em 5 min.
    HealthScheduler n; n.begin(0);
    n.onNoTime(HEALTH_FIRST_DELAY_MS);
    TEST_ASSERT_FALSE(n.due(HEALTH_FIRST_DELAY_MS + 4 * MIN));
    TEST_ASSERT_TRUE(n.due(HEALTH_FIRST_DELAY_MS + 5 * MIN));
}

void test_H10_sensitive_shortens_now_normal_waits_for_next_report() {
    HealthScheduler s; s.begin(0);
    s.onResult(MIN, HealthSendResult::OK, 3600);                 // declarou 1 h às 0:01
    // 10 min depois passa a sensível: o próximo tem de sair até 0:31 (último + 30 min).
    s.setSensitive(true, 11 * MIN);
    TEST_ASSERT_EQUAL_UINT32(1800, s.intervalToDeclareSec());
    TEST_ASSERT_FALSE(s.due(30 * MIN));
    TEST_ASSERT_TRUE(s.due(31 * MIN));
    // 50 min depois do último a passar a sensível: atrasado → já.
    HealthScheduler l; l.begin(0);
    l.onResult(MIN, HealthSendResult::OK, 3600);
    l.setSensitive(true, 51 * MIN);
    TEST_ASSERT_TRUE(l.due(51 * MIN));
    // Envia no modo sensível (declara 30 min) e volta ao normal: o próximo continua a 30 min,
    // e só esse declara 1 h.
    l.onResult(51 * MIN, HealthSendResult::OK, 1800);
    l.setSensitive(false, 55 * MIN);
    TEST_ASSERT_EQUAL_UINT32(3600, l.intervalToDeclareSec());
    TEST_ASSERT_FALSE(l.due(80 * MIN));
    TEST_ASSERT_TRUE(l.due(81 * MIN));
    l.onResult(81 * MIN, HealthSendResult::OK, 3600);
    TEST_ASSERT_FALSE(l.due(140 * MIN));
    TEST_ASSERT_TRUE(l.due(141 * MIN));
}

void test_H11_retry_never_later_than_promised_deadline() {
    HealthScheduler s; s.begin(0);
    s.onResult(0, HealthSendResult::OK, 1800);                   // prometeu o próximo até 30 min
    // Uma falha aos 28 min: a nova tentativa fica aos 30 min (prazo), não aos 33.
    s.onResult(28 * MIN, HealthSendResult::SERVER_ERROR, 1800);
    TEST_ASSERT_TRUE(s.due(30 * MIN));
    TEST_ASSERT_FALSE(s.due(30 * MIN - 1));
}

void test_H12_millis_wraparound() {
    HealthScheduler s;
    const uint32_t start = 0xFFFFFFFFUL - 30UL * 1000UL;   // 30 s antes de o millis() dar a volta
    s.begin(start);
    TEST_ASSERT_FALSE(s.due(start + 30UL * 1000UL));       // já deu a volta, ainda não passou 1 min
    TEST_ASSERT_TRUE(s.due(start + HEALTH_FIRST_DELAY_MS));
}

void run_health_tests() {
    RUN_TEST(test_H01_body_full_is_valid_json_with_server_fields);
    RUN_TEST(test_H02_unknown_values_are_omitted_not_zero);
    RUN_TEST(test_H03_unsafe_or_out_of_range_values_are_dropped);
    RUN_TEST(test_H04_body_refuses_bad_interval_timestamp_or_small_buffer);
    RUN_TEST(test_H05_parse_csq_and_registration);
    RUN_TEST(test_H06_parse_cclk_to_utc);
    RUN_TEST(test_H07_status_classification);
    RUN_TEST(test_H08_schedule_normal_first_delay_then_hourly);
    RUN_TEST(test_H09_failure_retries_in_5_min_auth_blocks);
    RUN_TEST(test_H10_sensitive_shortens_now_normal_waits_for_next_report);
    RUN_TEST(test_H11_retry_never_later_than_promised_deadline);
    RUN_TEST(test_H12_millis_wraparound);
}

#endif
