// SentriX — testes nativos do histórico de posições, do HTTPS pelo modem e do envio em lote (lib/sxnet).
// Executados a partir do main() de test_blackbox.cpp. O disco e o modem são simulados: estes testes provam a
// lógica (formato, cortes de energia, confirmações, sequência AT), não o comportamento do SIM7600 real.
// Datas esperadas calculadas à parte (Date.UTC).

#ifdef NATIVE_TEST

#include <unity.h>
#include <string.h>
#include <stdio.h>
#include <math.h>
#include <string>
#include <vector>
#include <deque>
#include <map>
#include <ArduinoJson.h>
#include <sxg_gnss.h>
#include <sxn_positions.h>
#include <sxn_https.h>
#include <sxn_uplink.h>

using namespace sxn;

// ── Disco simulado com falhas ────────────────────────────────────────────────
class FakeFs : public IPosFs {
public:
    std::map<std::string, std::vector<uint8_t>> files;
    int cutNextAppendAfter = -1;   // escreve só N bytes do próximo append e falha (corte de energia)
    bool failAtomic = false;
    bool append(const char* p, const uint8_t* d, size_t n) override {
        auto& f = files[p];
        if (cutNextAppendAfter >= 0) { f.insert(f.end(), d, d + (size_t)cutNextAppendAfter); cutNextAppendAfter = -1; return false; }
        f.insert(f.end(), d, d + n); return true;
    }
    bool readFile(const char* p, uint8_t* buf, size_t cap, size_t* len) override {
        auto it = files.find(p);
        if (it == files.end()) return false;
        *len = it->second.size() < cap ? it->second.size() : cap;
        memcpy(buf, it->second.data(), *len);
        return true;
    }
    bool writeAtomic(const char* p, const uint8_t* d, size_t n) override {
        if (failAtomic) return false;
        files[p] = std::vector<uint8_t>(d, d + n); return true;
    }
    bool remove(const char* p) override { files.erase(p); return true; }
    bool list(const char* dir, void (*cb)(const char*, void*), void* ctx) override {
        std::string pre = std::string(dir) + "/";
        for (auto& kv : files) if (kv.first.rfind(pre, 0) == 0) cb(kv.first.c_str() + pre.size(), ctx);
        return true;
    }
    size_t segFiles() const { size_t n = 0; for (auto& kv : files) if (kv.first.find(".pos") != std::string::npos) ++n; return n; }
};

static sxg::GnssFix fixAt(int64_t utcMs, double lat = 38.71, double lon = -9.14) {
    sxg::GnssFix f;
    f.mode = 3; f.svFields = 3; f.svCount[0] = 8; f.svCount[1] = 4;
    f.latDeg = lat; f.lonDeg = lon; f.utcMs = utcMs;
    f.hasHdop = true; f.hdop = 0.9f; f.hasSpeed = true; f.speedKmh = 42.3f; f.hasCourse = true; f.courseDeg = 181.5f;
    return f;
}
static const int64_t T0 = 1794737700000LL;   // 2026-11-15T10:15:00.000Z

