#include "gnss_service.h"
#include "config.h"
#include "event_store.h"
#include <sxg_modem.h>
#include <string.h>

using namespace sxg;

static Tracker g_tracker;
static bool g_started = false;
static uint32_t g_lastGoodAtMs = 0;
static bool g_everResponded = false;
static uint32_t g_lastResponseMs = 0;
static bool g_hasTimeRef = false;
static int64_t g_timeRefUtcMs = 0;
static uint32_t g_timeRefAtMs = 0;

const GnssFix* gnss_service_last_fix() {
    return g_tracker.hasLastGood() ? &g_tracker.lastGood() : nullptr;
}

bool gnss_service_last_good_age_ms(uint32_t nowMs, uint32_t* ageMs) {
    if (!g_tracker.hasLastGood()) return false;
    if (ageMs) *ageMs = (uint32_t)(nowMs - g_lastGoodAtMs);
    return true;
}

bool gnss_service_receiver_responding(uint32_t nowMs) {
    return g_everResponded && (uint32_t)(nowMs - g_lastResponseMs) <= 5000;
}

int64_t gnss_service_utc_now_ms(uint32_t nowMs) {
    if (!g_hasTimeRef) return 0;
    return g_timeRefUtcMs + (int64_t)(uint32_t)(nowMs - g_timeRefAtMs);
}

// Regista GNSS_LOST / GNSS_RECOVERED. Sem nenhuma hora de referência (nunca houve posição com hora válida)
// o evento não é criado: o backend recusa eventos sem data. Fica registado no monitor série.
static void record_event(DeviceIdentity* identity, GnssEvent ev, Quality q, uint32_t nowMs) {
    const int64_t ts = gnss_service_utc_now_ms(nowMs);
    if (ts == 0) {
#ifndef NATIVE_TEST
        Serial.printf("[GNSS] evento %s sem hora de referencia: nao registado\n", ev == GnssEvent::LOST ? "LOST" : "RECOVERED");
#endif
        return;
    }
    char meta[256];
    if (formatEventMetadata(g_tracker, q, meta, sizeof(meta)) == 0) meta[0] = '\0';
    EventCreateParams p;
    p.type = ev == GnssEvent::LOST ? EventType::GNSS_LOST : EventType::GNSS_RECOVERED;
    p.deviceTimestampMs = ts;
    p.metadataJson = meta[0] ? meta : nullptr;
    uint32_t fileSeq = 0;
    StoreResult r = event_store_create(identity, &p, &fileSeq);
#ifndef NATIVE_TEST
    Serial.printf("[GNSS] evento %s registado=%d fileSeq=%u\n", eventTypeStr(p.type), (int)r, fileSeq);
#else
    (void)r;
#endif
}

#ifndef NATIVE_TEST
#include <Arduino.h>
#include "modem_io.h"
#include "position_uplink.h"

// O GNSS usa a UART partilhada do modem (modem_io), também usada pelo envio de dados.
static GnssModem* g_modem = nullptr;

bool gnss_service_begin() {
    if (!modem_io_begin()) { Serial.println("[GNSS] modem sem resposta"); return false; }
    static GnssModem modem(modem_io());
    g_modem = &modem;
    const AtResult r = g_modem->start();
    g_started = (r == AtResult::OK);
    Serial.printf("[GNSS] arranque standalone: %s\n", g_started ? "OK" : "FALHOU");
    return g_started;
}

void gnss_service_tick(DeviceIdentity* identity, bool allowEvents) {
    if (!g_started || !g_modem) return;
    const uint32_t now = millis();
    GnssFix fix;
    ParseResult pr = ParseResult::MALFORMED;
    const AtResult r = g_modem->query(&fix, &pr);
    const bool have = (r == AtResult::OK && pr == ParseResult::OK);
    if (r == AtResult::OK && (pr == ParseResult::OK || pr == ParseResult::NO_FIX)) {
        g_everResponded = true;
        g_lastResponseMs = now;
    }
    TrackerOutput out = g_tracker.update(now, have ? &fix : nullptr);
    if (out.accepted) {
        g_lastGoodAtMs = now;
        g_hasTimeRef = true; g_timeRefUtcMs = fix.utcMs; g_timeRefAtMs = now;
    }
    if (out.record) position_uplink_record(fix);   // histórico de posições (caixa negra, enviado depois)
    if (out.jumpRejected) Serial.println("[GNSS] posicao rejeitada: salto impossivel");
    if (out.event != GnssEvent::NONE && allowEvents) record_event(identity, out.event, out.quality, now);
}

#else  // NATIVE_TEST: sem UART; o serviço não arranca (a lógica é testada em lib/sxgnss).

bool gnss_service_begin() { g_started = false; return false; }
void gnss_service_tick(DeviceIdentity*, bool) {
    (void)g_started; (void)g_lastGoodAtMs; (void)&record_event; (void)g_everResponded; (void)g_lastResponseMs;
}

#endif
