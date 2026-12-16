#include "jamming_service.h"
#include "config.h"
#include <sxn_jamming.h>

using namespace sxn;

static const uint32_t JAM_SAMPLE_MS = 10000;

static JamDetector g_detector;
static uint32_t g_lastSampleMs = 0;
static bool g_started = false;
static uint32_t g_beginMs = 0;

bool jamming_service_episode_active() { return g_detector.inEpisode(); }

#ifndef NATIVE_TEST
#include <Arduino.h>
#include "esp_sleep.h"
#include <sxg_modem.h>
#include <sxn_health.h>
#include "modem_io.h"
#include "gnss_service.h"
#include "health_report.h"
#include "event_store.h"
#include "sense_service.h"
#include "esp_attr.h"

// Sobrevive ao sono profundo (não a um corte de alimentação nem a um arranque normal).
RTC_DATA_ATTR static SleepCarry g_carry;
static SleepCarry g_wakeCarry;       // cópia lida ao arrancar

static void readCell(CellSample* c) {
    if (!modem_io_ready()) return;                 // registered = -1: o detetor ignora a amostra
    sxg::GnssModem at(modem_io());
    char line[128];
    if (at.command("AT+CPSI?", "+CPSI:", line, sizeof(line), 2000) == sxg::AtResult::OK) parseCpsi(line, c);
    if (at.command("AT+CSQ", "+CSQ:", line, sizeof(line), 2000) == sxg::AtResult::OK) {
        const int csq = parseCsq(line);
        c->csq = (int16_t)csq;
        if (c->rssiDbm10 == SIG_UNKNOWN) c->rssiDbm10 = csqToDbm10(csq);   // sem LTE: RSSI pelo CSQ
    }
    int reg = -1;
    if (at.command("AT+CEREG?", "+CEREG:", line, sizeof(line), 2000) == sxg::AtResult::OK) reg = parseRegistration(line);
    if (reg != 1 && at.command("AT+CGREG?", "+CGREG:", line, sizeof(line), 2000) == sxg::AtResult::OK) {
        const int r2 = parseRegistration(line);
        if (r2 >= 0) reg = r2;
    }
    c->registered = (int8_t)reg;
}

static void readGnss(uint32_t now, GnssStatus* g) {
    uint32_t age = 0;
    if (!gnss_service_last_good_age_ms(now, &age)) return;
    const sxg::GnssFix* fix = gnss_service_last_fix();
    if (!fix) return;
    g->everGood = true;
    g->lastGoodAgeMs = age;
    g->lastGoodSatellites = fix->satellites();
    g->hasSpeed = fix->hasSpeed;
    g->lastGoodSpeedKmh = fix->speedKmh;
}

void jamming_service_prepare_sleep(uint32_t now) {
    VehicleContext v;
    v.known = sense_vehicle_context(now, &v.ignitionOn, &v.moving, &v.parkedForMs);
    uint32_t age = 0;
    int32_t goodAge = -1;
    uint16_t sats = 0;
    const sxg::GnssFix* fix = gnss_service_last_fix();
    if (fix && gnss_service_last_good_age_ms(now, &age)) {
        goodAge = age > 0x7FFFFFFFu ? 0x7FFFFFFF : (int32_t)age;
        sats = fix->satellites();
    }
    g_carry = makeSleepCarry(g_wakeCarry, goodAge, sats, v, now - g_beginMs);
    Serial.printf("[BLOQUEIO] antes de dormir: ceu %s, parado %s (%lu s)\n", g_carry.skyGood ? "limpo" : "desconhecido",
                  g_carry.parked ? "sim" : "nao", (unsigned long)(g_carry.parkedForMs / 1000));
}

static void record(DeviceIdentity* id, const JamOutput& o, const CellSample& c, const GnssStatus& g, uint32_t now) {
    const int64_t ts = device_utc_now_ms(now);
    if (ts <= 0) {
        Serial.printf("[BLOQUEIO] evento sem hora valida (GNSS/rede): nao registado\n");
        return;
    }
    char meta[384];
    if (buildJamMetadata(o, c, g, meta, sizeof(meta)) == 0) meta[0] = '\0';
    EventCreateParams p;
    p.type = o.event == JamEvent::CLEARED ? EventType::JAMMING_CLEARED : EventType::JAMMING_SUSPECTED;
    p.deviceTimestampMs = ts;
    p.metadataJson = meta[0] ? meta : nullptr;
    uint32_t fileSeq = 0;
    const StoreResult r = event_store_create(id, &p, &fileSeq);
    Serial.printf("[BLOQUEIO] %s %s registado=%d fileSeq=%u\n", eventTypeStr(p.type), meta, (int)r, (unsigned)fileSeq);
}

void jamming_service_begin(uint32_t now) {
    g_started = true;
    g_lastSampleMs = now;
    g_beginMs = now;
    // Só um despertar do sono profundo traz memória RTC válida; noutro arranque o conteúdo não conta.
    if (esp_sleep_get_wakeup_cause() != ESP_SLEEP_WAKEUP_UNDEFINED && g_carry.magic == SLEEP_CARRY_MAGIC) g_wakeCarry = g_carry;
    g_carry = SleepCarry();
}

void jamming_service_tick(DeviceIdentity* id, bool allowEvents, uint32_t now) {
    if (!g_started || (uint32_t)(now - g_lastSampleMs) < JAM_SAMPLE_MS) return;
    g_lastSampleMs = now;
    CellSample c;
    readCell(&c);
    GnssStatus g;
    readGnss(now, &g);
    g.receiverOk = gnss_service_receiver_responding(now);
    VehicleContext v;
    v.known = sense_vehicle_context(now, &v.ignitionOn, &v.moving, &v.parkedForMs);
    applyWakeCarry(g_wakeCarry, now - g_beginMs, &g, &v);
    const JamOutput o = g_detector.update(now, c, g, v);
    if (o.event == JamEvent::NONE) return;
    if (allowEvents) record(id, o, c, g, now);
    else Serial.printf("[BLOQUEIO] evento %d nivel=%s (identidade degradada: nao registado)\n", (int)o.event, jamLevelStr(o.level));
}

#else  // NATIVE_TEST: sem modem; a lógica é testada em lib/sxnet (test_jamming.cpp).

void jamming_service_begin(uint32_t now) { g_started = true; g_lastSampleMs = now; g_beginMs = now; }
void jamming_service_prepare_sleep(uint32_t) {}
void jamming_service_tick(DeviceIdentity*, bool, uint32_t) { (void)g_detector; (void)JAM_SAMPLE_MS; }

#endif