// ── Formato ──────────────────────────────────────────────────────────────────
void test_N01_record_roundtrip_crc_and_ids() {
    PositionRecord r = fromFix(fixAt(T0, 38.7102167, -9.1394833), 42);
    uint8_t b[RECORD_SIZE]; encodeRecord(r, b);
    PositionRecord d;
    TEST_ASSERT_TRUE(decodeRecord(b, &d));
    TEST_ASSERT_EQUAL_UINT32(42, d.seq);
    TEST_ASSERT_EQUAL_INT32(387102167, d.latE7);
    TEST_ASSERT_EQUAL_INT32(-91394833, d.lonE7);
    TEST_ASSERT_EQUAL_UINT16(423, d.speedX10);
    TEST_ASSERT_EQUAL_UINT16(1815, d.courseX10);
    TEST_ASSERT_EQUAL_UINT16(45, d.accuracyX10);          // HDOP 0.9 × 5 m
    TEST_ASSERT_EQUAL_UINT8(12, d.satellites);
    for (size_t i = 0; i < RECORD_SIZE; ++i) {             // qualquer byte alterado é detetado
        uint8_t c[RECORD_SIZE]; memcpy(c, b, RECORD_SIZE); c[i] ^= 0x01;
        TEST_ASSERT_FALSE_MESSAGE(decodeRecord(c, &d), "byte alterado não detetado");
    }
    char id[32]; positionId(r, id);
    TEST_ASSERT_EQUAL_STRING("1A1DEB3FCA0-0000002A", id);   // 1794737700000 = 0x1A1DEB3FCA0 (calculado à parte)
    char ts[32];
    isoTimestamp(T0, ts);                  TEST_ASSERT_EQUAL_STRING("2026-11-15T10:15:00.000Z", ts);
    isoTimestamp(1835395200000LL, ts);     TEST_ASSERT_EQUAL_STRING("2028-02-29T00:00:00.000Z", ts);
    isoTimestamp(0, ts);                   TEST_ASSERT_EQUAL_STRING("1970-01-01T00:00:00.000Z", ts);
    isoTimestamp(1510564758123LL, ts);     TEST_ASSERT_EQUAL_STRING("2017-11-13T09:19:18.123Z", ts);
}

void test_N02_fromfix_limits() {
    sxg::GnssFix f = fixAt(T0);
    f.speedKmh = 999.0f; f.hasCourse = false;
    PositionRecord r = fromFix(f, 1);
    TEST_ASSERT_EQUAL_UINT16(3000, r.speedX10);             // limitado a 300 km/h (limite do backend)
    TEST_ASSERT_EQUAL_UINT16(0xFFFF, r.courseX10);
    f.hasSpeed = false; f.hasCourse = true; f.courseDeg = 359.99f;
    r = fromFix(f, 1);
    TEST_ASSERT_EQUAL_UINT16(0xFFFF, r.speedX10);
    TEST_ASSERT_TRUE(r.courseX10 < 3600);
}

// ── Fila ─────────────────────────────────────────────────────────────────────
void test_N03_queue_order_ack_and_reboot() {
    FakeFs fs;
    {
        PositionQueue q(fs, "/pos");
        TEST_ASSERT_TRUE(q.init());
        for (int i = 0; i < 5; ++i) TEST_ASSERT_TRUE(q.push(fixAt(T0 + i * 10000)));
        PositionRecord out[10];
        TEST_ASSERT_EQUAL_UINT(5, q.peek(out, 10));
        TEST_ASSERT_EQUAL_UINT32(1, out[0].seq); TEST_ASSERT_EQUAL_UINT32(5, out[4].seq);
        TEST_ASSERT_TRUE(q.ack(3));
        TEST_ASSERT_EQUAL_UINT(2, q.peek(out, 10));
        TEST_ASSERT_EQUAL_UINT32(4, out[0].seq);
    }
    PositionQueue q2(fs, "/pos");                            // "reinício": estado lido do disco
    TEST_ASSERT_TRUE(q2.init());
    PositionRecord out[10];
    TEST_ASSERT_EQUAL_UINT(2, q2.peek(out, 10));
    TEST_ASSERT_EQUAL_UINT32(3, q2.ackedSeq());
    TEST_ASSERT_EQUAL_UINT32(6, q2.nextSeq());
    TEST_ASSERT_TRUE(q2.push(fixAt(T0 + 60000)));
    TEST_ASSERT_EQUAL_UINT(3, q2.peek(out, 10));
    TEST_ASSERT_EQUAL_UINT32(6, out[2].seq);
}

