// SentriX — testes nativos do motor de modos (lib/sxnet/sxn_modes). Executados a partir do main() de
// test_blackbox.cpp. Horas esperadas calculadas à parte com Date.UTC (node).

#ifdef NATIVE_TEST

#include <unity.h>
#include <string.h>
#include <sxn_modes.h>

using namespace sxn;

static bool parse(const char* s, ModeCommand* c) { return parseModeResponse(s, strlen(s), c); }

void test_M01_policies() {
    ModePolicy p = policyFor(Mode::PROTECTED, false);
    TEST_ASSERT_EQUAL_UINT32(3600, p.healthIntervalSec);
    TEST_ASSERT_FALSE(p.sensitive);
    TEST_ASSERT_TRUE(p.alertOnMovement);
    TEST_ASSERT_TRUE(p.alertOnIgnition);
    TEST_ASSERT_TRUE(p.alertOnAccess);
    TEST_ASSERT_TRUE(p.alertOnPower);
    TEST_ASSERT_TRUE(p.alertOnObd);
    p = policyFor(Mode::WORKSHOP, false);
    TEST_ASSERT_EQUAL_UINT32(3600, p.healthIntervalSec);
    TEST_ASSERT_FALSE(p.alertOnMovement);
    TEST_ASSERT_FALSE(p.alertOnIgnition);
    TEST_ASSERT_FALSE(p.alertOnAccess);
    TEST_ASSERT_FALSE(p.alertOnPower);
    TEST_ASSERT_FALSE(p.alertOnObd);
    p = policyFor(Mode::LONG_ABSENCE, false);
    TEST_ASSERT_EQUAL_UINT32(1800, p.healthIntervalSec);
    TEST_ASSERT_TRUE(p.sensitive);
    TEST_ASSERT_TRUE(p.alertOnMovement);
    TEST_ASSERT_TRUE(p.alertOnAccess && p.alertOnPower && p.alertOnObd && p.alertOnIgnition);
    // Roubo declarado: sensível e com todos os alertas, em qualquer modo.
    const Mode all[3] = {Mode::PROTECTED, Mode::WORKSHOP, Mode::LONG_ABSENCE};
    for (Mode m : all) {
        p = policyFor(m, true);
        TEST_ASSERT_TRUE(p.sensitive);
        TEST_ASSERT_EQUAL_UINT32(1800, p.healthIntervalSec);
        TEST_ASSERT_TRUE(p.alertOnMovement);
        TEST_ASSERT_TRUE(p.alertOnIgnition);
        TEST_ASSERT_TRUE(p.alertOnAccess && p.alertOnPower && p.alertOnObd);
    }
}

void test_M02_parse_iso() {
    // Date.UTC(2026,10,17,12,0,0) = 1794916800000
    TEST_ASSERT_TRUE(parseIsoUtcMs("2026-11-17T12:00:00.000Z") == 1794916800000LL);
    TEST_ASSERT_TRUE(parseIsoUtcMs("2026-11-17T12:00:00Z") == 1794916800000LL);
    TEST_ASSERT_TRUE(parseIsoUtcMs("2026-11-17T12:00:00.250Z") == 1794916800250LL);
    // Date.UTC(2028,1,29,23,59,59) = 1835481599000 (ano bissexto)
    TEST_ASSERT_TRUE(parseIsoUtcMs("2028-02-29T23:59:59Z") == 1835481599000LL);
    const char* bad[] = {"", "2027-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-11-31T00:00:00Z",
                         "2026-11-17T24:00:00Z", "2026-11-17 12:00:00Z", "2026-11-17T12:00:00+01:00",
                         "2026-11-17T12:00:00.0Z", "1999-01-01T00:00:00Z", "2026-1a-17T12:00:00Z"};
    for (const char* b : bad) TEST_ASSERT_TRUE_MESSAGE(parseIsoUtcMs(b) == 0, b);
    TEST_ASSERT_TRUE(parseIsoUtcMs(nullptr) == 0);
}

