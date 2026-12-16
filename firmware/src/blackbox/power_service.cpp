#include "power_service.h"
#include "config.h"
#include <sxs_power.h>

using namespace sxs;

static uint32_t g_awakeSinceMs = 0;
static uint32_t g_lastCheckMs = 0;

#ifndef NATIVE_TEST
#include <Arduino.h>
#include <WiFi.h>
#include "esp_sleep.h"
#include "sense_service.h"
#include "jamming_service.h"
#include "mode_service.h"
#include "immob_service.h"
#include "health_report.h"
#include "position_uplink.h"
#include "modem_io.h"

static PowerReason g_lastReason = PowerReason::BOOT_GRACE;

// Porque acordou (para o registo no monitor série).
static const char* wakeCauseStr() {
    switch (esp_sleep_get_wakeup_cause()) {
        case ESP_SLEEP_WAKEUP_TIMER: return "relogio (relatorio de saude)";
        case ESP_SLEEP_WAKEUP_EXT1:  return "acelerometro ou caixa";
        case ESP_SLEEP_WAKEUP_UNDEFINED: return "arranque normal";
        default: return "outro";
    }
}

void power_service_begin(uint32_t now) {
    g_awakeSinceMs = now;
    g_lastCheckMs = now;
    Serial.printf("[ENERGIA] acordou por: %s; sono profundo %s\n", wakeCauseStr(), POWER_SLEEP_ENABLED ? "LIGADO" : "desligado");
}

static void enterDeepSleep(uint32_t sleepMs) {
    jamming_service_prepare_sleep(millis());   // antes de desligar o modem (lê o último estado do GNSS)
    const uint64_t wakeMask = sense_prepare_sleep();
    modem_io_power_off();
    WiFi.disconnect(true);
    esp_sleep_enable_timer_wakeup((uint64_t)sleepMs * 1000ULL);
    if (wakeMask) esp_sleep_enable_ext1_wakeup(wakeMask, ESP_EXT1_WAKEUP_ANY_HIGH);
    Serial.printf("[ENERGIA] a dormir %lu s\n", (unsigned long)(sleepMs / 1000));
    Serial.flush();
    esp_deep_sleep_start();      // não volta: acordar é um arranque novo
}

void power_service_tick(uint32_t now) {
    if ((uint32_t)(now - g_lastCheckMs) < POWER_CHECK_MS) return;
    g_lastCheckMs = now;
    PowerInputs in;
    in.nowMs = now;
    in.awakeSinceMs = g_awakeSinceMs;
    in.ignition = sense_ignition_state();
    in.lastActivityMs = sense_last_activity_ms();
    in.tamperOpen = sense_tamper_open();
    in.theftActive = mode_service_theft_active();
    // Imobilizador à espera de poder bloquear o arranque também conta: o prazo de 1 a 5 min tem de correr acordado.
    in.episodeActive = jamming_service_episode_active() || sense_obd_session_active() || immob_service_arming();
    in.pendingUploads = position_uplink_pending();
    in.netAvailable = WiFi.status() == WL_CONNECTED || position_uplink_net_available();
    in.msUntilNextReport = health_report_ms_until_due(now);
    in.supplyMv = sense_supply_mv();
    const PowerDecision d = decidePower(in);
    if (d.reason != g_lastReason) {
        Serial.printf("[ENERGIA] %s%s%s\n", d.sleep ? "pode dormir: " : "acordado: ", powerReasonStr(d.reason),
                      d.lowSupply ? " (bateria do carro fraca)" : "");
        g_lastReason = d.reason;
    }
#if POWER_SLEEP_ENABLED
    if (d.sleep) enterDeepSleep(d.sleepMs);
#else
    (void)&enterDeepSleep;
#endif
}

#else  // NATIVE_TEST: sem sono; a decisão é testada em lib/sxsense (test_power.cpp).

void power_service_begin(uint32_t now) { g_awakeSinceMs = now; g_lastCheckMs = now; }
void power_service_tick(uint32_t) {}

#endif