void test_N04_power_cut_mid_append() {
    FakeFs fs;
    PositionQueue q(fs, "/pos");
    q.init();
    for (int i = 0; i < 3; ++i) q.push(fixAt(T0 + i * 10000));
    fs.cutNextAppendAfter = 17;                              // corte a meio do 4.º registo
    TEST_ASSERT_FALSE(q.push(fixAt(T0 + 30000)));
    PositionQueue q2(fs, "/pos");                            // reinício depois do corte
    TEST_ASSERT_TRUE(q2.init());
    PositionRecord out[10];
    TEST_ASSERT_EQUAL_UINT(3, q2.peek(out, 10));             // as 3 completas continuam lá
    TEST_ASSERT_TRUE(q2.push(fixAt(T0 + 40000)));            // vai para um segmento NOVO (o antigo tem um resto)
    TEST_ASSERT_EQUAL_UINT(2, fs.segFiles());
    TEST_ASSERT_EQUAL_UINT(4, q2.peek(out, 10));
    TEST_ASSERT_EQUAL_UINT32(4, out[3].seq);
    for (size_t i = 0; i < 4; ++i) TEST_ASSERT_EQUAL_UINT32(i + 1, out[i].seq);   // sem registos desalinhados
}

void test_N05_ack_write_failure_keeps_old_ack() {
    FakeFs fs;
    PositionQueue q(fs, "/pos");
    q.init();
    for (int i = 0; i < 4; ++i) q.push(fixAt(T0 + i * 10000));
    q.ack(1);
    fs.failAtomic = true;
    TEST_ASSERT_FALSE(q.ack(4));
    TEST_ASSERT_EQUAL_UINT32(1, q.ackedSeq());
    fs.failAtomic = false;
    PositionQueue q2(fs, "/pos"); q2.init();
    PositionRecord out[10];
    TEST_ASSERT_EQUAL_UINT(3, q2.peek(out, 10));             // reenvia (o servidor responde "duplicate")
}

void test_N06_overflow_drops_oldest_keeps_newest() {
    FakeFs fs;
    PositionQueue q(fs, "/pos");
    q.init();
    const uint32_t total = MAX_SEGMENTS * SEGMENT_RECORDS + 10;
    for (uint32_t i = 0; i < total; ++i) TEST_ASSERT_TRUE(q.push(fixAt(T0 + (int64_t)i * 1000)));
    QueueStats s = q.stats();
    TEST_ASSERT_EQUAL_UINT32(SEGMENT_RECORDS, s.droppedOverflow);   // um segmento inteiro (o mais antigo)
    TEST_ASSERT_TRUE(s.segments <= MAX_SEGMENTS);
    PositionRecord out[1];
    TEST_ASSERT_EQUAL_UINT(1, q.peek(out, 1));
    TEST_ASSERT_EQUAL_UINT32(SEGMENT_RECORDS + 1, out[0].seq);       // a mais antiga que ficou
    TEST_ASSERT_EQUAL_UINT32(total + 1, q.nextSeq());
}

void test_N07_acked_segments_removed_and_seq_continues() {
    FakeFs fs;
    PositionQueue q(fs, "/pos");
    q.init();
    for (uint32_t i = 0; i < SEGMENT_RECORDS + 5; ++i) q.push(fixAt(T0 + (int64_t)i * 1000));
    TEST_ASSERT_EQUAL_UINT(2, fs.segFiles());
    TEST_ASSERT_TRUE(q.ack(SEGMENT_RECORDS + 5));
    TEST_ASSERT_EQUAL_UINT(1, fs.segFiles());                // o 1.º (fechado) sai; o aberto fica
    PositionQueue q2(fs, "/pos"); q2.init();
    TEST_ASSERT_EQUAL_UINT32(SEGMENT_RECORDS + 6, q2.nextSeq());     // nunca reutiliza seqs
    PositionRecord out[2];
    TEST_ASSERT_EQUAL_UINT(0, q2.peek(out, 2));
}

