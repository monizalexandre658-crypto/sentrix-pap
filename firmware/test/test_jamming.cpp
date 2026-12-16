// SentriX — testes nativos da deteção de bloqueio de sinal (lib/sxnet/sxn_jamming). Executados a partir do
// main() de test_blackbox.cpp. Amostras da rede a cada 10 s, como no dispositivo.

#ifdef NATIVE_TEST

#include <unity.h>
#include <string.h>
#include <ArduinoJson.h>
#include <sxn_jamming.h>

using namespace sxn;

static const uint32_t S = 1000UL;
static const uint32_t STEP = 10 * S;

static CellSample goodCell() {
    CellSample c; c.registered = 1; c.rssiDbm10 = -650; c.rsrpDbm10 = -900; c.rsrqDb10 = -90; c.sinrDb10 = 150; c.csq = 22;
    return c;
}
static CellSample jammedCell() {   // potência alta, qualidade péssima
    CellSample c; c.registered = 1; c.rssiDbm10 = -500; c.rsrpDbm10 = -1100; c.rsrqDb10 = -195; c.sinrDb10 = -80; c.csq = 28;
    return c;
}
static CellSample weakCell() {     // a entrar numa garagem: tudo desce, qualidade ainda aceitável
    CellSample c; c.registered = 1; c.rssiDbm10 = -880; c.rsrpDbm10 = -1020; c.rsrqDb10 = -120; c.sinrDb10 = 20; c.csq = 12;
    return c;
}
static CellSample noService(int csq) { CellSample c; c.registered = 0; c.csq = (int16_t)csq; return c; }
static CellSample modemSilent() { return CellSample(); }

static GnssStatus gnssOk(uint16_t sats = 9) {
    GnssStatus g; g.everGood = true; g.lastGoodAgeMs = 500; g.lastGoodSatellites = sats; g.hasSpeed = true; g.lastGoodSpeedKmh = 0;
    return g;
}
static GnssStatus gnssLost(uint32_t ageMs, uint16_t sats = 9, float speed = 0) {
    GnssStatus g; g.everGood = true; g.lastGoodAgeMs = ageMs; g.lastGoodSatellites = sats; g.hasSpeed = true; g.lastGoodSpeedKmh = speed;
    return g;
}

void test_J01_parse_cpsi_lte() {
    CellSample c;
    TEST_ASSERT_EQUAL_INT(1, parseCpsi("+CPSI: LTE,Online,268-01,0x1A2B,12345678,123,EUTRAN-BAND3,1300,5,5,-94,-850,-545,15", &c));
    TEST_ASSERT_EQUAL_INT(-94, c.rsrqDb10);
    TEST_ASSERT_EQUAL_INT(-850, c.rsrpDbm10);
    TEST_ASSERT_EQUAL_INT(-545, c.rssiDbm10);
    TEST_ASSERT_EQUAL_INT(150, c.sinrDb10);
    CellSample n;
    TEST_ASSERT_EQUAL_INT(1, parseCpsi("+CPSI: LTE,Online,268-03,0x0001,1,1,EUTRAN-BAND20,6300,10,10,-200,-1200,-480,-9", &n));
    TEST_ASSERT_EQUAL_INT(-90, n.sinrDb10);
}

void test_J02_parse_cpsi_other_modes_and_garbage() {
    CellSample c;
    TEST_ASSERT_EQUAL_INT(0, parseCpsi("+CPSI: NO SERVICE,Online", &c));
    TEST_ASSERT_EQUAL_INT(0, parseCpsi("+CPSI: GSM,Online,268-01,0x1234,5678,25 EGSM 900,-70,0,40-40", &c));
    TEST_ASSERT_EQUAL_INT(0, parseCpsi("+CPSI: WCDMA,Online,268-01,0x1234,5678,WCDMA IMT 2000,10737,0,0,21.5,62,33,19", &c));
    TEST_ASSERT_EQUAL_INT(SIG_UNKNOWN, c.rssiDbm10);                       // nada preenchido
    TEST_ASSERT_EQUAL_INT(-1, parseCpsi("+CSQ: 18,99", &c));
    TEST_ASSERT_EQUAL_INT(-1, parseCpsi(nullptr, &c));
    TEST_ASSERT_EQUAL_INT(-1, parseCpsi("+CPSI: LTE,Online,268-01,0x1A2B", &c));                  // truncada
    TEST_ASSERT_EQUAL_INT(-1, parseCpsi("+CPSI: LTE,Online,268-01,0x1A2B,1,1,B3,1300,5,5,-94,abc,-545,15", &c));
    TEST_ASSERT_EQUAL_INT(-1, parseCpsi("+CPSI: LTE,Online,268-01,0x1A2B,1,1,B3,1300,5,5,-94,-850,-545,", &c));
    TEST_ASSERT_EQUAL_INT(-1, parseCpsi("+CPSI: LTE,Online,268-01,0x1A2B,1,1,B3,1300,5,5,-94,-850,120,15", &c)); // RSSI > 0
    TEST_ASSERT_EQUAL_INT(-1, parseCpsi("+CPSI: LTE,Online,268-01,0x1A2B,1,1,B3,1300,5,5,-94,-850,-545,99", &c)); // SINR absurdo
}

void test_J03_csq_to_dbm() {
    TEST_ASSERT_EQUAL_INT(-1130, csqToDbm10(0));
    TEST_ASSERT_EQUAL_INT(-730, csqToDbm10(20));
    TEST_ASSERT_EQUAL_INT(-510, csqToDbm10(31));
    TEST_ASSERT_EQUAL_INT(SIG_UNKNOWN, csqToDbm10(99));
    TEST_ASSERT_EQUAL_INT(SIG_UNKNOWN, csqToDbm10(-1));
}

