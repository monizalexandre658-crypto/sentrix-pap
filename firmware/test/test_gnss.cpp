// SentriX — testes nativos do GNSS (lib/sxgnss). Executados a partir do main() de test_blackbox.cpp.
// O módulo SIM7600 é simulado por uma porta AT com respostas programadas. Estes testes provam a lógica
// (leitura, validação, perda/recuperação, privacidade dos comandos), não o comportamento do módulo real.
// Valores esperados das datas e coordenadas calculados à parte (Date.UTC e graus = gg + mm/60).

#ifdef NATIVE_TEST

#include <unity.h>
#include <string.h>
#include <stdio.h>
#include <math.h>
#include <string>
#include <vector>
#include <deque>
#include <map>
#include <sxg_gnss.h>
#include <sxg_modem.h>

using namespace sxg;

// O Unity deste projeto tem a precisão dupla desligada: comparação de doubles feita aqui.
#define ASSERT_DOUBLE_NEAR(eps, expected, actual) do {     double _e = (expected), _a = (actual);     char _m[96]; snprintf(_m, sizeof(_m), "esperado %.10f, obtido %.10f", _e, _a);     TEST_ASSERT_TRUE_MESSAGE(fabs(_e - _a) <= (eps), _m); } while (0)

static const char* MANUAL_EX = "+CGNSSINFO: 2,09,05,00,3113.330650,N,12121.262554,E,131117,091918.0,32.9,0.0,255.0,1.1,0.8,0.7";
static const char* LISBOA = "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,0.9,1.2";
static const char* LISBOA_17 = "+CGNSSINFO: 3,08,06,03,04,3842.613000,N,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,0.9,1.2";
static const char* NO_FIX = "+CGNSSINFO: ,,,,,,,,,,,,,,,";

// ── Leitura ──────────────────────────────────────────────────────────────────
void test_G01_parse_manual_example() {
    GnssFix f;
    TEST_ASSERT_EQUAL(ParseResult::OK, parseCgnssinfo(MANUAL_EX, &f));
    TEST_ASSERT_EQUAL_UINT8(2, f.mode);
    TEST_ASSERT_EQUAL_UINT16(14, f.satellites());
    ASSERT_DOUBLE_NEAR(1e-7, 31.2221775, f.latDeg);
    ASSERT_DOUBLE_NEAR(1e-7, 121.3543759, f.lonDeg);
    TEST_ASSERT_EQUAL_INT64(1510564758000LL, f.utcMs);
    TEST_ASSERT_TRUE(f.hasHdop);
    TEST_ASSERT_FLOAT_WITHIN(1e-5f, 0.8f, f.hdop);
    TEST_ASSERT_FLOAT_WITHIN(1e-4f, 32.9f, f.altM);
}

void test_G02_parse_west_and_speed_in_kmh() {
    GnssFix f;
    TEST_ASSERT_EQUAL(ParseResult::OK, parseCgnssinfo(LISBOA, &f));
    ASSERT_DOUBLE_NEAR(1e-7, 38.7102166667, f.latDeg);
    ASSERT_DOUBLE_NEAR(1e-7, -9.1394833333, f.lonDeg);
    TEST_ASSERT_EQUAL_INT64(1794737700000LL, f.utcMs);
    TEST_ASSERT_FLOAT_WITHIN(1e-3f, 12.5f * 1.852f, f.speedKmh);
    TEST_ASSERT_FLOAT_WITHIN(1e-4f, 180.0f, f.courseDeg);
    TEST_ASSERT_EQUAL_UINT16(18, f.satellites());
}

void test_G03_parse_17_fields_with_galileo() {
    GnssFix f;
    TEST_ASSERT_EQUAL(ParseResult::OK, parseCgnssinfo(LISBOA_17, &f));
    TEST_ASSERT_EQUAL_UINT8(4, f.svFields);
    TEST_ASSERT_EQUAL_UINT16(21, f.satellites());
    ASSERT_DOUBLE_NEAR(1e-7, -9.1394833333, f.lonDeg);
}