void test_N15_all_segments_gone_seq_never_restarts() {
    // Segmento cheio (fechado) e totalmente confirmado → apagado. No reinício não há segmentos: o seq tem
    // de continuar depois do ack, senão as posições novas ficariam "já confirmadas" e nunca seriam enviadas.
    FakeFs fs;
    PositionQueue q(fs, "/pos"); q.init();
    for (uint32_t i = 0; i < SEGMENT_RECORDS; ++i) q.push(fixAt(T0 + (int64_t)i * 1000));
    PositionQueue q1(fs, "/pos"); q1.init();                // reinício: o segmento cheio fica fechado
    TEST_ASSERT_TRUE(q1.ack(SEGMENT_RECORDS));
    TEST_ASSERT_EQUAL_UINT(0, fs.segFiles());
    PositionQueue q2(fs, "/pos"); q2.init();
    TEST_ASSERT_EQUAL_UINT32(SEGMENT_RECORDS + 1, q2.nextSeq());
    TEST_ASSERT_TRUE(q2.push(fixAt(T0 + 999000)));
    PositionRecord out[2];
    TEST_ASSERT_EQUAL_UINT(1, q2.peek(out, 2));             // a nova posição está por enviar
    TEST_ASSERT_EQUAL_UINT32(SEGMENT_RECORDS + 1, out[0].seq);
}

// ── Pedido e resposta ────────────────────────────────────────────────────────
void test_N08_sync_body_is_valid_json_with_backend_fields() {
    PositionRecord recs[MAX_BATCH];
    for (size_t i = 0; i < MAX_BATCH; ++i) recs[i] = fromFix(fixAt(T0 + (int64_t)i * 10000, -90.0, -180.0), (uint32_t)(i + 1));
    static char body[MAX_BATCH * 320 + 64];
    const size_t n = buildSyncBody(recs, MAX_BATCH, body, sizeof(body));
    TEST_ASSERT_TRUE(n > 0);
    JsonDocument doc;
    TEST_ASSERT_FALSE(deserializeJson(doc, body));
    JsonArray a = doc["positions"].as<JsonArray>();
    TEST_ASSERT_EQUAL_UINT(MAX_BATCH, a.size());
    JsonObject p = a[0];
    TEST_ASSERT_EQUAL_STRING("2026-11-15T10:15:00.000Z", p["deviceTimestamp"].as<const char*>());
    TEST_ASSERT_TRUE(fabs(p["latitude"].as<double>() - -90.0) < 1e-9);
    TEST_ASSERT_TRUE(fabs(p["longitude"].as<double>() - -180.0) < 1e-9);
    // O ArduinoJson deste ambiente lê números como float: tolerância de float (o texto enviado é exato).
    TEST_ASSERT_TRUE(fabs(p["speed"].as<double>() - 42.3) < 1e-4);
    TEST_ASSERT_TRUE(fabs(p["heading"].as<double>() - 181.5) < 1e-4);
    TEST_ASSERT_NOT_NULL(strstr(body, "\"speed\":42.3,"));
    TEST_ASSERT_EQUAL_INT(12, p["satellites"].as<int>());
    const char* id = p["positionId"];
    TEST_ASSERT_TRUE(strlen(id) >= 1 && strlen(id) <= 64);
    for (const char* c = id; *c; ++c) TEST_ASSERT_TRUE(isalnum((unsigned char)*c) || *c == '-' || *c == '_');
    char small[100];
    TEST_ASSERT_EQUAL_UINT(0, buildSyncBody(recs, 2, small, sizeof(small)));
}

static std::string resultsJson(const PositionRecord* r, size_t n, const std::vector<std::string>& st) {
    std::string s = "{\"success\":true,\"results\":[";
    for (size_t i = 0; i < st.size() && i < n; ++i) {
        char id[32]; positionId(r[i], id);
        if (i) s += ",";
        if (st[i].rfind("error:", 0) == 0) s += std::string("{\"positionId\":\"") + id + "\",\"status\":\"error\",\"reason\":\"" + st[i].substr(6) + "\"}";
        else s += std::string("{\"positionId\":\"") + id + "\",\"status\":\"" + st[i] + "\"}";
    }
    return s + "]}";
}