void test_J04_normal_conditions_never_raise() {
    JamDetector d;
    for (uint32_t t = 0; t < 3600 * S; t += STEP) {
        const JamOutput o = d.update(t, goodCell(), gnssOk());
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);
    }
    TEST_ASSERT_EQUAL_INT((int)JamLevel::NONE, (int)d.level());
}

void test_J05_underground_garage_is_at_most_suspected() {
    JamDetector d;
    uint32_t t = 0;
    for (; t < 60 * S; t += STEP) d.update(t, goodCell(), gnssOk());
    // Entra: o sinal desce, depois a rede cai sem potência (CSQ baixo/99) e o GNSS desaparece.
    d.update(t, weakCell(), gnssLost(1 * S)); t += STEP;
    bool sawLikely = false, started = false;
    for (int i = 0; i < 360; ++i, t += STEP) {    // 1 h parado na garagem
        const JamOutput o = d.update(t, noService(i % 2 ? 99 : 6), gnssLost(t - 60 * S));
        if (o.level == JamLevel::LIKELY) sawLikely = true;
        if (o.event == JamEvent::STARTED) { started = true; TEST_ASSERT_EQUAL_INT((int)JamLevel::SUSPECTED, (int)o.level); }
    }
    TEST_ASSERT_FALSE(sawLikely);
    TEST_ASSERT_TRUE(started);   // perdas bruscas ao mesmo tempo: fica registado como suspeita
}

void test_J06_cell_interference_needs_two_samples() {
    JamDetector d;
    d.update(0, goodCell(), gnssOk());
    JamOutput o = d.update(STEP, jammedCell(), gnssOk());
    TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);
    o = d.update(2 * STEP, goodCell(), gnssOk());               // uma amostra isolada não conta
    o = d.update(3 * STEP, jammedCell(), gnssOk());
    TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);
    o = d.update(4 * STEP, jammedCell(), gnssOk());
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::SUSPECTED, (int)o.level);
    TEST_ASSERT_EQUAL_INT(JAM_CELL_INTERFERENCE, o.indicators);
}

void test_J07_interference_plus_gnss_loss_escalates_to_likely() {
    JamDetector d;
    d.update(0, goodCell(), gnssOk());
    d.update(STEP, jammedCell(), gnssLost(2 * S));
    JamOutput o = d.update(2 * STEP, jammedCell(), gnssLost(5 * S));     // GNSS ainda não confirmado (< 10 s)
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::SUSPECTED, (int)o.level);
    o = d.update(3 * STEP, jammedCell(), gnssLost(15 * S));
    TEST_ASSERT_EQUAL_INT((int)JamEvent::ESCALATED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::LIKELY, (int)o.level);
    TEST_ASSERT_EQUAL_INT(JAM_CELL_INTERFERENCE | JAM_GNSS_ABRUPT_LOSS, o.indicators);
    o = d.update(4 * STEP, jammedCell(), gnssLost(25 * S));
    TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);           // um só evento por subida

    // Os dois já presentes na primeira confirmação: começa logo em LIKELY.
    JamDetector e;
    e.update(0, jammedCell(), gnssLost(20 * S));
    o = e.update(STEP, jammedCell(), gnssLost(30 * S));
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::LIKELY, (int)o.level);
}

void test_J08_interference_kept_when_network_then_drops() {
    JamDetector d;
    d.update(0, jammedCell(), gnssOk());
    d.update(STEP, jammedCell(), gnssOk());
    TEST_ASSERT_TRUE(d.indicators() & JAM_CELL_INTERFERENCE);
    for (int i = 2; i < 40; ++i) {
        const JamOutput o = d.update(i * STEP, noService(99), gnssOk());   // bloqueio total: sem rede nem CSQ
        TEST_ASSERT_TRUE(o.indicators & JAM_CELL_INTERFERENCE);
        TEST_ASSERT_TRUE(o.event != JamEvent::CLEARED);
    }
}

void test_J09_clears_after_two_minutes_with_duration_and_seen_indicators() {
    JamDetector d;
    uint32_t t = 0;
    d.update(t, goodCell(), gnssOk()); t += STEP;
    d.update(t, jammedCell(), gnssLost(20 * S)); t += STEP;
    JamOutput o = d.update(t, jammedCell(), gnssLost(30 * S));
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    const uint32_t startedAt = t; t += STEP;
    for (int i = 0; i < 28; ++i, t += STEP) d.update(t, jammedCell(), gnssLost(40 * S + i * STEP));   // ~5 min
    // Termina: rede limpa e posição de volta.
    o = d.update(t, goodCell(), gnssOk()); t += STEP;
    TEST_ASSERT_TRUE(o.indicators & JAM_CELL_INTERFERENCE);   // 1 amostra limpa ainda não chega
    o = d.update(t, goodCell(), gnssOk());
    TEST_ASSERT_EQUAL_INT(0, o.indicators);
    const uint32_t quietAt = t; t += STEP;
    for (; (uint32_t)(t - quietAt) < 120 * S; t += STEP) {
        o = d.update(t, goodCell(), gnssOk());
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);
    }
    o = d.update(t, goodCell(), gnssOk());
    TEST_ASSERT_EQUAL_INT((int)JamEvent::CLEARED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::LIKELY, (int)o.maxLevel);
    TEST_ASSERT_EQUAL_INT(JAM_CELL_INTERFERENCE | JAM_GNSS_ABRUPT_LOSS, o.indicators);
    TEST_ASSERT_EQUAL_UINT32(quietAt - startedAt, o.durationMs);
    TEST_ASSERT_FALSE(d.inEpisode());
    o = d.update(t + STEP, goodCell(), gnssOk());
    TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);    // não repete
}