void test_G04_no_fix_and_not_cgnssinfo() {
    GnssFix f;
    TEST_ASSERT_EQUAL(ParseResult::NO_FIX, parseCgnssinfo(NO_FIX, &f));
    TEST_ASSERT_EQUAL(ParseResult::NO_FIX, parseCgnssinfo("+CGNSSINFO: 2,03,00,00,,,,,,,,,,,,", &f));   // satélites sem posição
    TEST_ASSERT_EQUAL(ParseResult::NOT_CGNSSINFO, parseCgnssinfo("+CGPSINFO: ,,,,,,,,", &f));
    TEST_ASSERT_EQUAL(ParseResult::NOT_CGNSSINFO, parseCgnssinfo(nullptr, &f));
}

void test_G05_parse_rejects_malformed() {
    GnssFix f;
    const char* bad[] = {
        "+CGNSSINFO: 3,08,06,04,3860.000000,N,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,0.9,1.2",  // minutos = 60
        "+CGNSSINFO: 3,08,06,04,3842.613000,X,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,0.9,1.2",  // hemisfério
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,18100.000000,E,151126,101500.0,85.2,12.5,180.0,1.5,0.9,1.2",  // > 180°
        "+CGNSSINFO: 3,08,06,04,9100.000000,N,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,0.9,1.2",  // > 90°
        "+CGNSSINFO: 3,08,06,04,38a2.613000,N,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,0.9,1.2",  // letra
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,310226,101500.0,85.2,12.5,180.0,1.5,0.9,1.2",  // 31 de fevereiro
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,151326,101500.0,85.2,12.5,180.0,1.5,0.9,1.2",  // mês 13
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,151126,246000.0,85.2,12.5,180.0,1.5,0.9,1.2",  // 24 h
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,0.9",      // 15 campos
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,151126,101500.0,85.2,-1.0,180.0,1.5,0.9,1.2",  // velocidade negativa
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,0.9,1.2,7,8", // 18 campos
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,151126,101500.0,8.5.2,12.5,180.0,1.5,0.9,1.2", // dois pontos
        "+CGNSSINFO: 3,08,06,04,3842.613000,N,00908.369000,W,151126,101500.0,85.2,12.5,180.0,1.5,1e1,1.2",  // notação científica
    };
    for (const char* b : bad) {
        TEST_ASSERT_EQUAL_MESSAGE(ParseResult::MALFORMED, parseCgnssinfo(b, &f), b);
    }
}

void test_G06_leap_day_and_southern_hemisphere() {
    GnssFix f;
    TEST_ASSERT_EQUAL(ParseResult::OK,
        parseCgnssinfo("+CGNSSINFO: 3,08,00,00,2254.000000,S,04312.000000,W,290228,000000.0,,,,,1.0,", &f));
    TEST_ASSERT_EQUAL_INT64(1835395200000LL, f.utcMs);
    ASSERT_DOUBLE_NEAR(1e-9, -22.9, f.latDeg);
    ASSERT_DOUBLE_NEAR(1e-9, -43.2, f.lonDeg);
    TEST_ASSERT_FALSE(f.hasSpeed);
    TEST_ASSERT_EQUAL(ParseResult::MALFORMED,
        parseCgnssinfo("+CGNSSINFO: 3,08,00,00,2254.000000,S,04312.000000,W,290227,000000.0,,,,,1.0,", &f));   // 2027 não é bissexto
}

// ── Qualidade ────────────────────────────────────────────────────────────────
static GnssFix goodFix(double lat = 38.71, double lon = -9.14) {
    GnssFix f;
    TEST_ASSERT_EQUAL(ParseResult::OK, parseCgnssinfo(LISBOA, &f));
    f.latDeg = lat; f.lonDeg = lon;
    return f;
}

void test_G07_quality_rules() {
    QualityPolicy p;
    GnssFix f = goodFix();
    TEST_ASSERT_EQUAL(Quality::GOOD, assess(f, p));
    GnssFix m; TEST_ASSERT_EQUAL(ParseResult::OK, parseCgnssinfo(MANUAL_EX, &m));
    TEST_ASSERT_EQUAL(Quality::BAD_TIME, assess(m, p));                       // relógio de 2017
    GnssFix x = f; x.mode = 1;                 TEST_ASSERT_EQUAL(Quality::LOW_MODE, assess(x, p));
    x = f; x.svCount[0] = 1; x.svCount[1] = 1; x.svCount[2] = 1;             TEST_ASSERT_EQUAL(Quality::LOW_SATS, assess(x, p));
    x = f; x.hasHdop = false;                  TEST_ASSERT_EQUAL(Quality::NO_HDOP, assess(x, p));
    x = f; x.hdop = 6.0f;                      TEST_ASSERT_EQUAL(Quality::HIGH_HDOP, assess(x, p));
    x = f; x.speedKmh = 370.0f;                TEST_ASSERT_EQUAL(Quality::IMPLAUSIBLE_SPEED, assess(x, p));
    TEST_ASSERT_FLOAT_WITHIN(1e-4f, 4.5f, estimatedAccuracyM(f));             // HDOP 0.9 × 5 m
}