void test_N09_interpret_response_prefix_rules() {
    PositionRecord r[4];
    for (int i = 0; i < 4; ++i) r[i] = fromFix(fixAt(T0 + i * 1000), (uint32_t)(i + 10));
    uint32_t up;
    TEST_ASSERT_EQUAL(SyncOutcome::ACKED, interpretSyncResponse(207, resultsJson(r, 4, {"inserted", "duplicate", "too_old", "error:VALIDATION_ERROR"}).c_str(), r, 4, &up));
    TEST_ASSERT_EQUAL_UINT32(13, up);
    // Erro da base de dados a meio: só a 1.ª tem resultado → só ela é confirmada
    TEST_ASSERT_EQUAL(SyncOutcome::ACKED, interpretSyncResponse(207, resultsJson(r, 4, {"inserted"}).c_str(), r, 4, &up));
    TEST_ASSERT_EQUAL_UINT32(10, up);
    // Erro não permanente na 2.ª: pára aí, mesmo que a 3.ª tenha sido inserida
    TEST_ASSERT_EQUAL(SyncOutcome::ACKED, interpretSyncResponse(207, resultsJson(r, 4, {"inserted", "error:DB", "inserted"}).c_str(), r, 4, &up));
    TEST_ASSERT_EQUAL_UINT32(10, up);
    TEST_ASSERT_EQUAL(SyncOutcome::NOTHING_ACKED, interpretSyncResponse(207, resultsJson(r, 4, {"error:DB"}).c_str(), r, 4, &up));
    TEST_ASSERT_EQUAL(SyncOutcome::AUTH_ERROR, interpretSyncResponse(401, "{}", r, 4, &up));
    TEST_ASSERT_EQUAL(SyncOutcome::RATE_LIMITED, interpretSyncResponse(429, "{}", r, 4, &up));
    TEST_ASSERT_EQUAL(SyncOutcome::SERVER_ERROR, interpretSyncResponse(503, "{}", r, 4, &up));
    TEST_ASSERT_EQUAL(SyncOutcome::TRANSPORT_ERROR, interpretSyncResponse(0, nullptr, r, 4, &up));
    TEST_ASSERT_EQUAL(SyncOutcome::BAD_RESPONSE, interpretSyncResponse(207, "{nao e json", r, 4, &up));
    TEST_ASSERT_EQUAL(SyncOutcome::BAD_RESPONSE, interpretSyncResponse(200, "{}", r, 4, &up));
    TEST_ASSERT_EQUAL(SyncOutcome::BAD_RESPONSE, interpretSyncResponse(207, "{\"success\":true}", r, 4, &up));
}

// ── Modem simulado (HTTPS) ───────────────────────────────────────────────────
class FakeModem : public IModemIo {
public:
    std::map<std::string, std::vector<std::string>> script;   // comando exato ou prefixo "AT+X=" → linhas
    std::vector<std::string> written;
    std::string raw;
    std::vector<std::string> afterRaw;
    std::deque<std::string> pending;
    uint32_t clock = 0;
    void writeLine(const char* l) override {
        written.push_back(l);
        auto it = script.find(l);
        if (it == script.end()) {
            std::string s(l); size_t eq = s.find('=');
            if (eq != std::string::npos) it = script.find(s.substr(0, eq + 1));
        }
        if (it != script.end()) for (auto& x : it->second) pending.push_back(x);
    }
    void writeRaw(const char* d, size_t n) override { raw.append(d, n); for (auto& x : afterRaw) pending.push_back(x); }
    bool readLine(char* buf, size_t len, uint32_t t) override {
        if (pending.empty()) { clock += t; return false; }
        std::string s = pending.front(); pending.pop_front(); clock += 5;
        strncpy(buf, s.c_str(), len - 1); buf[len - 1] = '\0';
        return true;
    }
    uint32_t nowMs() override { return clock; }
    bool sent(const std::string& prefix) const { for (auto& w : written) if (w.rfind(prefix, 0) == 0) return true; return false; }
};

static void scriptHttpOk(FakeModem& m, int status, const std::string& body) {
    m.script["AT+HTTPINIT"] = {"OK"};
    m.script["AT+HTTPPARA="] = {"OK"};
    m.script["AT+HTTPDATA="] = {"DOWNLOAD"};
    m.afterRaw = {"OK"};
    m.script["AT+HTTPACTION=1"] = {"OK", "", "+HTTPACTION: 1," + std::to_string(status) + "," + std::to_string(body.size())};
    m.script["AT+HTTPREAD="] = {"+HTTPREAD: " + std::to_string(body.size()), body, "+HTTPREAD: 0", "OK"};
    m.script["AT+HTTPTERM"] = {"OK"};
}