void test_J10_relapse_during_quiet_period_restarts_the_wait() {
    JamDetector d;
    uint32_t t = 0;
    d.update(t, jammedCell(), gnssOk()); t += STEP;
    d.update(t, jammedCell(), gnssOk()); t += STEP;               // STARTED
    d.update(t, goodCell(), gnssOk()); t += STEP;
    d.update(t, goodCell(), gnssOk()); t += STEP;                 // calmo a partir daqui
    for (int i = 0; i < 9; ++i, t += STEP) d.update(t, goodCell(), gnssOk());     // 90 s
    d.update(t, jammedCell(), gnssOk()); t += STEP;
    JamOutput o = d.update(t, jammedCell(), gnssOk()); t += STEP;  // volta: o episódio continua
    TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);
    TEST_ASSERT_TRUE(d.inEpisode());
    d.update(t, goodCell(), gnssOk()); t += STEP;
    d.update(t, goodCell(), gnssOk()); const uint32_t quietAt = t; t += STEP;
    bool cleared = false;
    for (; (uint32_t)(t - quietAt) <= 120 * S; t += STEP) {
        o = d.update(t, goodCell(), gnssOk());
        if (o.event == JamEvent::CLEARED) { cleared = true; TEST_ASSERT_TRUE((uint32_t)(t - quietAt) >= 120 * S); }
    }
    TEST_ASSERT_TRUE(cleared);
}

void test_J11_gnss_only_cases() {
    // Poucos satélites antes da perda (declínio lento, rua estreita): não é perda brusca.
    JamDetector a;
    JamOutput o;
    for (int i = 0; i < 60; ++i) {
        o = a.update(i * STEP, goodCell(), gnssLost(i * STEP + 20 * S, 4, 80));
        TEST_ASSERT_EQUAL_INT(0, o.indicators);
    }
    // Perda brusca a 50 km/h com a rede normal: só ao fim de 3 min é suspeita.
    JamDetector b;
    bool startedEarly = false;
    for (uint32_t age = 10 * S; age < 180 * S; age += STEP)
        if (b.update(age, goodCell(), gnssLost(age, 9, 50)).event != JamEvent::NONE) startedEarly = true;
    TEST_ASSERT_FALSE(startedEarly);
    TEST_ASSERT_TRUE(b.indicators() & JAM_GNSS_ABRUPT_LOSS);
    o = b.update(180 * S, goodCell(), gnssLost(180 * S, 9, 50));
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::SUSPECTED, (int)o.level);
    TEST_ASSERT_TRUE(o.indicators & JAM_GNSS_LOST_MOVING);
    // A 10 km/h (manobra numa garagem): nunca.
    JamDetector c;
    for (uint32_t age = 10 * S; age < 3600 * S; age += STEP)
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)c.update(age, goodCell(), gnssLost(age, 9, 10)).event);
    // Sem velocidade conhecida: nunca por GNSS_LOST_MOVING.
    JamDetector e;
    GnssStatus g = gnssLost(600 * S, 9, 90); g.hasSpeed = false;
    TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)e.update(600 * S, goodCell(), g).event);
}

void test_J12_cell_and_gnss_losses_must_coincide() {
    // GNSS perdido há 5 min (garagem); a rede cai agora: perdas não simultâneas → nada.
    JamDetector d;
    uint32_t t = 300 * S;
    d.update(t, goodCell(), gnssLost(290 * S)); t += STEP;
    for (int i = 0; i < 10; ++i, t += STEP)
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)d.update(t, noService(99), gnssLost(t - 10 * S)).event);
    // A rede cai depois de estar fraca: não é perda brusca, mesmo com o GNSS a cair ao mesmo tempo.
    JamDetector w;
    t = 0;
    w.update(t, goodCell(), gnssOk()); t += STEP;
    CellSample veryWeak = weakCell(); veryWeak.rsrpDbm10 = -1150;
    w.update(t, veryWeak, gnssLost(1 * S)); t += STEP;
    for (int i = 0; i < 10; ++i, t += STEP)
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)w.update(t, noService(99), gnssLost(t - 10 * S)).event);
}

void test_J13_silent_modem_samples_change_nothing() {
    JamDetector d;
    d.update(0, jammedCell(), gnssOk());
    d.update(STEP, jammedCell(), gnssOk());
    TEST_ASSERT_TRUE(d.indicators() & JAM_CELL_INTERFERENCE);
    for (int i = 2; i < 60; ++i) d.update(i * STEP, modemSilent(), gnssOk());
    TEST_ASSERT_TRUE(d.indicators() & JAM_CELL_INTERFERENCE);
    TEST_ASSERT_TRUE(d.inEpisode());
    // E uma amostra sem resposta não conta como 2.ª amostra de interferência.
    JamDetector e;
    e.update(0, jammedCell(), gnssOk());
    e.update(STEP, modemSilent(), gnssOk());
    TEST_ASSERT_EQUAL_INT(0, e.indicators());
    // …nem apaga a contagem: interferência, sem resposta, interferência = 2 amostras seguidas.
    JamOutput o = e.update(2 * STEP, jammedCell(), gnssOk());
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    TEST_ASSERT_TRUE(o.indicators & JAM_CELL_INTERFERENCE);
}