void test_M03_parse_response() {
    ModeCommand c;
    TEST_ASSERT_TRUE(parse("{\"serverTimestamp\":\"x\",\"mode\":\"WORKSHOP\",\"version\":3,\"expiresAt\":\"2026-11-17T12:00:00.000Z\",\"theftActive\":false,\"sensitive\":false}", &c));
    TEST_ASSERT_EQUAL_INT((int)Mode::WORKSHOP, (int)c.mode);
    TEST_ASSERT_EQUAL_UINT32(3, c.version);
    TEST_ASSERT_TRUE(c.expiresAtMs == 1794916800000LL);
    TEST_ASSERT_FALSE(c.theftActive);
    TEST_ASSERT_TRUE(parse("{\"mode\":\"PROTECTED\",\"version\":0,\"expiresAt\":null,\"theftActive\":true}", &c));
    TEST_ASSERT_EQUAL_INT((int)Mode::PROTECTED, (int)c.mode);
    TEST_ASSERT_TRUE(c.expiresAtMs == 0);
    TEST_ASSERT_TRUE(c.theftActive);
    TEST_ASSERT_TRUE(parse("{\"mode\":\"LONG_ABSENCE\",\"version\":7}", &c));
    TEST_ASSERT_EQUAL_INT((int)Mode::LONG_ABSENCE, (int)c.mode);
}

void test_M04_parse_response_rejects() {
    const char* bad[] = {
        "", "nao e json", "{}", "{\"mode\":\"OFF\",\"version\":1}", "{\"mode\":\"WORKSHOP\"}",
        "{\"mode\":\"WORKSHOP\",\"version\":-1}", "{\"mode\":\"WORKSHOP\",\"version\":\"3\"}",
        "{\"mode\":\"WORKSHOP\",\"version\":1.5}", "{\"mode\":\"WORKSHOP\",\"version\":3,\"expiresAt\":\"amanha\"}",
        "{\"mode\":\"WORKSHOP\",\"version\":3,\"expiresAt\":12345}", "{\"mode\":\"PROTECTED\",\"version\":1,\"theftActive\":\"sim\"}",
        "{\"mode\":\"PROTECTED\",\"version\":4294967296}",
    };
    ModeCommand c; c.version = 42;
    for (const char* b : bad) TEST_ASSERT_FALSE_MESSAGE(parse(b, &c), b);
    TEST_ASSERT_EQUAL_UINT32(42, c.version);   // uma resposta inválida não estraga o que lá estava
}

void test_M05_request_body() {
    char buf[40];
    TEST_ASSERT_EQUAL_size_t(2, buildModeRequestBody(false, 0, buf, sizeof(buf)));
    TEST_ASSERT_EQUAL_STRING("{}", buf);
    TEST_ASSERT_TRUE(buildModeRequestBody(true, 12, buf, sizeof(buf)) > 0);
    TEST_ASSERT_EQUAL_STRING("{\"appliedVersion\":12}", buf);
    char small[10];
    TEST_ASSERT_EQUAL_size_t(0, buildModeRequestBody(true, 12, small, sizeof(small)));
    TEST_ASSERT_EQUAL_CHAR('\0', small[0]);
}

void test_M06_state_apply_and_local_expiry() {
    ModeState s;
    TEST_ASSERT_FALSE(s.hasVersion());
    TEST_ASSERT_EQUAL_INT((int)Mode::PROTECTED, (int)s.effective(1794916800000LL));
    ModeCommand c; c.mode = Mode::WORKSHOP; c.version = 2; c.expiresAtMs = 1794916800000LL;
    TEST_ASSERT_TRUE(s.apply(c));
    TEST_ASSERT_FALSE(s.apply(c));                                  // igual: nada muda
    TEST_ASSERT_EQUAL_UINT32(2, s.version());
    TEST_ASSERT_EQUAL_INT((int)Mode::WORKSHOP, (int)s.effective(1794916800000LL - 1));
    TEST_ASSERT_FALSE(s.policy(1794916800000LL - 1).alertOnMovement);
    // Prazo vencido: volta sozinho a PROTECTED, mesmo sem falar com o servidor.
    TEST_ASSERT_EQUAL_INT((int)Mode::PROTECTED, (int)s.effective(1794916800000LL));
    TEST_ASSERT_TRUE(s.policy(1794916800000LL).alertOnMovement);
    // Sem hora válida, não se inventa: mantém o modo recebido.
    TEST_ASSERT_EQUAL_INT((int)Mode::WORKSHOP, (int)s.effective(0));
    // Sem prazo: nunca expira.
    c.mode = Mode::LONG_ABSENCE; c.version = 3; c.expiresAtMs = 0;
    TEST_ASSERT_TRUE(s.apply(c));
    TEST_ASSERT_EQUAL_INT((int)Mode::LONG_ABSENCE, (int)s.effective(4102444800000LL));
    // Mudança só do roubo também conta como mudança.
    c.theftActive = true;
    TEST_ASSERT_TRUE(s.apply(c));
}