void test_N10_https_post_happy_path() {
    FakeModem m; HttpsConfig cfg; cfg.apn = "internet";
    ModemHttps h(m, cfg);
    scriptHttpOk(m, 207, "{\"success\":true,\"results\":[]}");
    int st = 0; char resp[256];
    const char* body = "{\"positions\":[]}";
    TEST_ASSERT_EQUAL(NetResult::OK, h.postJson("https://api.sentrix.test/api/telemetry/sync", "tok.ABC-123_x", body, strlen(body), &st, resp, sizeof(resp)));
    TEST_ASSERT_EQUAL_INT(207, st);
    TEST_ASSERT_EQUAL_STRING("{\"success\":true,\"results\":[]}", resp);
    TEST_ASSERT_EQUAL_STRING(body, m.raw.c_str());
    TEST_ASSERT_TRUE(m.sent("AT+HTTPPARA=\"URL\",\"https://api.sentrix.test/api/telemetry/sync\""));
    TEST_ASSERT_TRUE(m.sent("AT+HTTPPARA=\"USERDATA\",\"Authorization: Bearer tok.ABC-123_x\""));
    TEST_ASSERT_TRUE(m.sent("AT+HTTPPARA=\"SSLCFG\",0"));
    TEST_ASSERT_EQUAL_STRING("AT+HTTPTERM", m.written.back().c_str());
    size_t withToken = 0;
    for (auto& w : m.written) if (w.find("tok.ABC") != std::string::npos) ++withToken;
    TEST_ASSERT_EQUAL_UINT(1, withToken);                     // o token só aparece no cabeçalho
}

void test_N11_https_refuses_http_and_unsafe_token() {
    FakeModem m; HttpsConfig cfg; ModemHttps h(m, cfg);
    int st; char resp[64];
    TEST_ASSERT_EQUAL(NetResult::BAD_URL, h.postJson("http://api.sentrix.test/x", "tok", "{}", 2, &st, resp, sizeof(resp)));
    TEST_ASSERT_EQUAL(NetResult::BAD_URL, h.postJson("https://api.sentrix.test/x\",\"y", "tok", "{}", 2, &st, resp, sizeof(resp)));
    TEST_ASSERT_EQUAL(NetResult::BAD_TOKEN, h.postJson("https://api.sentrix.test/x", "tok\"\r\nX-Evil: 1", "{}", 2, &st, resp, sizeof(resp)));
    TEST_ASSERT_EQUAL(NetResult::BAD_TOKEN, h.postJson("https://api.sentrix.test/x", "", "{}", 2, &st, resp, sizeof(resp)));
    TEST_ASSERT_EQUAL_UINT(0, (unsigned)m.written.size());   // nada saiu para o modem
}