// ── Acompanhamento ───────────────────────────────────────────────────────────
// 1 grau de latitude ≈ 111 195 m: 0.0003° ≈ 33 m; 0.00005° ≈ 5.6 m
void test_G08_first_fix_no_event_then_lost_after_30s() {
    Tracker t;
    GnssFix f = goodFix();
    TrackerOutput o = t.update(1000, &f);
    TEST_ASSERT_TRUE(o.accepted); TEST_ASSERT_TRUE(o.record);
    TEST_ASSERT_EQUAL(GnssEvent::NONE, o.event);
    TEST_ASSERT_EQUAL(GnssState::OK, t.state());
    o = t.update(30999, nullptr);  TEST_ASSERT_EQUAL(GnssEvent::NONE, o.event);   // 29,999 s sem posição
    o = t.update(31000, nullptr);  TEST_ASSERT_EQUAL(GnssEvent::LOST, o.event);   // 30 s
    o = t.update(60000, nullptr);  TEST_ASSERT_EQUAL(GnssEvent::NONE, o.event);   // só uma vez
    TEST_ASSERT_EQUAL(GnssState::LOST, t.state());
}

void test_G09_never_acquired_is_lost_after_30s() {
    Tracker t;
    TrackerOutput o = t.update(5000, nullptr);
    TEST_ASSERT_EQUAL(GnssState::ACQUIRING, t.state());
    o = t.update(35000, nullptr);
    TEST_ASSERT_EQUAL(GnssEvent::LOST, o.event);
    char buf[200];
    TEST_ASSERT_TRUE(formatEventMetadata(t, Quality::NO_FIX, buf, sizeof(buf)) > 0);
    TEST_ASSERT_EQUAL_STRING("{\"quality\":\"NO_FIX\",\"lastFix\":null}", buf);
}

void test_G10_recovery_needs_3_good_in_a_row() {
    Tracker t;
    t.update(0, nullptr);
    TEST_ASSERT_EQUAL(GnssEvent::LOST, t.update(30000, nullptr).event);
    GnssFix f = goodFix(), bad = f; bad.hdop = 9.0f;
    TEST_ASSERT_EQUAL(GnssEvent::NONE, t.update(31000, &f).event);
    TEST_ASSERT_EQUAL(GnssEvent::NONE, t.update(32000, &f).event);
    TEST_ASSERT_EQUAL(GnssEvent::NONE, t.update(33000, &bad).event);   // interrompe a sequência
    TEST_ASSERT_EQUAL(GnssEvent::NONE, t.update(34000, &f).event);
    TEST_ASSERT_EQUAL(GnssEvent::NONE, t.update(35000, &f).event);
    TEST_ASSERT_EQUAL(GnssEvent::RECOVERED, t.update(36000, &f).event);
    TEST_ASSERT_EQUAL(GnssState::OK, t.state());
}

void test_G11_record_by_time_and_distance() {
    Tracker t;
    GnssFix a = goodFix(38.71, -9.14);
    TEST_ASSERT_TRUE(t.update(0, &a).record);
    GnssFix moved33 = goodFix(38.7103, -9.14), moved5 = goodFix(38.71005, -9.14);
    TEST_ASSERT_FALSE(t.update(5000, &moved33).record);     // < 10 s
    TEST_ASSERT_FALSE(t.update(12000, &moved5).record);     // 10 s mas só ~5,6 m
    TEST_ASSERT_TRUE(t.update(13000, &moved33).record);     // ~33 m
    TEST_ASSERT_FALSE(t.update(200000, &moved33).record);   // parado, < 5 min
    TEST_ASSERT_TRUE(t.update(313000, &moved33).record);    // 5 min sem gravar
}