void test_M07_record_roundtrip_and_corruption() {
    ModeState s;
    ModeCommand c; c.mode = Mode::WORKSHOP; c.version = 9; c.expiresAtMs = 1794916800000LL; c.theftActive = true;
    s.apply(c);
    ModeRecord r = s.toRecord();
    ModeState t;
    TEST_ASSERT_TRUE(t.fromRecord(r));
    TEST_ASSERT_EQUAL_INT((int)Mode::WORKSHOP, (int)t.serverMode());
    TEST_ASSERT_EQUAL_UINT32(9, t.version());
    TEST_ASSERT_TRUE(t.expiresAtMs() == 1794916800000LL);
    TEST_ASSERT_TRUE(t.theftActive());
    TEST_ASSERT_TRUE(t.hasVersion());
    // Qualquer campo alterado sem atualizar o check → registo recusado, fica PROTECTED sem versão.
    ModeRecord bad = r; bad.version = 10;
    TEST_ASSERT_FALSE(t.fromRecord(bad));
    TEST_ASSERT_FALSE(t.hasVersion());
    TEST_ASSERT_EQUAL_INT((int)Mode::PROTECTED, (int)t.serverMode());
    bad = r; bad.mode = 7;
    TEST_ASSERT_FALSE(t.fromRecord(bad));
    bad = r; bad.magic = 0;
    TEST_ASSERT_FALSE(t.fromRecord(bad));
    ModeRecord zero; memset(&zero, 0, sizeof(zero));
    TEST_ASSERT_FALSE(t.fromRecord(zero));                          // NVS vazia
    ModeRecord ff; memset(&ff, 0xFF, sizeof(ff));
    TEST_ASSERT_FALSE(t.fromRecord(ff));                            // flash apagada
}

void test_M08_poller_schedule() {
    ModePoller p;
    p.begin(1000);
    TEST_ASSERT_FALSE(p.due(1000 + MODE_POLL_FIRST_MS - 1));
    TEST_ASSERT_TRUE(p.due(1000 + MODE_POLL_FIRST_MS));
    p.onResult(50000, true, 200, true);
    TEST_ASSERT_FALSE(p.due(50000 + MODE_POLL_INTERVAL_MS - 1));
    TEST_ASSERT_TRUE(p.due(50000 + MODE_POLL_INTERVAL_MS));
    p.onResult(100000, false, 0, false);                            // sem rede
    TEST_ASSERT_TRUE(p.due(100000 + MODE_POLL_RETRY_MS));
    p.onResult(200000, true, 500, false);                           // erro do servidor
    TEST_ASSERT_TRUE(p.due(200000 + MODE_POLL_RETRY_MS));
    p.onResult(300000, true, 200, false);                           // resposta ilegível
    TEST_ASSERT_TRUE(p.due(300000 + MODE_POLL_RETRY_MS));
    TEST_ASSERT_FALSE(p.blocked());
    p.onResult(400000, true, 401, false);                           // token recusado: para até reiniciar
    TEST_ASSERT_TRUE(p.blocked());
    TEST_ASSERT_FALSE(p.due(400000 + 10 * MODE_POLL_INTERVAL_MS));
    // Volta dos 32 bits do millis().
    ModePoller w;
    w.begin(0xFFFFFFFFUL - 10000UL);
    TEST_ASSERT_FALSE(w.due(0xFFFFFFFFUL));
    TEST_ASSERT_TRUE(w.due(0xFFFFFFFFUL - 10000UL + MODE_POLL_FIRST_MS));
}

void test_M09_mode_strings() {
    TEST_ASSERT_EQUAL_STRING("PROTECTED", modeStr(Mode::PROTECTED));
    TEST_ASSERT_EQUAL_STRING("WORKSHOP", modeStr(Mode::WORKSHOP));
    TEST_ASSERT_EQUAL_STRING("LONG_ABSENCE", modeStr(Mode::LONG_ABSENCE));
}

void run_modes_tests() {
    RUN_TEST(test_M01_policies);
    RUN_TEST(test_M02_parse_iso);
    RUN_TEST(test_M03_parse_response);
    RUN_TEST(test_M04_parse_response_rejects);
    RUN_TEST(test_M05_request_body);
    RUN_TEST(test_M06_state_apply_and_local_expiry);
    RUN_TEST(test_M07_record_roundtrip_and_corruption);
    RUN_TEST(test_M08_poller_schedule);
    RUN_TEST(test_M09_mode_strings);
}

#endif
