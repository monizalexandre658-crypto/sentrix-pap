// SentriX — testes nativos do CAN só de escuta (lib/sxsense/sxs_can). Executados a partir do main() de
// test_blackbox.cpp.

#ifdef NATIVE_TEST

#include <unity.h>
#include <string.h>
#include <ArduinoJson.h>
#include <sxs_can.h>

using namespace sxs;

static CanFrame std11(uint32_t id, std::initializer_list<uint8_t> bytes) {
    CanFrame f; f.id = id; f.extended = false; f.dlc = 0;
    for (uint8_t b : bytes) if (f.dlc < 8) f.data[f.dlc++] = b;
    return f;
}
static CanFrame ext29(uint32_t id, std::initializer_list<uint8_t> bytes) {
    CanFrame f = std11(id, bytes); f.extended = true; return f;
}

void test_C01_recognises_diagnostic_requests() {
    TEST_ASSERT_EQUAL_INT(0x01, diagRequestService(std11(0x7DF, {0x02, 0x01, 0x0C})));          // OBD-II: RPM
    TEST_ASSERT_EQUAL_INT(0x27, diagRequestService(std11(0x7E0, {0x02, 0x27, 0x01})));          // acesso de segurança
    TEST_ASSERT_EQUAL_INT(0x10, diagRequestService(std11(0x7E7, {0x02, 0x10, 0x03})));
    TEST_ASSERT_EQUAL_INT(0x2E, diagRequestService(std11(0x7E1, {0x10, 0x0B, 0x2E, 0xF1, 0x90, 1, 2, 3})));  // 1.ª trama
    TEST_ASSERT_EQUAL_INT(0x31, diagRequestService(ext29(0x18DA10F1, {0x04, 0x31, 0x01, 0xFF, 0x00})));
    TEST_ASSERT_EQUAL_INT(0x01, diagRequestService(ext29(0x18DB33F1, {0x02, 0x01, 0x00})));
    TEST_ASSERT_EQUAL_INT(0x03, diagRequestSubfunction(std11(0x7E7, {0x02, 0x10, 0x03})));
    TEST_ASSERT_EQUAL_INT(-1, diagRequestSubfunction(std11(0x7E0, {0x01, 0x11})));
}

void test_C02_ignores_non_requests() {
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(std11(0x7E8, {0x03, 0x41, 0x0C, 0x1A})));      // resposta da centralina
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(std11(0x123, {0x02, 0x27, 0x01})));            // tráfego normal do carro
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(std11(0x7E0, {0x21, 0x27, 0x01})));            // trama de continuação
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(std11(0x7E0, {0x30, 0x00, 0x00})));            // controlo de fluxo
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(std11(0x7E0, {0x00, 0x27})));                  // comprimento 0
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(std11(0x7E0, {0x02})));                        // curta
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(ext29(0x18DA10F2, {0x02, 0x27, 0x01})));       // não é o testador F1
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(ext29(0x7DF, {0x02, 0x27, 0x01})));            // 29 bits com id de 11
    TEST_ASSERT_EQUAL_INT(-1, diagRequestService(std11(0x7E8 + 0, {0x02, 0x10, 0x03})));
}

void test_C03_service_classification() {
    for (int s = 0x01; s <= 0x0A; ++s) TEST_ASSERT_FALSE(isSensitiveService(s, -1));         // leituras OBD-II
    TEST_ASSERT_FALSE(isSensitiveService(0x22, 0xF1));                                         // ler dados (UDS)
    TEST_ASSERT_FALSE(isSensitiveService(0x3E, 0x00));                                         // tester present
    TEST_ASSERT_FALSE(isSensitiveService(0x10, 0x01));                                         // sessão normal
    TEST_ASSERT_FALSE(isSensitiveService(0x10, 0x81));                                         // normal, sem resposta
    TEST_ASSERT_FALSE(isSensitiveService(0x10, -1));
    TEST_ASSERT_TRUE(isSensitiveService(0x10, 0x03));                                          // sessão estendida
    TEST_ASSERT_TRUE(isSensitiveService(0x10, 0x02));                                          // programação
    const int sensitive[] = {0x11, 0x14, 0x27, 0x28, 0x2E, 0x2F, 0x31, 0x34, 0x35, 0x36, 0x37, 0x3D, 0x85};
    for (int s : sensitive) TEST_ASSERT_TRUE(isSensitiveService(s, 0x01));
    const int high[] = {0x27, 0x2E, 0x31, 0x34, 0x35, 0x36, 0x37, 0x3D};
    for (int s : high) TEST_ASSERT_TRUE(isHighRiskService(s));
    const int notHigh[] = {0x10, 0x11, 0x14, 0x28, 0x2F, 0x85, 0x22};
    for (int s : notHigh) TEST_ASSERT_FALSE(isHighRiskService(s));
}