void test_G12_impossible_jump_rejected() {
    Tracker t;
    GnssFix a = goodFix(38.71, -9.14), far = goodFix(38.80, -9.14);   // ~10 km
    t.update(0, &a);
    TrackerOutput o = t.update(1000, &far);                          // 10 km em 1 s
    TEST_ASSERT_TRUE(o.jumpRejected); TEST_ASSERT_FALSE(o.accepted); TEST_ASSERT_FALSE(o.record);
    ASSERT_DOUBLE_NEAR(1e-9, 38.71, t.lastGood().latDeg);      // a última posição boa não mudou
    o = t.update(200000, &far);                                       // 10 km em 200 s (180 km/h): aceite
    TEST_ASSERT_TRUE(o.accepted);
}

void test_G13_millis_wraparound() {
    Tracker t;
    GnssFix f = goodFix();
    const uint32_t base = 0xFFFFFFFFu - 10000u;
    t.update(base, &f);
    TEST_ASSERT_EQUAL(GnssEvent::NONE, t.update(base + 20000u, nullptr).event);   // já deu a volta: 20 s
    TEST_ASSERT_EQUAL(GnssEvent::LOST, t.update(base + 30000u, nullptr).event);   // 30 s
}

void test_G14_metadata_with_last_fix_and_small_buffer() {
    Tracker t;
    GnssFix f = goodFix(38.7102167, -9.1394833);
    t.update(0, &f);
    char buf[256];
    size_t n = formatEventMetadata(t, Quality::HIGH_HDOP, buf, sizeof(buf));
    TEST_ASSERT_TRUE(n > 0);
    TEST_ASSERT_NOT_NULL(strstr(buf, "\"latitude\":38.7102167"));
    TEST_ASSERT_NOT_NULL(strstr(buf, "\"longitude\":-9.1394833"));
    TEST_ASSERT_NOT_NULL(strstr(buf, "\"quality\":\"HIGH_HDOP\""));
    TEST_ASSERT_NOT_NULL(strstr(buf, "\"satellites\":18"));
    char small[20];
    TEST_ASSERT_EQUAL_UINT(0, formatEventMetadata(t, Quality::GOOD, small, sizeof(small)));
    TEST_ASSERT_EQUAL_STRING("", small);
}

// ── Modem simulado ───────────────────────────────────────────────────────────
class FakePort : public IAtPort {
public:
    std::map<std::string, std::vector<std::string>> script;
    std::vector<std::string> written;
    std::deque<std::string> pending;
    uint32_t clock = 0;
    void writeLine(const char* l) override {
        written.push_back(l);
        auto it = script.find(l);
        if (it != script.end()) for (auto& s : it->second) pending.push_back(s);
    }
    bool readLine(char* buf, size_t len, uint32_t timeoutMs) override {
        if (pending.empty()) { clock += timeoutMs; return false; }
        std::string s = pending.front(); pending.pop_front();
        clock += 5;
        strncpy(buf, s.c_str(), len - 1); buf[len - 1] = '\0';
        return true;
    }
    uint32_t nowMs() override { return clock; }
};

void test_G15_start_standalone_and_already_on() {
    FakePort p; GnssModem m(p);
    p.script["AT+CGPS=1,1"] = {"AT+CGPS=1,1", "", "OK"};
    TEST_ASSERT_EQUAL(AtResult::OK, m.start());
    FakePort p2; GnssModem m2(p2);
    p2.script["AT+CGPS=1,1"] = {"ERROR"};
    p2.script["AT+CGPS?"] = {"+CGPS: 1,1", "OK"};
    TEST_ASSERT_EQUAL(AtResult::OK, m2.start());
    FakePort p3; GnssModem m3(p3);
    p3.script["AT+CGPS=1,1"] = {"ERROR"};
    p3.script["AT+CGPS?"] = {"+CGPS: 1,2", "OK"};                    // ligado em modo assistido: recusado
    TEST_ASSERT_EQUAL(AtResult::ERROR, m3.start());
}

