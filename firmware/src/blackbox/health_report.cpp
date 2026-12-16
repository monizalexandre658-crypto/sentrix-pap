#include "health_report.h"
#include "config.h"
#include <sxn_health.h>

using namespace sxn;

static HealthScheduler g_sched;

uint32_t health_report_ms_until_due(uint32_t now) {
    const int32_t left = (int32_t)(g_sched.nextDueMs() - now);
    return left > 0 ? (uint32_t)left : 0;
}

#ifndef NATIVE_TEST
#include <Arduino.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <sxg_modem.h>
#include <sxn_positions.h>
#include "modem_io.h"
#include "gnss_service.h"
#include "position_uplink.h"
#include "storage.h"
#include "sync.h"
#include "sense_service.h"

static const char* modeName() { return g_sched.sensitive() ? "SENSITIVE" : "NORMAL"; }

// Hora UTC: GNSS (referência da última posição) ou, sem ela, o relógio da rede móvel (NITZ).
int64_t device_utc_now_ms(uint32_t now) {
    const int64_t g = gnss_service_utc_now_ms(now);
    if (g > 0) return g;
    if (!modem_io_ready()) return 0;
    sxg::GnssModem at(modem_io());
    char line[64];
    if (at.command("AT+CCLK?", "+CCLK:", line, sizeof(line), 2000) != sxg::AtResult::OK) return 0;
    return parseCclkUtcMs(line);
}

static void fillSnapshot(const DeviceIdentity* id, uint32_t now, HealthSnapshot* h) {
    if (modem_io_ready()) {
        sxg::GnssModem at(modem_io());
        char line[96];
        if (at.command("AT+CSQ", "+CSQ:", line, sizeof(line), 2000) == sxg::AtResult::OK) h->csq = parseCsq(line);
        int reg = -1;
        if (at.command("AT+CEREG?", "+CEREG:", line, sizeof(line), 2000) == sxg::AtResult::OK) reg = parseRegistration(line);
        if (reg != 1 && at.command("AT+CGREG?", "+CGREG:", line, sizeof(line), 2000) == sxg::AtResult::OK) {
            const int r2 = parseRegistration(line);
            if (r2 >= 0) reg = r2;
        }
        h->registered = (int8_t)reg;
    }
    const sxg::GnssFix* fix = gnss_service_last_fix();
    // "Tem posição agora" = a última posição boa tem menos de 30 s (o mesmo critério do GNSS_LOST).
    const int64_t utc = gnss_service_utc_now_ms(now);
    h->gnssFix = (fix && utc > 0 && utc - fix->utcMs < 30000) ? 1 : 0;
    if (fix) h->gnssSatellites = fix->satellites();
    // pendingEvents fica de fora: contar exige ler todos os ficheiros de eventos (até 4096) e um buffer
    // estático de 16 KB (event_store_count_by_state). Só com um contador mantido pela caixa negra.
    h->pendingPositions = (int64_t)position_uplink_pending();
    h->storageUsedPct = storage_info().usedPercent;
    h->uptimeSec = (int64_t)(millis() / 1000UL);
    if (id) h->bootCount = id->bootCounter;
    h->firmwareVersion = FIRMWARE_VERSION;
    h->mode = modeName();
    // Tensão da alimentação do veículo (sensor da etapa 4; -1 = desligado ou sem leitura → fica de fora).
    h->supplyMv = sense_supply_mv();
    // batteryMv (bateria de reserva do dispositivo): por medir — o pino do ADC da bateria na placa está por confirmar.
}

static bool post(const char* body, size_t len, int* status) {
    if (WiFi.status() == WL_CONNECTED) {
        HTTPClient http;
        http.begin(String(BACKEND_BASE_URL) + HEARTBEAT_PATH);
        http.addHeader("Content-Type", "application/json");
        http.addHeader("Authorization", String("Bearer ") + sync_device_token());
        http.setTimeout(BACKEND_TIMEOUT_MS);
        *status = http.POST((uint8_t*)body, len);
        http.end();
        return *status > 0;
    }
    char resp[256];
    return position_uplink_post(HEARTBEAT_PATH, body, len, status, resp, sizeof(resp));
}

void health_report_begin(uint32_t now) {
    g_sched.begin(now);
    // Relógio do modem acertado pela rede (NITZ), usado quando ainda não há hora do GNSS.
    if (modem_io_ready()) {
        sxg::GnssModem at(modem_io());
        char line[32];
        at.command("AT+CTZU=1", "OK", line, sizeof(line), 2000);
    }
}

void health_report_set_sensitive(bool s, uint32_t now) { g_sched.setSensitive(s, now); }

void health_report_tick(const DeviceIdentity* id, uint32_t now) {
    if (!g_sched.due(now)) return;
    if (WiFi.status() != WL_CONNECTED && !position_uplink_net_available()) { g_sched.onResult(now, HealthSendResult::TRANSPORT_ERROR, 0); return; }
    const int64_t utc = device_utc_now_ms(now);
    if (utc <= 0) { Serial.println("[SAUDE] sem hora valida (GNSS/rede): relatorio adiado"); g_sched.onNoTime(now); return; }
    char iso[32]; isoTimestamp(utc, iso);
    HealthSnapshot h; fillSnapshot(id, now, &h);
    const uint32_t declare = g_sched.intervalToDeclareSec();
    char body[512];
    const size_t len = buildHeartbeatBody(iso, declare, h, body, sizeof(body));
    if (len == 0) { g_sched.onResult(now, HealthSendResult::REJECTED, declare); return; }
    int status = 0;
    const bool ok = post(body, len, &status);
    const HealthSendResult r = classifyHeartbeatStatus(ok, status);
    g_sched.onResult(now, r, declare);
    Serial.printf("[SAUDE] relatorio http=%d resultado=%d intervalo=%us csq=%d registado=%d\n",
                  status, (int)r, (unsigned)declare, (int)h.csq, (int)h.registered);
}

#else  // NATIVE_TEST: sem rede; a lógica é testada em lib/sxnet (test_health.cpp).

void health_report_begin(uint32_t now) { g_sched.begin(now); }
void health_report_set_sensitive(bool s, uint32_t now) { g_sched.setSensitive(s, now); }
void health_report_tick(const DeviceIdentity*, uint32_t) {}
int64_t device_utc_now_ms(uint32_t) { return 0; }

#endif