void test_C04_obd_dongle_reads_never_start_a_session() {
    ObdSessionDetector d;
    for (uint32_t t = 0; t < 600000; t += 200) {
        TEST_ASSERT_EQUAL_INT((int)ObdEvent::NONE, (int)d.onFrame(t, std11(0x7DF, {0x02, 0x01, 0x0D})).event);
        TEST_ASSERT_EQUAL_INT((int)ObdEvent::NONE, (int)d.tick(t).event);
    }
    TEST_ASSERT_FALSE(d.inSession());
    TEST_ASSERT_EQUAL_UINT32(3000, d.ignoredReadRequests());
}

void test_C05_key_programming_session_started_then_escalated_then_ended() {
    ObdSessionDetector d;
    ObdOutput o = d.onFrame(1000, std11(0x7E0, {0x02, 0x10, 0x03}));        // sessão estendida
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::STARTED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)ObdLevel::SENSITIVE, (int)o.level);
    o = d.onFrame(1500, std11(0x7E0, {0x02, 0x10, 0x03}));
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::NONE, (int)o.event);
    o = d.onFrame(2000, std11(0x7E0, {0x02, 0x27, 0x01}));                  // pede a semente: acesso de segurança
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::ESCALATED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)ObdLevel::HIGH_RISK, (int)o.level);
    TEST_ASSERT_EQUAL_UINT8(2, o.serviceCount);
    TEST_ASSERT_EQUAL_UINT8(0x10, o.services[0]);
    TEST_ASSERT_EQUAL_UINT8(0x27, o.services[1]);
    o = d.onFrame(2500, std11(0x7E0, {0x06, 0x27, 0x02, 1, 2, 3, 4}));      // envia a chave: não repete o evento
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::NONE, (int)o.event);
    o = d.onFrame(3000, std11(0x7E0, {0x04, 0x31, 0x01, 0x02, 0x03}));      // rotina
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::NONE, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::NONE, (int)d.tick(3000 + 29999).event);
    o = d.tick(3000 + 30000);
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::ENDED, (int)o.event);
    TEST_ASSERT_EQUAL_UINT32(2000, o.durationMs);
    TEST_ASSERT_EQUAL_UINT32(5, o.frames);
    TEST_ASSERT_EQUAL_UINT8(3, o.serviceCount);
    TEST_ASSERT_FALSE(d.inSession());
    // Nova sessão depois do fim começa do zero.
    o = d.onFrame(100000, std11(0x7E0, {0x02, 0x14, 0xFF}));
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::STARTED, (int)o.event);
    TEST_ASSERT_EQUAL_UINT8(1, o.serviceCount);
}

void test_C06_high_risk_from_the_start() {
    ObdSessionDetector d;
    ObdOutput o = d.onFrame(10, ext29(0x18DA10F1, {0x02, 0x27, 0x05}));
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::STARTED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)ObdLevel::HIGH_RISK, (int)o.level);
    o = d.onFrame(20, std11(0x7E0, {0x02, 0x10, 0x03}));                    // um nível abaixo não "desce"
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::NONE, (int)o.event);
}

void test_C07_reads_between_sensitive_requests_do_not_keep_session_alive() {
    ObdSessionDetector d;
    d.onFrame(0, std11(0x7E0, {0x02, 0x10, 0x03}));
    for (uint32_t t = 1000; t < 40000; t += 1000) d.onFrame(t, std11(0x7DF, {0x02, 0x01, 0x0C}));
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::ENDED, (int)d.tick(30000).event);
}

void test_C08_bitrate_probe() {
    BitrateProbe p;
    p.begin(0);
    TEST_ASSERT_EQUAL_UINT32(500000, p.bitrate());
    for (int i = 0; i < 50; ++i) p.onBusError();                             // velocidade errada: só erros
    TEST_ASSERT_FALSE(p.tick(2999));
    TEST_ASSERT_TRUE(p.tick(3000));
    TEST_ASSERT_EQUAL_UINT32(250000, p.bitrate());
    TEST_ASSERT_TRUE(p.tick(6000));                                          // silêncio (carro a dormir)
    TEST_ASSERT_EQUAL_UINT32(125000, p.bitrate());
    for (int i = 0; i < 100; ++i) p.onFrame();
    for (int i = 0; i < 20; ++i) p.onBusError();                             // 20% de erros: não
    TEST_ASSERT_TRUE(p.tick(9000));
    TEST_ASSERT_EQUAL_UINT32(1000000, p.bitrate());
    TEST_ASSERT_TRUE(p.tick(12000));
    TEST_ASSERT_EQUAL_UINT32(500000, p.bitrate());                           // volta ao início
    for (int i = 0; i < 200; ++i) p.onFrame();
    for (int i = 0; i < 5; ++i) p.onBusError();
    TEST_ASSERT_FALSE(p.tick(15000));
    TEST_ASSERT_TRUE(p.locked());
    TEST_ASSERT_FALSE(p.tick(99000));                                        // fixada: não muda mais
    TEST_ASSERT_EQUAL_UINT32(500000, p.bitrate());
}