void test_N12_https_reinit_timeout_overflow() {
    { // HTTPINIT falha (sessão antiga): HTTPTERM e nova tentativa
        FakeModem m; HttpsConfig cfg; ModemHttps h(m, cfg);
        scriptHttpOk(m, 207, "{}");
        m.script["AT+HTTPINIT"] = {"ERROR"};
        int st; char resp[64];
        h.postJson("https://a.test/x", "tok", "{}", 2, &st, resp, sizeof(resp));
        TEST_ASSERT_TRUE(m.written.size() >= 3);
        TEST_ASSERT_EQUAL_STRING("AT+HTTPINIT", m.written[0].c_str());
        TEST_ASSERT_EQUAL_STRING("AT+HTTPTERM", m.written[1].c_str());
        TEST_ASSERT_EQUAL_STRING("AT+HTTPINIT", m.written[2].c_str());
    }
    { // sem resultado do HTTPACTION: TIMEOUT e HTTPTERM no fim
        FakeModem m; HttpsConfig cfg; cfg.actionTimeoutMs = 3000; ModemHttps h(m, cfg);
        scriptHttpOk(m, 207, "{}");
        m.script["AT+HTTPACTION=1"] = {"OK"};
        int st; char resp[64];
        TEST_ASSERT_EQUAL(NetResult::TIMEOUT, h.postJson("https://a.test/x", "tok", "{}", 2, &st, resp, sizeof(resp)));
        TEST_ASSERT_EQUAL_STRING("AT+HTTPTERM", m.written.back().c_str());
    }
    { // resposta maior do que o buffer: OVERFLOW, nada truncado em silêncio
        FakeModem m; HttpsConfig cfg; ModemHttps h(m, cfg);
        scriptHttpOk(m, 207, std::string(500, 'x'));
        int st; char resp[64];
        TEST_ASSERT_EQUAL(NetResult::OVERFLOW, h.postJson("https://a.test/x", "tok", "{}", 2, &st, resp, sizeof(resp)));
        TEST_ASSERT_EQUAL_INT(207, st);
    }
    { // corpo incompleto (o modem diz 100 B e só chegam 10)
        FakeModem m; HttpsConfig cfg; ModemHttps h(m, cfg);
        scriptHttpOk(m, 207, "{}");
        m.script["AT+HTTPACTION=1"] = {"OK", "+HTTPACTION: 1,207,100"};
        m.script["AT+HTTPREAD="] = {"+HTTPREAD: 10", "0123456789", "+HTTPREAD: 0", "OK"};
        int st; char resp[256];
        TEST_ASSERT_EQUAL(NetResult::NO_RESPONSE, h.postJson("https://a.test/x", "tok", "{}", 2, &st, resp, sizeof(resp)));
    }
}

void test_N13_data_session_registration_and_tls() {
    {
        FakeModem m; HttpsConfig cfg; cfg.apn = "internet"; ModemHttps h(m, cfg);
        m.script["AT+CGDCONT="] = {"OK"};
        m.script["AT+CEREG?"] = {"+CEREG: 0,5", "OK"};            // roaming conta como registado
        m.script["AT+CGATT?"] = {"+CGATT: 1", "OK"};
        TEST_ASSERT_EQUAL(NetResult::OK, h.ensureDataSession());
        TEST_ASSERT_TRUE(m.sent("AT+CGDCONT=1,\"IP\",\"internet\""));
    }
    {
        FakeModem m; HttpsConfig cfg; cfg.apn = "internet"; ModemHttps h(m, cfg);
        m.script["AT+CGDCONT="] = {"OK"};
        m.script["AT+CEREG?"] = {"+CEREG: 0,2", "OK"};            // a procurar rede
        m.script["AT+CGREG?"] = {"+CGREG: 0,3", "OK"};            // registo recusado
        TEST_ASSERT_EQUAL(NetResult::NOT_REGISTERED, h.ensureDataSession());
    }
    {
        FakeModem m; HttpsConfig cfg; cfg.apn = "internet"; ModemHttps h(m, cfg);
        m.script["AT+CGDCONT="] = {"OK"};
        m.script["AT+CEREG?"] = {"+CEREG: 0,4", "OK"};
        m.script["AT+CGREG?"] = {"+CGREG: 0,1", "OK"};            // 2G/3G registado
        m.script["AT+CGATT?"] = {"+CGATT: 0", "OK"};
        m.script["AT+CGATT=1"] = {"OK"};
        TEST_ASSERT_EQUAL(NetResult::OK, h.ensureDataSession());
        TEST_ASSERT_TRUE(m.sent("AT+CGATT=1"));
    }
    {
        FakeModem m; HttpsConfig cfg; cfg.apn = "inter\"net"; ModemHttps h(m, cfg);
        TEST_ASSERT_EQUAL(NetResult::AT_ERROR, h.ensureDataSession());
        TEST_ASSERT_EQUAL_UINT(0, (unsigned)m.written.size());
    }
    {
        FakeModem m; HttpsConfig cfg; ModemHttps h(m, cfg);
        m.script["AT+CSSLCFG="] = {"OK"};
        TEST_ASSERT_EQUAL(NetResult::OK, h.configureTls());
        TEST_ASSERT_TRUE(m.sent("AT+CSSLCFG=\"sslversion\",0,3"));
        TEST_ASSERT_TRUE(m.sent("AT+CSSLCFG=\"authmode\",0,1"));
        TEST_ASSERT_TRUE(m.sent("AT+CSSLCFG=\"cacert\",0,\"sx_ca.pem\""));
    }
}