void test_J14_metadata_json() {
    JamOutput o; o.event = JamEvent::ESCALATED; o.level = JamLevel::LIKELY;
    o.indicators = JAM_CELL_INTERFERENCE | JAM_GNSS_ABRUPT_LOSS;
    char buf[320];
    size_t n = buildJamMetadata(o, jammedCell(), gnssLost(42 * S), buf, sizeof(buf));
    TEST_ASSERT_TRUE(n > 0);
    TEST_ASSERT_EQUAL_size_t(strlen(buf), n);
    JsonDocument d;
    TEST_ASSERT_FALSE(deserializeJson(d, buf));
    TEST_ASSERT_EQUAL_STRING("LIKELY", d["level"].as<const char*>());
    TEST_ASSERT_EQUAL_INT(2, d["indicators"].size());
    TEST_ASSERT_EQUAL_STRING("CELL_INTERFERENCE", d["indicators"][0].as<const char*>());
    TEST_ASSERT_EQUAL_STRING("GNSS_ABRUPT_LOSS", d["indicators"][1].as<const char*>());
    TEST_ASSERT_TRUE(d["rssiDbm"].as<float>() > -50.1f && d["rssiDbm"].as<float>() < -49.9f);
    TEST_ASSERT_TRUE(d["rsrqDb"].as<float>() > -19.6f && d["rsrqDb"].as<float>() < -19.4f);
    TEST_ASSERT_TRUE(d["sinrDb"].as<float>() > -8.1f && d["sinrDb"].as<float>() < -7.9f);
    TEST_ASSERT_EQUAL_INT(28, d["csq"].as<int>());
    TEST_ASSERT_TRUE(d["registered"].as<bool>());
    TEST_ASSERT_EQUAL_INT(9, d["gnssLastSats"].as<int>());
    TEST_ASSERT_EQUAL_INT(42, d["gnssLostSec"].as<int>());

    // Desconhecidos ficam de fora (não são enviados como 0).
    JamOutput s; s.event = JamEvent::STARTED; s.level = JamLevel::SUSPECTED; s.indicators = JAM_CELL_INTERFERENCE;
    n = buildJamMetadata(s, noService(99), GnssStatus(), buf, sizeof(buf));
    TEST_ASSERT_TRUE(n > 0);
    JsonDocument e;
    TEST_ASSERT_FALSE(deserializeJson(e, buf));
    TEST_ASSERT_FALSE(e["rssiDbm"].is<float>());
    TEST_ASSERT_FALSE(e["csq"].is<int>());
    TEST_ASSERT_FALSE(e["gnssLastSats"].is<int>());
    TEST_ASSERT_FALSE(e["registered"].as<bool>());
    TEST_ASSERT_TRUE(e["registered"].is<bool>());

    JamOutput c; c.event = JamEvent::CLEARED; c.maxLevel = JamLevel::SUSPECTED; c.indicators = JAM_GNSS_LOST_MOVING | JAM_GNSS_ABRUPT_LOSS;
    c.durationMs = 310500;
    n = buildJamMetadata(c, goodCell(), gnssOk(), buf, sizeof(buf));
    JsonDocument f;
    TEST_ASSERT_FALSE(deserializeJson(f, buf));
    TEST_ASSERT_EQUAL_STRING("SUSPECTED", f["maxLevel"].as<const char*>());
    TEST_ASSERT_EQUAL_INT(310, f["durationSec"].as<int>());
    TEST_ASSERT_EQUAL_INT(2, f["indicators"].size());
    TEST_ASSERT_FALSE(f["rssiDbm"].is<float>());   // no fim não se repetem as medidas

    JamOutput none;
    TEST_ASSERT_EQUAL_size_t(0, buildJamMetadata(none, goodCell(), gnssOk(), buf, sizeof(buf)));
    char small[40];
    TEST_ASSERT_EQUAL_size_t(0, buildJamMetadata(o, jammedCell(), gnssLost(42 * S), small, sizeof(small)));
    TEST_ASSERT_EQUAL_CHAR('\0', small[0]);
}

void test_J15_millis_wraparound() {
    JamDetector d;
    uint32_t t = 0xFFFFFFFFUL - 30UL * S;
    d.update(t, jammedCell(), gnssOk()); t += STEP;
    JamOutput o = d.update(t, jammedCell(), gnssOk());
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    const uint32_t startedAt = t; t += STEP;
    d.update(t, goodCell(), gnssOk()); t += STEP;
    d.update(t, goodCell(), gnssOk()); const uint32_t quietAt = t; t += STEP;   // já deu a volta
    bool cleared = false;
    for (int i = 0; i < 20 && !cleared; ++i, t += STEP) {
        o = d.update(t, goodCell(), gnssOk());
        if (o.event == JamEvent::CLEARED) {
            cleared = true;
            TEST_ASSERT_EQUAL_UINT32(quietAt - startedAt, o.durationMs);
            TEST_ASSERT_TRUE((uint32_t)(t - quietAt) >= 120 * S);
        }
    }
    TEST_ASSERT_TRUE(cleared);
}

// ── GNSS perdido com o carro parado ──
// Cenário: o carro está parado há 10 min com boa posição; o GNSS desaparece (bloqueador só de GPS) e a rede
// móvel continua normal. A cada amostra (10 s) a idade da última posição boa cresce.
struct ParkSim {
    JamDetector d;
    uint32_t t = 600 * S;          // já parado há 10 min
    uint32_t lostAt = 0;           // hora da última posição boa
    VehicleContext v;
    uint32_t parkedSince = 0;
    bool parked = true;
    uint16_t sats = 9;
    ParkSim() { v.known = true; }
    JamOutput step(bool gnssGood) {
        if (gnssGood) lostAt = t;
        const bool isParked = !v.ignitionOn && !v.moving;
        if (isParked && !parked) parkedSince = t;
        parked = isParked;
        v.parkedForMs = isParked ? t - parkedSince : 0;
        const GnssStatus g = gnssGood ? gnssOk(sats) : gnssLost(t - lostAt, sats, 0);
        const JamOutput o = d.update(t, goodCell(), g, v);
        t += STEP;
        return o;
    }
};

void test_J16_gps_jammer_while_parked_is_suspected_after_60s() {
    ParkSim s;
    s.step(true);                                               // última posição boa
    for (int i = 0; i < 5; ++i) {                               // 10…50 s sem GNSS
        const JamOutput o = s.step(false);
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);
        TEST_ASSERT_FALSE(o.indicators & JAM_GNSS_LOST_PARKED);
    }
    const JamOutput o = s.step(false);                          // 60 s
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::SUSPECTED, (int)o.level);
    TEST_ASSERT_TRUE(o.indicators & JAM_GNSS_LOST_PARKED);
    TEST_ASSERT_FALSE(o.indicators & JAM_MOVED_WITHOUT_GNSS);
    for (int i = 0; i < 180; ++i) {                             // 30 min parado: continua só SUSPECTED
        const JamOutput r = s.step(false);
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)r.event);
        TEST_ASSERT_EQUAL_INT((int)JamLevel::SUSPECTED, (int)r.level);
    }
}