void test_C09_metadata_json() {
    ObdSessionDetector d;
    d.onFrame(0, std11(0x7E0, {0x02, 0x10, 0x03}));
    const ObdOutput o = d.onFrame(500, std11(0x7E0, {0x02, 0x27, 0x01}));
    char buf[160];
    TEST_ASSERT_TRUE(buildObdMetadata(o, 0, buf, sizeof(buf)) > 0);
    JsonDocument j;
    TEST_ASSERT_FALSE(deserializeJson(j, buf));
    TEST_ASSERT_EQUAL_STRING("HIGH_RISK", j["level"].as<const char*>());
    TEST_ASSERT_EQUAL_INT(2, j["services"].size());
    TEST_ASSERT_EQUAL_STRING("0x10", j["services"][0].as<const char*>());
    TEST_ASSERT_EQUAL_STRING("0x27", j["services"][1].as<const char*>());
    TEST_ASSERT_EQUAL_INT(2, j["frames"].as<int>());
    TEST_ASSERT_FALSE(j["ignition"].as<bool>());
    TEST_ASSERT_TRUE(j["ignition"].is<bool>());
    TEST_ASSERT_FALSE(j["durationSec"].is<int>());
    // Ignição desconhecida (-1) fica de fora; buffer pequeno → 0; sem evento → 0.
    TEST_ASSERT_TRUE(buildObdMetadata(o, -1, buf, sizeof(buf)) > 0);
    JsonDocument k;
    TEST_ASSERT_FALSE(deserializeJson(k, buf));
    TEST_ASSERT_FALSE(k["ignition"].is<bool>());
    char small[20];
    TEST_ASSERT_EQUAL_size_t(0, buildObdMetadata(o, 1, small, sizeof(small)));
    TEST_ASSERT_EQUAL_CHAR('\0', small[0]);
    TEST_ASSERT_EQUAL_size_t(0, buildObdMetadata(ObdOutput(), 1, buf, sizeof(buf)));
}

void test_C10_millis_wraparound() {
    ObdSessionDetector d;
    const uint32_t t0 = 0xFFFFFFFFUL - 10000UL;
    d.onFrame(t0, std11(0x7E0, {0x02, 0x27, 0x01}));
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::NONE, (int)d.tick(t0 + 20000).event);   // já deu a volta, 20 s
    TEST_ASSERT_EQUAL_INT((int)ObdEvent::ENDED, (int)d.tick(t0 + 30000).event);
}

void test_C11_append_mode_alert() {
    char a[96] = "{\"source\":\"VOLTAGE\",\"supplyMv\":12600}";
    TEST_ASSERT_TRUE(appendModeAlert(a, sizeof(a), "PROTECTED", true));
    TEST_ASSERT_EQUAL_STRING("{\"source\":\"VOLTAGE\",\"supplyMv\":12600,\"mode\":\"PROTECTED\",\"alert\":true}", a);
    char e[40] = "{}";
    TEST_ASSERT_TRUE(appendModeAlert(e, sizeof(e), "WORKSHOP", false));
    TEST_ASSERT_EQUAL_STRING("{\"mode\":\"WORKSHOP\",\"alert\":false}", e);
    char tight[40] = "{\"supplyMv\":12600}";                       // não cabe: fica igual
    TEST_ASSERT_FALSE(appendModeAlert(tight, sizeof(tight), "LONG_ABSENCE", true));
    TEST_ASSERT_EQUAL_STRING("{\"supplyMv\":12600}", tight);
    char bad[40] = "nao e json";
    TEST_ASSERT_FALSE(appendModeAlert(bad, sizeof(bad), "PROTECTED", true));
    char empty[40] = "";
    TEST_ASSERT_FALSE(appendModeAlert(empty, sizeof(empty), "PROTECTED", true));
    char inj[64] = "{}";
    TEST_ASSERT_FALSE(appendModeAlert(inj, sizeof(inj), "X\",\"alert\":false", true));  // modo com aspas: recusado
    TEST_ASSERT_EQUAL_STRING("{}", inj);
}

void run_can_tests() {
    RUN_TEST(test_C01_recognises_diagnostic_requests);
    RUN_TEST(test_C02_ignores_non_requests);
    RUN_TEST(test_C03_service_classification);
    RUN_TEST(test_C04_obd_dongle_reads_never_start_a_session);
    RUN_TEST(test_C05_key_programming_session_started_then_escalated_then_ended);
    RUN_TEST(test_C06_high_risk_from_the_start);
    RUN_TEST(test_C07_reads_between_sensitive_requests_do_not_keep_session_alive);
    RUN_TEST(test_C08_bitrate_probe);
    RUN_TEST(test_C09_metadata_json);
    RUN_TEST(test_C10_millis_wraparound);
    RUN_TEST(test_C11_append_mode_alert);
}

#endif