// ── Envio de ponta a ponta (fila + modem simulados) ──────────────────────────
void test_N14_uplink_end_to_end() {
    FakeFs fs;
    PositionQueue q(fs, "/pos"); q.init();
    for (int i = 0; i < 3; ++i) q.push(fixAt(T0 + i * 10000));
    PositionRecord r[3]; q.peek(r, 3);
    {
        FakeModem m; HttpsConfig cfg; ModemHttps h(m, cfg);
        scriptHttpOk(m, 207, resultsJson(r, 3, {"inserted", "inserted"}));   // a 3.ª ficou sem resultado
        UplinkReport rep = runPositionUplink(q, h, "https://api.sentrix.test", "tok", 5);
        TEST_ASSERT_EQUAL(SyncOutcome::ACKED, rep.outcome);
        TEST_ASSERT_EQUAL_UINT32(3, rep.sent);
        TEST_ASSERT_EQUAL_UINT32(2, rep.acked);
        TEST_ASSERT_EQUAL_UINT32(2, q.ackedSeq());
        TEST_ASSERT_TRUE(m.raw.find("\"positions\":[") != std::string::npos);
    }
    {
        FakeModem m; HttpsConfig cfg; ModemHttps h(m, cfg);
        PositionRecord left[3]; TEST_ASSERT_EQUAL_UINT(1, q.peek(left, 3));
        scriptHttpOk(m, 207, resultsJson(left, 1, {"inserted"}));
        UplinkReport rep = runPositionUplink(q, h, "https://api.sentrix.test", "tok", 5);
        TEST_ASSERT_EQUAL_UINT32(1, rep.acked);
        PositionRecord none[1];
        TEST_ASSERT_EQUAL_UINT(0, q.peek(none, 1));
    }
    {
        FakeModem m; HttpsConfig cfg; ModemHttps h(m, cfg);
        q.push(fixAt(T0 + 99000));
        scriptHttpOk(m, 429, "{}");
        UplinkReport rep = runPositionUplink(q, h, "https://api.sentrix.test", "tok", 5);
        TEST_ASSERT_EQUAL(SyncOutcome::RATE_LIMITED, rep.outcome);
        TEST_ASSERT_EQUAL_UINT32(0, rep.acked);
        PositionRecord still[1];
        TEST_ASSERT_EQUAL_UINT(1, q.peek(still, 1));         // nada se perde
    }
}

void run_net_tests() {
    RUN_TEST(test_N01_record_roundtrip_crc_and_ids);
    RUN_TEST(test_N02_fromfix_limits);
    RUN_TEST(test_N03_queue_order_ack_and_reboot);
    RUN_TEST(test_N04_power_cut_mid_append);
    RUN_TEST(test_N05_ack_write_failure_keeps_old_ack);
    RUN_TEST(test_N06_overflow_drops_oldest_keeps_newest);
    RUN_TEST(test_N07_acked_segments_removed_and_seq_continues);
    RUN_TEST(test_N08_sync_body_is_valid_json_with_backend_fields);
    RUN_TEST(test_N09_interpret_response_prefix_rules);
    RUN_TEST(test_N10_https_post_happy_path);
    RUN_TEST(test_N11_https_refuses_http_and_unsafe_token);
    RUN_TEST(test_N12_https_reinit_timeout_overflow);
    RUN_TEST(test_N13_data_session_registration_and_tls);
    RUN_TEST(test_N14_uplink_end_to_end);
    RUN_TEST(test_N15_all_segments_gone_seq_never_restarts);
}

#endif