static void theftAfterParkedLoss(bool byIgnition) {
    ParkSim s;
    s.step(true);
    for (int i = 0; i < 12; ++i) s.step(false);                 // 2 min parado sem GNSS: SUSPECTED
    TEST_ASSERT_EQUAL_INT((int)JamLevel::SUSPECTED, (int)s.d.level());
    if (byIgnition) s.v.ignitionOn = true; else s.v.moving = true;   // liga o carro / começa a rebocar
    for (int i = 0; i < 6; ++i) {                               // 0…50 s: ainda não
        const JamOutput o = s.step(false);
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);
        TEST_ASSERT_TRUE(o.indicators & JAM_GNSS_LOST_PARKED);  // mantém-se depois de deixar de estar parado
    }
    const JamOutput o = s.step(false);                          // 60 s em andamento sem GNSS
    TEST_ASSERT_EQUAL_INT((int)JamEvent::ESCALATED, (int)o.event);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::LIKELY, (int)o.level);
    TEST_ASSERT_TRUE(o.indicators & JAM_MOVED_WITHOUT_GNSS);
    TEST_ASSERT_TRUE(o.indicators & JAM_GNSS_LOST_PARKED);
}

void test_J17_parked_loss_then_driven_away_is_likely() {
    theftAfterParkedLoss(true);
    theftAfterParkedLoss(false);
}

void test_J18_garage_never_gives_parked_loss() {
    // Entra na garagem a andar (ignição ligada), perde o GNSS, estaciona e fica 1 h. Rede fraca mas limpa.
    JamDetector d;
    VehicleContext v; v.known = true; v.ignitionOn = true; v.moving = true;
    uint32_t t = 0;
    d.update(t, goodCell(), gnssOk(), v); const uint32_t lostAt = t; t += STEP;
    for (int i = 0; i < 3; ++i, t += STEP) d.update(t, weakCell(), gnssLost(t - lostAt, 9, 8), v);
    v.ignitionOn = false; v.moving = false;
    const uint32_t parkedSince = t;
    for (int i = 0; i < 360; ++i, t += STEP) {
        v.parkedForMs = t - parkedSince;
        const JamOutput o = d.update(t, weakCell(), gnssLost(t - lostAt, 9, 0), v);
        TEST_ASSERT_FALSE(o.indicators & JAM_GNSS_LOST_PARKED);
        TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)o.event);
    }
    // Volta a sair: liga a ignição e anda 5 min sem GNSS (rampa longa): nunca LIKELY.
    v.ignitionOn = true; v.moving = true; v.parkedForMs = 0;
    for (int i = 0; i < 30; ++i, t += STEP)
        TEST_ASSERT_TRUE(d.update(t, weakCell(), gnssLost(t - lostAt, 9, 0), v).level != JamLevel::LIKELY);
}

void test_J19_parked_only_shortly_before_loss_does_not_count() {
    // Estacionou 60 s antes de o GNSS se perder (exigidos 2 min): não conta, nem mais tarde.
    JamDetector d;
    VehicleContext v; v.known = true;
    uint32_t t = 60 * S;
    v.parkedForMs = t;
    d.update(t, goodCell(), gnssOk(), v); const uint32_t lostAt = t; t += STEP;
    for (int i = 0; i < 100; ++i, t += STEP) {
        v.parkedForMs = t;
        TEST_ASSERT_FALSE(d.update(t, goodCell(), gnssLost(t - lostAt), v).indicators & JAM_GNSS_LOST_PARKED);
    }
    // Com 2 min parado antes da perda já conta (limite incluído).
    JamDetector e;
    t = 120 * S;
    v.parkedForMs = t;
    e.update(t, goodCell(), gnssOk(), v); const uint32_t lost2 = t; t += STEP;
    bool seen = false;
    for (int i = 0; i < 10; ++i, t += STEP) {
        v.parkedForMs = t;
        if (e.update(t, goodCell(), gnssLost(t - lost2), v).indicators & JAM_GNSS_LOST_PARKED) seen = true;
    }
    TEST_ASSERT_TRUE(seen);
}

void test_J20_without_sensors_or_with_few_satellites_nothing_changes() {
    ParkSim a; a.v.known = false;                               // sem sensores: como antes
    a.step(true);
    for (int i = 0; i < 360; ++i) TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)a.step(false).event);
    ParkSim b; b.sats = 4;                                      // poucos satélites (declínio, céu tapado)
    b.step(true);
    for (int i = 0; i < 360; ++i) TEST_ASSERT_EQUAL_INT((int)JamEvent::NONE, (int)b.step(false).event);
    ParkSim c;                                                  // a mexer-se: não está parado
    c.v.moving = true;
    c.step(true);
    for (int i = 0; i < 30; ++i) TEST_ASSERT_FALSE(c.step(false).indicators & JAM_GNSS_LOST_PARKED);
}

// Indicadores ativos agora (no evento CLEARED, o.indicators lista os vistos em todo o episódio).
static uint8_t s_ind(const JamOutput& o) { return o.event == JamEvent::CLEARED ? 0 : o.indicators; }

