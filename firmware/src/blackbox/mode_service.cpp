#include "mode_service.h"
#include "config.h"
#include <string.h>

using namespace sxn;

static ModeState g_state;
static ModePoller g_poller;
static bool g_lastSensitive = false;
static Mode g_lastEffective = Mode::PROTECTED;
static uint32_t g_lastCheckMs = 0;

#ifndef NATIVE_TEST
#include <Arduino.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include "health_report.h"
#include "position_uplink.h"
#include "sync.h"
#include "phonekey_service.h"
#include "immob_service.h"

static void loadFromNvs() {
    Preferences prefs;
    if (!prefs.begin(NVS_NS_MODE, true)) return;
    ModeRecord r;
    const size_t n = prefs.getBytes("st", &r, sizeof(r));
    prefs.end();
    if (n == sizeof(r) && g_state.fromRecord(r))
        Serial.printf("[MODO] da NVS: %s v%lu\n", modeStr(g_state.serverMode()), (unsigned long)g_state.version());
}

static void saveToNvs() {
    Preferences prefs;
    if (!prefs.begin(NVS_NS_MODE, false)) { Serial.println("[MODO] NVS indisponivel: modo nao guardado"); return; }
    const ModeRecord r = g_state.toRecord();
    prefs.putBytes("st", &r, sizeof(r));
    prefs.end();
}

static bool post(const char* body, size_t len, int* status, char* resp, size_t cap) {
    resp[0] = '\0';
    if (WiFi.status() == WL_CONNECTED) {
        HTTPClient http;
        http.begin(String(BACKEND_BASE_URL) + MODE_PATH);
        http.addHeader("Content-Type", "application/json");
        http.addHeader("Authorization", String("Bearer ") + sync_device_token());
        http.setTimeout(BACKEND_TIMEOUT_MS);
        *status = http.POST((uint8_t*)body, len);
        if (*status > 0) {
            const String s = http.getString();
            // Resposta maior do que o espaço: recusada (cortada, o JSON ficava inválido ou incompleto).
            if (s.length() >= cap) { http.end(); *status = -1; return false; }
            memcpy(resp, s.c_str(), s.length() + 1);
        }
        http.end();
        return *status > 0;
    }
    if (!position_uplink_net_available()) return false;
    return position_uplink_post(MODE_PATH, body, len, status, resp, cap);
}

// Aplica as regras em vigor: só mexe no relatório de saúde quando a sensibilidade muda.
static void applyPolicy(uint32_t now) {
    const int64_t utc = device_utc_now_ms(now);
    const Mode eff = g_state.effective(utc);
    const ModePolicy pol = policyFor(eff, g_state.theftActive());
    if (pol.sensitive != g_lastSensitive) {
        health_report_set_sensitive(pol.sensitive, now);
        g_lastSensitive = pol.sensitive;
    }
    if (eff != g_lastEffective) {
        Serial.printf("[MODO] em vigor: %s%s\n", modeStr(eff),
                      (eff == Mode::PROTECTED && g_state.serverMode() != Mode::PROTECTED) ? " (prazo terminado)" : "");
        g_lastEffective = eff;
    }
}

void mode_service_begin(uint32_t now) {
    loadFromNvs();
    g_poller.begin(now);
    g_lastCheckMs = now;
    applyPolicy(now);
}

void mode_service_tick(uint32_t now) {
    // Prazo: verificado a cada 10 s, mesmo sem rede.
    if ((uint32_t)(now - g_lastCheckMs) >= 10000UL) { g_lastCheckMs = now; applyPolicy(now); }
    if (!g_poller.due(now)) return;

    char body[112];
    size_t len = buildModeRequestBody(g_state.hasVersion(), g_state.version(), body, sizeof(body));
    // Imobilizador: versão do pedido aplicada e estado do relé (sem imobilizador ligado, nada é acrescentado).
    if (len > 0) { immob_service_append_report(body, sizeof(body)); len = strlen(body); }
    // Estática (fora da pilha): com 4 telemóveis autorizados ("phoneKeys") a resposta tem ~700 bytes.
    static char resp[MODE_RESP_MAX];
    int status = 0;
    const bool ok = len > 0 && post(body, len, &status, resp, sizeof(resp));
    ModeCommand cmd;
    const bool parsed = ok && status >= 200 && status < 300 && parseModeResponse(resp, strlen(resp), &cmd);
    g_poller.onResult(now, ok, status, parsed);
    if (!parsed) {
        Serial.printf("[MODO] pedido sem efeito (http=%d)%s\n", status, g_poller.blocked() ? ": token recusado, parado ate reiniciar" : "");
        return;
    }
    // Lista de telemóveis autorizados como chave (só com PHONEKEY_ENABLED; campo ausente = mantém a lista).
    phonekey_service_apply_server(resp, strlen(resp));
    // Pedido de bloqueio do arranque ("immobilizer"; ausente = mantém o que tinha).
    immob_service_apply_server(resp, strlen(resp));
    if (g_state.apply(cmd)) {
        saveToNvs();
        Serial.printf("[MODO] recebido: %s v%lu prazo=%lld roubo=%d\n", modeStr(cmd.mode), (unsigned long)cmd.version,
                      (long long)cmd.expiresAtMs, (int)cmd.theftActive);
        // O servidor fica a saber já que esta versão foi aplicada (no pedido seguinte).
    }
    applyPolicy(now);
}

#else  // NATIVE_TEST: sem rede nem NVS; a lógica é testada em lib/sxnet (test_modes.cpp).

void mode_service_begin(uint32_t now) { g_poller.begin(now); g_lastCheckMs = now; (void)g_lastSensitive; (void)g_lastEffective; }
void mode_service_tick(uint32_t) {}

#endif

// Regras e modo em vigor (o prazo conta com a hora do GNSS ou da rede; sem hora, o modo recebido).
#ifndef NATIVE_TEST
static int64_t utcNow(uint32_t now) { return device_utc_now_ms(now); }
#else
static int64_t utcNow(uint32_t) { return 0; }
#endif

sxn::ModePolicy mode_service_policy(uint32_t now) { return g_state.policy(utcNow(now)); }
sxn::Mode mode_service_mode(uint32_t now) { return g_state.effective(utcNow(now)); }
bool mode_service_theft_active() { return g_state.theftActive(); }
