#include "immob_service.h"
#include "config.h"
#include <sxs_immob.h>

using namespace sxs;

#if IMMOB_ENABLED && !defined(NATIVE_TEST)
#include <Arduino.h>
#include <Preferences.h>
#include <stdio.h>
#include "event.h"
#include "event_store.h"
#include "health_report.h"
#include "sense_service.h"
#include "gnss_service.h"
#include "mode_service.h"

static ImmobController g_ctl;
static bool g_requested = false;
static uint32_t g_version = 0;
static bool g_ownerAuth = false;
static bool g_arming = false;
static uint32_t g_lastTickMs = 0;

static void loadFromNvs() {
    Preferences prefs;
    if (!prefs.begin(NVS_NS_IMMOB, true)) return;
    ImmobRecord r;
    const size_t n = prefs.getBytes("st", &r, sizeof(r));
    g_requested = prefs.getBool("req", false);
    g_version = prefs.getUInt("ver", 0);
    prefs.end();
    if (n == sizeof(r)) g_ctl.fromRecord(r);
}

static void saveToNvs() {
    Preferences prefs;
    if (!prefs.begin(NVS_NS_IMMOB, false)) { Serial.println("[IMOB] NVS indisponivel: estado nao guardado"); return; }
    const ImmobRecord r = g_ctl.toRecord();
    prefs.putBytes("st", &r, sizeof(r));
    prefs.putBool("req", g_requested);
    prefs.putUInt("ver", g_version);
    prefs.end();
}

// Impulso numa bobina do relé biestável. Sem pinos definidos: só regista (bancada).
static void pulse(int pin) {
    if (pin < 0) { Serial.println("[IMOB] pino do rele por definir: impulso nao enviado"); return; }
    digitalWrite(pin, HIGH);
    delay(IMMOB_PULSE_MS);
    digitalWrite(pin, LOW);
}

static void record(DeviceIdentity* id, bool locked, const ImmobOutput& o, uint32_t now) {
    const int64_t ts = device_utc_now_ms(now);
    if (ts <= 0) { Serial.println("[IMOB] sem hora valida: evento nao registado"); return; }
    char meta[96];
    const int w = snprintf(meta, sizeof(meta), "{\"source\":\"%s\",\"door\":%s}",
                           immobReasonStr(o.reason), o.doorOpened ? "true" : "false");
    EventCreateParams p;
    p.type = locked ? EventType::IMMOBILIZER_LOCKED : EventType::IMMOBILIZER_UNLOCKED;
    p.deviceTimestampMs = ts;
    p.metadataJson = (w > 0 && (size_t)w < sizeof(meta)) ? meta : nullptr;
    uint32_t fileSeq = 0;
    const StoreResult r = event_store_create(id, &p, &fileSeq);
    Serial.printf("[IMOB] %s %s registado=%d\n", eventTypeStr(p.type), meta, (int)r);
}

void immob_service_begin(uint32_t now) {
    if (IMMOB_SET_PIN >= 0) { pinMode(IMMOB_SET_PIN, OUTPUT); digitalWrite(IMMOB_SET_PIN, LOW); }
    if (IMMOB_RESET_PIN >= 0) { pinMode(IMMOB_RESET_PIN, OUTPUT); digitalWrite(IMMOB_RESET_PIN, LOW); }
    loadFromNvs();
    g_lastTickMs = now;
    Serial.printf("[IMOB] arranque: rele %s, pedido=%d v%lu\n", g_ctl.locked() ? "BLOQUEADO" : "livre",
                  (int)g_requested, (unsigned long)g_version);
}

void immob_service_tick(DeviceIdentity* id, bool allowEvents, uint32_t now) {
    if ((uint32_t)(now - g_lastTickMs) < IMMOB_UPDATE_MS) return;
    g_lastTickMs = now;
    ImmobInputs in;
    in.nowMs = now;
    in.requested = g_requested;
    in.requestVersion = g_version;
    in.workshop = mode_service_mode(now) == sxn::Mode::WORKSHOP;
    in.ignition = sense_ignition_state();
    in.lastMotionMs = sense_last_activity_ms();
    const sxg::GnssFix* f = gnss_service_last_fix();
    uint32_t age = 0;
    if (f && f->hasSpeed && gnss_service_last_good_age_ms(now, &age) && age <= 5000) { in.hasSpeed = true; in.speedKmh = f->speedKmh; }
    in.ownerAuth = g_ownerAuth;
    g_ownerAuth = false;
    const ImmobOutput o = g_ctl.update(in);
    g_arming = o.arming;
    if (o.action == ImmobAction::NONE) return;
    const bool locked = o.action == ImmobAction::LOCK;
    // Relé biestável: um impulso de "libertar" com o relé já livre não faz nada (caso do dono no carro).
    pulse(locked ? IMMOB_SET_PIN : IMMOB_RESET_PIN);
    saveToNvs();
    if (allowEvents) record(id, locked, o, now);
}

void immob_service_apply_server(const char* json, size_t len) {
    bool lock = false; uint32_t version = 0;
    if (!parseImmobCommand(json, len, &lock, &version)) return;
    if (lock == g_requested && version == g_version) return;
    g_requested = lock;
    g_version = version;
    saveToNvs();
    Serial.printf("[IMOB] pedido do servidor: %s v%lu\n", lock ? "bloquear" : "libertar", (unsigned long)version);
}

void immob_service_append_report(char* body, size_t cap) {
    if (!appendImmobReport(body, cap, g_ctl.seenVersion(), g_ctl.locked()))
        Serial.println("[IMOB] relatorio nao coube no pedido de modo");
}

void immob_service_note_access(uint32_t now) { g_ctl.noteAccess(now); }
void immob_service_note_owner_auth(uint32_t) { g_ownerAuth = true; }
bool immob_service_arming() { return g_arming; }

#else  // Imobilizador desligado (ou testes nativos: a lógica é testada em lib/sxsense, test_immob.cpp).
void immob_service_begin(uint32_t) {}
void immob_service_tick(DeviceIdentity*, bool, uint32_t) {}
void immob_service_apply_server(const char*, size_t) {}
void immob_service_append_report(char*, size_t) {}
void immob_service_note_access(uint32_t) {}
void immob_service_note_owner_auth(uint32_t) {}
bool immob_service_arming() { return false; }
#endif
