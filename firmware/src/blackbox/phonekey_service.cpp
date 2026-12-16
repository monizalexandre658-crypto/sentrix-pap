#include "phonekey_service.h"
#include "config.h"

#if !defined(NATIVE_TEST) && PHONEKEY_ENABLED

#include <Arduino.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <Preferences.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#if defined(CONFIG_BLUEDROID_ENABLED)
#include <BLE2902.h>
#endif
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "esp_random.h"
#include <sxk_phonekey.h>
#include <sxk_wire.h>
#include <sxn_modes.h>
#include <sxs_can.h>
#include "event_store.h"
#include "gnss_service.h"
#include "health_report.h"
#include "mode_service.h"
#include "immob_service.h"
#include "sense_service.h"

using namespace sxk;

static KeyVerifier* g_verifier = nullptr;        // criado em begin (precisa do identificador do dispositivo)
static KeyMonitor g_monitor;
static PhoneKey g_keys[MAX_PHONES];
static uint8_t g_keyCount = 0;

static BLECharacteristic* g_challengeChar = nullptr;
static QueueHandle_t g_proofQueue = nullptr;
static volatile bool g_restartAdvertising = false;
static volatile uint8_t g_clients = 0;

static uint32_t g_lastChallengeMs = 0;
static uint32_t g_lastUpdateMs = 0;
static bool g_started = false;

struct ProofMsg { uint8_t len; uint8_t b[PROOF_WIRE_LEN]; };

// ── Bluetooth (corre na tarefa do Bluetooth: só copia para a fila; o tratamento é no loop) ──
class ProofCallbacks : public BLECharacteristicCallbacks {
    void onWrite(BLECharacteristic* c) override {
        ProofMsg m;
        const size_t n = c->getLength();
        if (n != PROOF_WIRE_LEN || !g_proofQueue) return;          // tamanho errado: ignorado já aqui
        m.len = (uint8_t)n;
        memcpy(m.b, c->getData(), n);
        xQueueSend(g_proofQueue, &m, 0);                         // fila cheia: perde-se (o telemóvel repete)
    }
};

class ServerCallbacks : public BLEServerCallbacks {
    void onConnect(BLEServer*) override { if (g_clients < 255) g_clients = (uint8_t)(g_clients + 1); g_restartAdvertising = true; }
    void onDisconnect(BLEServer*) override { if (g_clients) g_clients = (uint8_t)(g_clients - 1); g_restartAdvertising = true; }
};

// ── NVS ──
static void loadKeys() {
    Preferences prefs;
    if (!prefs.begin(NVS_NS_PHONEKEY, true)) return;
    PhoneKeysRecord r{};
    const size_t n = prefs.getBytes("pk", &r, sizeof(r));
    prefs.end();
    uint8_t count = 0;
    if (n == sizeof(r) && fromRecord(r, g_keys, &count)) {
        g_keyCount = count;
        Serial.printf("[CHAVE] da NVS: %u telemovel(eis)\n", (unsigned)count);
    } else if (n) {
        Serial.println("[CHAVE] registo da NVS invalido: ignorado");
    }
}

static void saveKeys() {
    Preferences prefs;
    if (!prefs.begin(NVS_NS_PHONEKEY, false)) { Serial.println("[CHAVE] NVS indisponivel: lista nao guardada"); return; }
    const PhoneKeysRecord r = toRecord(g_keys, g_keyCount);
    prefs.putBytes("pk", &r, sizeof(r));
    prefs.end();
}

// ── Eventos ──
static EventType eventTypeFor(KeyEvent e) {
    switch (e) {
        case KeyEvent::IGNITION_WITHOUT_KEY: return EventType::IGNITION_WITHOUT_KEY;
        case KeyEvent::PHONE_FORGOTTEN:      return EventType::PHONE_FORGOTTEN;
        case KeyEvent::PHONE_LEFT_MOVING:    return EventType::PHONE_LEFT_MOVING;
        case KeyEvent::RELAY_SUSPECTED:      return EventType::RELAY_SUSPECTED;
        case KeyEvent::MOVING_WITHOUT_KEY:   return EventType::MOVING_WITHOUT_KEY;
        default:                             return EventType::UNKNOWN;
    }
}

