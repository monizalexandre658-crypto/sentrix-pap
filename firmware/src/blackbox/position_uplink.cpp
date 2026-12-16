#include "position_uplink.h"
#include "config.h"
#include "modem_io.h"
#include "sync.h"
#include <sxn_positions.h>
#include <sxn_https.h>
#include <sxn_uplink.h>
#include <string.h>

using namespace sxn;

#ifndef NATIVE_TEST
#include <Arduino.h>
#include <LittleFS.h>
#include <Preferences.h>

// LittleFS: acrescentar, ler, substituir de forma atómica (temporário + renomear), apagar, listar.
class LittleFsPos : public IPosFs {
public:
    bool append(const char* p, const uint8_t* d, size_t n) override {
        File f = LittleFS.open(p, FILE_APPEND);
        if (!f) return false;
        const size_t w = f.write(d, n);
        f.close();
        return w == n;
    }
    bool readFile(const char* p, uint8_t* buf, size_t cap, size_t* len) override {
        if (!LittleFS.exists(p)) return false;
        File f = LittleFS.open(p, FILE_READ);
        if (!f) return false;
        *len = f.read(buf, cap);
        f.close();
        return true;
    }
    bool writeAtomic(const char* p, const uint8_t* d, size_t n) override {
        char tmp[80];
        snprintf(tmp, sizeof(tmp), "%s.tmp", p);
        File f = LittleFS.open(tmp, FILE_WRITE);
        if (!f) return false;
        const size_t w = f.write(d, n);
        f.close();
        if (w != n) { LittleFS.remove(tmp); return false; }
        // A CONFIRMAR NA PLACA: o rename do LittleFS substitui o destino existente (semântica POSIX do littlefs).
        if (!LittleFS.rename(tmp, p)) { LittleFS.remove(tmp); return false; }
        return true;
    }
    bool remove(const char* p) override { return !LittleFS.exists(p) || LittleFS.remove(p); }
    bool list(const char* dir, void (*cb)(const char*, void*), void* ctx) override {
        File d = LittleFS.open(dir);
        if (!d || !d.isDirectory()) return false;
        for (File e = d.openNextFile(); e; e = d.openNextFile()) { cb(e.name(), ctx); e.close(); }
        d.close();
        return true;
    }
};

static LittleFsPos g_fs;
static PositionQueue g_queue(g_fs, POS_DIR);
static bool g_ok = false;
static bool g_tlsReady = false;
static uint32_t g_nextAttemptMs = 0;
static uint32_t g_backoffMs = POS_UPLINK_INTERVAL_MS;
static bool g_authBlocked = false;
static char g_url[160] = "";
static char g_apn[64] = "";

bool position_uplink_init() {
    if (!LittleFS.exists(POS_DIR)) LittleFS.mkdir(POS_DIR);
    g_ok = g_queue.init();
    Preferences p;
    p.begin(NVS_NS_CFG, true);
    p.getString(NVS_KEY_SERVER_URL, g_url, sizeof(g_url));
    p.getString(NVS_KEY_APN, g_apn, sizeof(g_apn));
    p.end();
    QueueStats s = g_queue.stats();
    Serial.printf("[POS] fila ok=%d pendentes=%u segmentos=%u corrompidos=%u url=%s\n", (int)g_ok, s.pending, s.segments,
                  s.corrupt, g_url[0] ? "configurado" : "EM FALTA");
    return g_ok;
}

void position_uplink_record(const sxg::GnssFix& fix) {
    if (!g_ok) return;
    if (!g_queue.push(fix)) Serial.println("[POS] falha ao gravar a posicao");
}

uint32_t position_uplink_pending() { return g_ok ? g_queue.stats().pending : 0; }

bool position_uplink_net_available() { return g_url[0] && g_apn[0] && modem_io_ready() && !g_authBlocked; }

// Sessão de dados + parâmetros TLS (estes só uma vez por arranque, ou de novo depois de uma falha de rede).
static NetResult prepare(ModemHttps& https) {
    NetResult nr = https.ensureDataSession();
    if (nr == NetResult::OK && !g_tlsReady) { nr = https.configureTls(); g_tlsReady = (nr == NetResult::OK); }
    if (nr != NetResult::OK) g_tlsReady = false;
    return nr;
}

bool position_uplink_post(const char* path, const char* body, size_t len, int* httpStatus, char* resp, size_t cap) {
    if (!position_uplink_net_available()) return false;
    char url[220];
    if (snprintf(url, sizeof(url), "%s%s", g_url, path) >= (int)sizeof(url)) return false;
    HttpsConfig cfg; cfg.apn = g_apn;
    ModemHttps https(modem_io(), cfg);
    if (prepare(https) != NetResult::OK) return false;
    const NetResult r = https.postJson(url, sync_device_token(), body, len, httpStatus, resp, cap);
    if (r != NetResult::OK) { g_tlsReady = false; return false; }
    if (*httpStatus == 401 || *httpStatus == 403) g_authBlocked = true;
    return true;
}

void position_uplink_tick(uint32_t now) {
    if (!g_ok || !position_uplink_net_available()) return;
    if ((int32_t)(now - g_nextAttemptMs) < 0) return;
    if (g_queue.stats().pending == 0) { g_nextAttemptMs = now + POS_UPLINK_INTERVAL_MS; return; }
    HttpsConfig cfg; cfg.apn = g_apn;
    ModemHttps https(modem_io(), cfg);
    NetResult nr = prepare(https);
    UplinkReport rep;
    if (nr == NetResult::OK) rep = runPositionUplink(g_queue, https, g_url, sync_device_token(), POS_UPLINK_MAX_BATCHES);
    else { rep.net = nr; rep.outcome = SyncOutcome::TRANSPORT_ERROR; }
    Serial.printf("[POS] envio: rede=%s http=%d enviadas=%u confirmadas=%u\n", netResultStr(rep.net), rep.httpStatus, rep.sent, rep.acked);
    switch (rep.outcome) {
        case SyncOutcome::ACKED:
            g_backoffMs = POS_UPLINK_INTERVAL_MS; break;
        case SyncOutcome::RATE_LIMITED:
            g_backoffMs = SYNC_429_BACKOFF_MS; break;
        case SyncOutcome::AUTH_ERROR:
            g_authBlocked = true;   // token inválido: não insistir até ao próximo arranque
            Serial.println("[POS] 401/403: token do dispositivo recusado; envio suspenso ate reiniciar");
            break;
        default:
            // Rede, servidor ou resposta inválida: espera crescente até POS_UPLINK_MAX_BACKOFF_MS.
            g_backoffMs = g_backoffMs * 2 > POS_UPLINK_MAX_BACKOFF_MS ? POS_UPLINK_MAX_BACKOFF_MS : g_backoffMs * 2;
            if (rep.net != NetResult::OK) g_tlsReady = false;
            break;
    }
    g_nextAttemptMs = now + g_backoffMs;
}

#else  // NATIVE_TEST: a lógica é testada em lib/sxnet (test/test_net.cpp)

bool position_uplink_init() { return false; }
void position_uplink_record(const sxg::GnssFix&) {}
void position_uplink_tick(uint32_t) {}
uint32_t position_uplink_pending() { return 0; }
bool position_uplink_net_available() { return false; }
bool position_uplink_post(const char*, const char*, size_t, int*, char*, size_t) { return false; }

#endif