void test_G16_forbidden_commands_never_sent() {
    FakePort p; GnssModem m(p);
    const char* forbidden[] = { "AT+CLBS=1,1", "at+clbs=4", "AT + CLBS = 1", "AT+CLBSCFG=0,3", "AT+CASSISTLOC=1",
                                "AT+CGPSURL=\"supl.google.com:7276\"", "AT+CGPSSSL=1", "AT+CGPSMSB", "AT+CGPSMSA",
                                "AT+CGPSXD=0", "AT+CGPSXDAUTO=1", "AT+CGPSXE=1", "AT+CGPS=1,2", "AT+CGPS=1,3", "AT+CGPS=1" };
    for (const char* c : forbidden) {
        TEST_ASSERT_EQUAL_MESSAGE(AtResult::REFUSED, m.command(c, nullptr, nullptr, 0, 1000), c);
    }
    TEST_ASSERT_EQUAL_UINT(0, (unsigned)p.written.size());            // nada saiu para o módulo
    TEST_ASSERT_FALSE(isForbiddenCommand("AT+CGPSXE=0"));
    TEST_ASSERT_FALSE(isForbiddenCommand("AT+CGNSSINFO"));
    TEST_ASSERT_FALSE(isForbiddenCommand("AT+CGPS=0"));
    TEST_ASSERT_FALSE(isForbiddenCommand("AT+CGPS=1,1"));
}

void test_G17_query_ok_no_fix_errors_timeout() {
    FakePort p; GnssModem m(p);
    GnssFix f; ParseResult pr;
    p.script["AT+CGNSSINFO"] = {"AT+CGNSSINFO", "", LISBOA, "", "OK"};
    TEST_ASSERT_EQUAL(AtResult::OK, m.query(&f, &pr));
    TEST_ASSERT_EQUAL(ParseResult::OK, pr);
    ASSERT_DOUBLE_NEAR(1e-7, 38.7102166667, f.latDeg);
    p.script["AT+CGNSSINFO"] = {NO_FIX, "OK"};
    TEST_ASSERT_EQUAL(AtResult::OK, m.query(&f, &pr));
    TEST_ASSERT_EQUAL(ParseResult::NO_FIX, pr);
    p.script["AT+CGNSSINFO"] = {"+CME ERROR: 3"};
    TEST_ASSERT_EQUAL(AtResult::ERROR, m.query(&f, &pr));
    p.script["AT+CGNSSINFO"] = {};
    const uint32_t before = p.clock;
    TEST_ASSERT_EQUAL(AtResult::TIMEOUT, m.query(&f, &pr));
    TEST_ASSERT_TRUE(p.clock - before >= 2000);
    p.script["AT+CGNSSINFO"] = {"OK"};                                // OK sem a linha da posição
    TEST_ASSERT_EQUAL(AtResult::OK, m.query(&f, &pr));
    TEST_ASSERT_EQUAL(ParseResult::MALFORMED, pr);
    p.script["AT+CGNSSINFO"] = {std::string("+CGNSSINFO: ") + std::string(200, '1'), "OK"};
    TEST_ASSERT_EQUAL(AtResult::OVERFLOW, m.query(&f, &pr));
}

void run_gnss_tests() {
    RUN_TEST(test_G01_parse_manual_example);
    RUN_TEST(test_G02_parse_west_and_speed_in_kmh);
    RUN_TEST(test_G03_parse_17_fields_with_galileo);
    RUN_TEST(test_G04_no_fix_and_not_cgnssinfo);
    RUN_TEST(test_G05_parse_rejects_malformed);
    RUN_TEST(test_G06_leap_day_and_southern_hemisphere);
    RUN_TEST(test_G07_quality_rules);
    RUN_TEST(test_G08_first_fix_no_event_then_lost_after_30s);
    RUN_TEST(test_G09_never_acquired_is_lost_after_30s);
    RUN_TEST(test_G10_recovery_needs_3_good_in_a_row);
    RUN_TEST(test_G11_record_by_time_and_distance);
    RUN_TEST(test_G12_impossible_jump_rejected);
    RUN_TEST(test_G13_millis_wraparound);
    RUN_TEST(test_G14_metadata_with_last_fix_and_small_buffer);
    RUN_TEST(test_G15_start_standalone_and_already_on);
    RUN_TEST(test_G16_forbidden_commands_never_sent);
    RUN_TEST(test_G17_query_ok_no_fix_errors_timeout);
}

#endif