static void record(DeviceIdentity* id, const KeyOutput& o, const CarState& car, uint32_t now) {
    const EventType type = eventTypeFor(o.event);
    if (type == EventType::UNKNOWN) return;
    const int64_t ts = device_utc_now_ms(now);
    if (ts <= 0) { Serial.printf("[CHAVE] %s sem hora valida: nao registado\n", eventTypeStr(type)); return; }
    const sxn::ModePolicy pol = mode_service_policy(now);
    const bool alert = keyEventAlert(o.event, pol.alertOnIgnition, pol.alertOnMovement);
    char meta[224];
    int w = car.hasFix
        ? snprintf(meta, sizeof(meta), "{\"source\":\"PHONE_KEY\",\"ownerPresent\":%s,\"ignition\":%d,\"speedKmh\":%.1f}",
                   o.ownerPresent ? "true" : "false", car.ignition, (double)car.speedKmh)
        : snprintf(meta, sizeof(meta), "{\"source\":\"PHONE_KEY\",\"ownerPresent\":%s,\"ignition\":%d}",
                   o.ownerPresent ? "true" : "false", car.ignition);
    if (w < 0 || (size_t)w >= sizeof(meta) ||
        !sxs::appendModeAlert(meta, sizeof(meta), sxn::modeStr(mode_service_mode(now)), alert))
        meta[0] = '\0';
    EventCreateParams p;
    p.type = type;
    p.deviceTimestampMs = ts;
    p.metadataJson = meta[0] ? meta : nullptr;
    uint32_t fileSeq = 0;
    const StoreResult r = event_store_create(id, &p, &fileSeq);
    Serial.printf("[CHAVE] %s %s registado=%d fileSeq=%u\n", eventTypeStr(type), meta, (int)r, (unsigned)fileSeq);
}

// ── Estado do carro (sensores + GNSS) ──
static CarState carState(uint32_t now) {
    CarState c;
    bool ign = false, moving = false;
    uint32_t parked = 0;
    if (sense_vehicle_context(now, &ign, &moving, &parked)) { c.ignition = ign ? 1 : 0; c.moving = moving; }
    else c.ignition = sense_ignition_state();                    // só a tensão (ou -1)
    const sxg::GnssFix* f = gnss_service_last_fix();
    uint32_t age = 0;
    if (f && gnss_service_last_good_age_ms(now, &age) && age <= PHONEKEY_FIX_MAX_AGE_MS) {
        c.hasFix = true;
        c.latE7 = (int32_t)lround(f->latDeg * 1e7);
        c.lonE7 = (int32_t)lround(f->lonDeg * 1e7);
        // Precisão aproximada: HDOP × 5 m (sem HDOP, 25 m), limitada a 1 km.
        const float acc = f->hasHdop ? f->hdop * 5.0f : 25.0f;
        c.accuracyM = (uint16_t)(acc > 1000.0f ? 1000.0f : (acc < 1.0f ? 1.0f : acc));
        c.speedKmh = f->hasSpeed ? f->speedKmh : 0.0f;
    }
    return c;
}

static void publishChallenge(uint32_t now) {
    uint8_t nonce[NONCE_LEN];
    esp_fill_random(nonce, sizeof(nonce));                       // gerador por hardware (com o rádio ligado)
    const Challenge ch = g_verifier->issue(now, nonce);
    uint8_t wire[CHALLENGE_WIRE_LEN];
    encodeChallenge(ch, wire);
    g_challengeChar->setValue(wire, sizeof(wire));
    if (g_clients) g_challengeChar->notify();
}

static void handleProofs(uint32_t now) {
    ProofMsg m;
    while (xQueueReceive(g_proofQueue, &m, 0) == pdTRUE) {
        ProofPacket p;
        if (!decodeProof(m.b, m.len, &p)) { Serial.println("[CHAVE] prova mal formada"); continue; }
        const VerifyResult r = g_verifier->verify(now, p.phoneId, p.kind, p.ctx, p.tag);
        if (r != VerifyResult::OK) {
            Serial.printf("[CHAVE] prova recusada: telemovel=%u tipo=%c %s\n", (unsigned)p.phoneId, (char)p.kind, verifyResultStr(r));
            continue;
        }
        g_monitor.onProof(now, p.kind, p.ctx);
        // Imobilizador: a prova de dono (AUTH) desbloqueia o arranque, mesmo sem rede.
        if (p.kind == ProofKind::AUTH) immob_service_note_owner_auth(now);
        Serial.printf("[CHAVE] prova aceite: telemovel=%u tipo=%c\n", (unsigned)p.phoneId, (char)p.kind);
        // Desafio usado: publica já outro (o telemóvel não tem de esperar pelos 5 s).
        publishChallenge(now);
        g_lastChallengeMs = now;
    }
}