void test_J21_gnss_back_resets_and_owner_driving_is_not_likely() {
    ParkSim s;
    s.step(true);
    for (int i = 0; i < 12; ++i) s.step(false);
    TEST_ASSERT_TRUE(s.d.indicators() & JAM_GNSS_LOST_PARKED);
    s.step(true);                                               // o GNSS voltou (falha momentânea)
    TEST_ASSERT_FALSE(s.d.indicators() & JAM_GNSS_LOST_PARKED);
    s.v.ignitionOn = true;                                      // o dono liga o carro; o GNSS falha outra vez
    for (int i = 0; i < 30; ++i) {
        const JamOutput o = s.step(false);
        TEST_ASSERT_TRUE(o.level != JamLevel::LIKELY);
        TEST_ASSERT_FALSE(s_ind(o) & JAM_GNSS_LOST_PARKED);
    }
    // Uma posição boa entre duas amostras (nunca vista com idade < 10 s) também conta como nova perda.
    ParkSim r;
    r.step(true);
    for (int i = 0; i < 12; ++i) r.step(false);
    r.v.ignitionOn = true;
    r.step(false);
    r.lostAt = r.t - 15 * S;                                    // houve posição boa há 15 s
    for (int i = 0; i < 30; ++i) {
        const JamOutput o = r.step(false);
        TEST_ASSERT_TRUE(o.level != JamLevel::LIKELY);
        TEST_ASSERT_FALSE(s_ind(o) & JAM_GNSS_LOST_PARKED);
    }
}

void test_J22_parked_metadata_names() {
    JamOutput o; o.event = JamEvent::ESCALATED; o.level = JamLevel::LIKELY;
    o.indicators = JAM_GNSS_ABRUPT_LOSS | JAM_GNSS_LOST_PARKED | JAM_MOVED_WITHOUT_GNSS;
    char buf[384];
    TEST_ASSERT_TRUE(buildJamMetadata(o, goodCell(), gnssLost(130 * S), buf, sizeof(buf)) > 0);
    JsonDocument doc;
    TEST_ASSERT_TRUE(deserializeJson(doc, buf) == DeserializationError::Ok);
    JsonArray a = doc["indicators"].as<JsonArray>();
    TEST_ASSERT_EQUAL_INT(3, (int)a.size());
    TEST_ASSERT_EQUAL_STRING("GNSS_ABRUPT_LOSS", a[0].as<const char*>());
    TEST_ASSERT_EQUAL_STRING("GNSS_LOST_PARKED", a[1].as<const char*>());
    TEST_ASSERT_EQUAL_STRING("MOVED_WITHOUT_GNSS", a[2].as<const char*>());
    // Todos os indicadores e todos os campos cabem no buffer do serviço (384).
    o.indicators = 0x3F;
    TEST_ASSERT_TRUE(buildJamMetadata(o, jammedCell(), gnssLost(3600 * S, 12), buf, sizeof(buf)) > 0);
}

void test_J23_inconsistent_context_is_not_parked() {
    // Defesa: se o serviço de sensores der um tempo parado com a ignição ligada ou o carro a mexer-se
    // (contexto incoerente), não se assume que está parado.
    for (int k = 0; k < 2; ++k) {
        JamDetector d;
        VehicleContext v; v.known = true; v.ignitionOn = (k == 0); v.moving = (k == 1); v.parkedForMs = 3600 * S;
        uint32_t t = 3600 * S;
        d.update(t, goodCell(), gnssOk(), v); const uint32_t lostAt = t; t += STEP;
        for (int i = 0; i < 30; ++i, t += STEP) {
            v.parkedForMs += STEP;
            TEST_ASSERT_FALSE(d.update(t, goodCell(), gnssLost(t - lostAt), v).indicators & JAM_GNSS_LOST_PARKED);
        }
    }
}

// ── Sono profundo e modem sem resposta ──
static SleepCarry parkedCarry(uint32_t parkedMs = 30 * 60 * S, uint16_t sats = 9) {
    VehicleContext v; v.known = true; v.parkedForMs = parkedMs;
    return makeSleepCarry(SleepCarry(), 2000, sats, v, parkedMs);
}

// Acordou (relógio ou acelerómetro) com o carro parado; o GNSS nunca volta a ter posição nesta sessão.
static JamOutput wakeRun(const SleepCarry& c, uint32_t untilMs, bool receiverOk, bool ignitionAfter = false,
                         JamDetector* out = nullptr, uint32_t ignitionAtMs = 0, bool* sawParked = nullptr) {
    JamDetector local;
    JamDetector& d = out ? *out : local;
    JamOutput last;
    for (uint32_t t = 0; t <= untilMs; t += STEP) {
        VehicleContext v; v.known = true;
        const bool ign = ignitionAfter && t >= ignitionAtMs;
        v.ignitionOn = ign;
        v.parkedForMs = ign ? 0 : t;
        GnssStatus g; g.receiverOk = receiverOk;        // sem posição nesta sessão (everGood = false)
        applyWakeCarry(c, t, &g, &v);
        last = d.update(t, goodCell(), g, v);
        if (sawParked && (last.indicators & JAM_GNSS_LOST_PARKED) && last.event != JamEvent::CLEARED) *sawParked = true;
    }
    return last;
}

void test_J24_sleep_carry_contents() {
    const SleepCarry c = parkedCarry();
    TEST_ASSERT_EQUAL_HEX32(SLEEP_CARRY_MAGIC, c.magic);
    TEST_ASSERT_TRUE(c.skyGood);
    TEST_ASSERT_EQUAL_UINT16(9, c.satellites);
    TEST_ASSERT_TRUE(c.parked);
    TEST_ASSERT_EQUAL_UINT32(30 * 60 * S, c.parkedForMs);
    // Posição antiga (≥ 60 s) ou poucos satélites: o céu não é dado como limpo.
    VehicleContext v; v.known = true; v.parkedForMs = 600 * S;
    TEST_ASSERT_FALSE(makeSleepCarry(SleepCarry(), 60000, 9, v, 600 * S).skyGood);
    TEST_ASSERT_FALSE(makeSleepCarry(SleepCarry(), 1000, 5, v, 600 * S).skyGood);
    TEST_ASSERT_FALSE(makeSleepCarry(SleepCarry(), -1, 0, v, 600 * S).skyGood);
    // Sem posição nesta sessão mas parado o tempo todo desde o sono anterior: o céu de antes continua válido
    // e o tempo parado acumula.
    const SleepCarry k = makeSleepCarry(c, -1, 0, v, 600 * S);
    TEST_ASSERT_TRUE(k.skyGood);
    TEST_ASSERT_EQUAL_UINT32(30 * 60 * S + 600 * S, k.parkedForMs);
    // …mas se se mexeu nesta sessão, não.
    VehicleContext m = v; m.parkedForMs = 60 * S;                  // parado só há 1 min de uma sessão de 10
    TEST_ASSERT_FALSE(makeSleepCarry(c, -1, 0, m, 600 * S).skyGood);
    TEST_ASSERT_EQUAL_UINT32(60 * S, makeSleepCarry(c, -1, 0, m, 600 * S).parkedForMs);
    // Sem sensores: não está "parado".
    VehicleContext u; u.known = false;
    TEST_ASSERT_FALSE(makeSleepCarry(SleepCarry(), 1000, 9, u, 600 * S).parked);
    // A andar ao adormecer: não está parado.
    VehicleContext dr; dr.known = true; dr.ignitionOn = true;
    TEST_ASSERT_FALSE(makeSleepCarry(SleepCarry(), 1000, 9, dr, 600 * S).parked);
}