void phonekey_service_begin(const DeviceIdentity* identity, uint32_t now) {
    uint8_t devId[DEVICE_ID_LEN];
    deviceIdFromSerial(identity ? identity->serial : "", devId);
    g_verifier = new KeyVerifier(devId);
    loadKeys();
    g_verifier->setPhones(g_keys, g_keyCount);

    g_proofQueue = xQueueCreate(4, sizeof(ProofMsg));
    char name[24];
    const char* s = identity ? identity->serial : "";
    const size_t sl = strlen(s);
    snprintf(name, sizeof(name), "SentriX-%.4s", sl > 4 ? s + sl - 4 : s);
    BLEDevice::init(name);
    BLEServer* server = BLEDevice::createServer();
    server->setCallbacks(new ServerCallbacks());
    BLEService* svc = server->createService(PHONEKEY_BLE_SERVICE_UUID);
    g_challengeChar = svc->createCharacteristic(PHONEKEY_BLE_CHALLENGE_UUID,
        BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
#if defined(CONFIG_BLUEDROID_ENABLED)
    g_challengeChar->addDescriptor(new BLE2902());          // NimBLE cria este descritor sozinho
#endif
    BLECharacteristic* proof = svc->createCharacteristic(PHONEKEY_BLE_PROOF_UUID, BLECharacteristic::PROPERTY_WRITE);
    proof->setCallbacks(new ProofCallbacks());
    svc->start();
    BLEAdvertising* adv = BLEDevice::getAdvertising();
    adv->addServiceUUID(PHONEKEY_BLE_SERVICE_UUID);
    adv->setScanResponse(true);
    BLEDevice::startAdvertising();

    publishChallenge(now);
    g_lastChallengeMs = now;
    g_lastUpdateMs = now;
    g_started = true;
    Serial.printf("[CHAVE] Bluetooth ligado: %s, %u telemovel(eis) autorizado(s)\n", name, (unsigned)g_keyCount);
}

void phonekey_service_tick(DeviceIdentity* identity, bool allowEvents, uint32_t now) {
    if (!g_started) return;
    if (g_restartAdvertising) { g_restartAdvertising = false; BLEDevice::startAdvertising(); }
    handleProofs(now);
    if ((uint32_t)(now - g_lastChallengeMs) >= PHONEKEY_CHALLENGE_MS) { g_lastChallengeMs = now; publishChallenge(now); }
    if ((uint32_t)(now - g_lastUpdateMs) < PHONEKEY_UPDATE_MS) return;
    g_lastUpdateMs = now;
    const CarState car = carState(now);
    const KeyOutput o = g_monitor.update(now, car, g_keyCount > 0);
    if (o.event != KeyEvent::NONE && allowEvents) record(identity, o, car, now);
}

void phonekey_service_apply_server(const char* json, size_t len) {
    if (!g_started) return;
    PhoneKey keys[MAX_PHONES];
    uint8_t count = 0;
    bool present = false;
    if (!parsePhoneKeys(json, len, keys, MAX_PHONES, &count, &present)) {
        Serial.println("[CHAVE] lista do servidor invalida: mantida a atual");
        return;
    }
    if (!present) return;
    const PhoneKeysRecord a = toRecord(g_keys, g_keyCount), b = toRecord(keys, count);
    if (memcmp(&a, &b, sizeof(a)) == 0) return;                  // sem mudança: não gasta a NVS
    for (uint8_t i = 0; i < count; ++i) g_keys[i] = keys[i];
    g_keyCount = count;
    g_verifier->setPhones(g_keys, g_keyCount);
    saveKeys();
    Serial.printf("[CHAVE] lista do servidor: %u telemovel(eis)\n", (unsigned)count);
}

uint8_t phonekey_service_phone_count() { return g_keyCount; }

#else  // desligado (ou nativo): a lógica é testada em lib/sxkey (test_phonekey.cpp).

void phonekey_service_begin(const DeviceIdentity*, uint32_t) {}
void phonekey_service_tick(DeviceIdentity*, bool, uint32_t) {}
void phonekey_service_apply_server(const char*, size_t) {}
uint8_t phonekey_service_phone_count() { return 0; }

#endif