void test_J25_gps_jammer_switched_on_while_asleep() {
    // Bloqueador ligado enquanto dormia: ao acordar o GNSS não volta. 90 s de tolerância + 60 s = SUSPECTED,
    // antes dos 3 min que o dispositivo fica acordado ao arrancar.
    JamDetector d;
    bool early = false;
    for (uint32_t t = 0; t < 150 * S; t += STEP) {
        VehicleContext v; v.known = true; v.parkedForMs = t;
        GnssStatus g; applyWakeCarry(parkedCarry(), t, &g, &v);
        if (d.update(t, goodCell(), g, v).event != JamEvent::NONE) early = true;
    }
    TEST_ASSERT_FALSE(early);
    VehicleContext v; v.known = true; v.parkedForMs = 150 * S;
    GnssStatus g; TEST_ASSERT_TRUE(applyWakeCarry(parkedCarry(), 150 * S, &g, &v));
    const JamOutput o = d.update(150 * S, goodCell(), g, v);
    TEST_ASSERT_EQUAL_INT((int)JamEvent::STARTED, (int)o.event);
    TEST_ASSERT_TRUE(o.indicators & JAM_GNSS_LOST_PARKED);
    TEST_ASSERT_TRUE(150 * S < 180 * S);                          // cabe nos 3 min de arranque (BOOT_GRACE)
    // E se a seguir ligarem o carro: LIKELY 60 s depois.
    const JamOutput l = wakeRun(parkedCarry(), 400 * S, true, true, nullptr, 200 * S);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::LIKELY, (int)l.level);
    TEST_ASSERT_TRUE(l.indicators & JAM_MOVED_WITHOUT_GNSS);
}

void test_J26_wake_carry_not_used_when_it_should_not() {
    bool seen = false;
    // Memória inválida (arranque normal, corte de alimentação) ou céu desconhecido: nada.
    wakeRun(SleepCarry(), 900 * S, true, false, nullptr, 0, &seen);
    TEST_ASSERT_FALSE(seen);
    VehicleContext v; v.known = true; v.parkedForMs = 600 * S;
    wakeRun(makeSleepCarry(SleepCarry(), -1, 0, v, 600 * S), 900 * S, true, false, nullptr, 0, &seen);
    TEST_ASSERT_FALSE(seen);
    // A andar quando adormeceu (não estava parado antes): nada.
    VehicleContext dr; dr.known = true; dr.ignitionOn = true;
    wakeRun(makeSleepCarry(SleepCarry(), 1000, 9, dr, 600 * S), 900 * S, true, false, nullptr, 0, &seen);
    TEST_ASSERT_FALSE(seen);
    // Já houve posição nesta sessão: manda a posição real (applyWakeCarry não mexe).
    GnssStatus g = gnssOk(); VehicleContext w; w.known = true; w.parkedForMs = 500 * S;
    TEST_ASSERT_FALSE(applyWakeCarry(parkedCarry(), 500 * S, &g, &w));
    TEST_ASSERT_EQUAL_UINT32(500, g.lastGoodAgeMs);
    TEST_ASSERT_EQUAL_UINT32(500 * S, w.parkedForMs);
    // Ainda dentro da tolerância de 90 s: não aplica.
    GnssStatus e; VehicleContext x; x.known = true; x.parkedForMs = 80 * S;
    TEST_ASSERT_FALSE(applyWakeCarry(parkedCarry(), 80 * S, &e, &x));
    TEST_ASSERT_FALSE(e.everGood);
    // Acordou e mexeu-se (reboque) antes de ficar parado: não conta o tempo de antes de dormir.
    GnssStatus h; VehicleContext y; y.known = true; y.parkedForMs = 20 * S;
    TEST_ASSERT_TRUE(applyWakeCarry(parkedCarry(), 300 * S, &h, &y));
    TEST_ASSERT_EQUAL_UINT32(20 * S, y.parkedForMs);
    TEST_ASSERT_EQUAL_UINT32(210 * S, h.lastGoodAgeMs);
    // Poucos satélites guardados: nada.
    GnssStatus f; VehicleContext z; z.known = true; z.parkedForMs = 300 * S;
    TEST_ASSERT_FALSE(applyWakeCarry(parkedCarry(30 * 60 * S, 5), 300 * S, &f, &z));
}

void test_J27_modem_not_responding_is_not_jamming() {
    // Ao acordar o modem não responde (avaria): o céu de antes não chega para acusar bloqueio.
    bool seen = false;
    wakeRun(parkedCarry(), 900 * S, false, false, nullptr, 0, &seen);
    TEST_ASSERT_FALSE(seen);
    // Carro parado com posição; depois o modem deixa de responder: não é GNSS_LOST_PARKED.
    ParkSim s;
    s.step(true);
    for (int i = 0; i < 30; ++i) {
        const uint32_t t = s.t;
        GnssStatus g = gnssLost(t - s.lostAt); g.receiverOk = false;
        s.v.parkedForMs = 600 * S + t;
        const JamOutput o = s.d.update(t, goodCell(), g, s.v);
        s.t += STEP;
        TEST_ASSERT_FALSE(o.indicators & JAM_GNSS_LOST_PARKED);
    }
    // Depois da regra disparar, um modem sem resposta não faz subir para LIKELY (nem conta o minuto).
    ParkSim r;
    r.step(true);
    for (int i = 0; i < 12; ++i) r.step(false);
    TEST_ASSERT_TRUE(r.d.indicators() & JAM_GNSS_LOST_PARKED);
    r.v.ignitionOn = true;
    for (int i = 0; i < 30; ++i) {
        GnssStatus g = gnssLost(r.t - r.lostAt); g.receiverOk = false;
        TEST_ASSERT_TRUE(r.d.update(r.t, goodCell(), g, r.v).level != JamLevel::LIKELY);
        r.t += STEP;
    }
    // O recetor volta a responder (sem posição): o minuto conta a partir daí.
    for (int i = 0; i < 6; ++i) TEST_ASSERT_TRUE(r.step(false).level != JamLevel::LIKELY);
    TEST_ASSERT_EQUAL_INT((int)JamLevel::LIKELY, (int)r.step(false).level);
}

void test_J28_corrupt_rtc_memory_and_modem_gap_mid_minute() {
    // Memória RTC mal formada (lixo, versão antiga): cada campo é verificado sozinho.
    SleepCarry bad; bad.magic = 0x12345678u; bad.skyGood = true; bad.satellites = 9; bad.parked = true; bad.parkedForMs = 3600 * S;
    GnssStatus g; VehicleContext v; v.known = true; v.parkedForMs = 300 * S;
    TEST_ASSERT_FALSE(applyWakeCarry(bad, 300 * S, &g, &v));           // magic errado
    bad.magic = SLEEP_CARRY_MAGIC; bad.skyGood = false;
    TEST_ASSERT_FALSE(applyWakeCarry(bad, 300 * S, &g, &v));           // céu desconhecido (mesmo com satélites)
    bad.skyGood = true; bad.satellites = 5;
    TEST_ASSERT_FALSE(applyWakeCarry(bad, 300 * S, &g, &v));           // poucos satélites
    TEST_ASSERT_FALSE(g.everGood);
    bad.satellites = 9; bad.parked = false;                             // não estava parado: o tempo não soma
    TEST_ASSERT_TRUE(applyWakeCarry(bad, 300 * S, &g, &v));
    TEST_ASSERT_EQUAL_UINT32(300 * S, v.parkedForMs);
    // O modem falha a meio do minuto em andamento: quando volta, o minuto recomeça.
    ParkSim r;
    r.step(true);
    for (int i = 0; i < 12; ++i) r.step(false);
    r.v.ignitionOn = true;
    for (int i = 0; i < 4; ++i) TEST_ASSERT_TRUE(r.step(false).level != JamLevel::LIKELY);   // 30 s a contar
    for (int i = 0; i < 3; ++i) {                                                           // 30 s sem resposta
        GnssStatus q = gnssLost(r.t - r.lostAt); q.receiverOk = false;
        TEST_ASSERT_TRUE(r.d.update(r.t, goodCell(), q, r.v).level != JamLevel::LIKELY);
        r.t += STEP;
    }
    for (int i = 0; i < 6; ++i) TEST_ASSERT_TRUE(r.step(false).level != JamLevel::LIKELY);   // recomeçou: 0…50 s
    TEST_ASSERT_EQUAL_INT((int)JamLevel::LIKELY, (int)r.step(false).level);
}

void run_jamming_tests() {
    RUN_TEST(test_J01_parse_cpsi_lte);
    RUN_TEST(test_J02_parse_cpsi_other_modes_and_garbage);
    RUN_TEST(test_J03_csq_to_dbm);
    RUN_TEST(test_J04_normal_conditions_never_raise);
    RUN_TEST(test_J05_underground_garage_is_at_most_suspected);
    RUN_TEST(test_J06_cell_interference_needs_two_samples);
    RUN_TEST(test_J07_interference_plus_gnss_loss_escalates_to_likely);
    RUN_TEST(test_J08_interference_kept_when_network_then_drops);
    RUN_TEST(test_J09_clears_after_two_minutes_with_duration_and_seen_indicators);
    RUN_TEST(test_J10_relapse_during_quiet_period_restarts_the_wait);
    RUN_TEST(test_J11_gnss_only_cases);
    RUN_TEST(test_J12_cell_and_gnss_losses_must_coincide);
    RUN_TEST(test_J13_silent_modem_samples_change_nothing);
    RUN_TEST(test_J14_metadata_json);
    RUN_TEST(test_J15_millis_wraparound);
    RUN_TEST(test_J16_gps_jammer_while_parked_is_suspected_after_60s);
    RUN_TEST(test_J17_parked_loss_then_driven_away_is_likely);
    RUN_TEST(test_J18_garage_never_gives_parked_loss);
    RUN_TEST(test_J19_parked_only_shortly_before_loss_does_not_count);
    RUN_TEST(test_J20_without_sensors_or_with_few_satellites_nothing_changes);
    RUN_TEST(test_J21_gnss_back_resets_and_owner_driving_is_not_likely);
    RUN_TEST(test_J22_parked_metadata_names);
    RUN_TEST(test_J23_inconsistent_context_is_not_parked);
    RUN_TEST(test_J24_sleep_carry_contents);
    RUN_TEST(test_J25_gps_jammer_switched_on_while_asleep);
    RUN_TEST(test_J26_wake_carry_not_used_when_it_should_not);
    RUN_TEST(test_J27_modem_not_responding_is_not_jamming);
    RUN_TEST(test_J28_corrupt_rtc_memory_and_modem_gap_mid_minute);
}

#endif
