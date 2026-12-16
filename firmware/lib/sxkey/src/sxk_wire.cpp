#include "sxk_wire.h"
#include <string.h>
#include <stddef.h>
#include <ArduinoJson.h>

namespace sxk {

static void put32(uint8_t* p, uint32_t v) { p[0] = (uint8_t)(v >> 24); p[1] = (uint8_t)(v >> 16); p[2] = (uint8_t)(v >> 8); p[3] = (uint8_t)v; }
static uint32_t get32(const uint8_t* p) { return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3]; }
static uint16_t get16(const uint8_t* p) { return (uint16_t)(((uint16_t)p[0] << 8) | p[1]); }

void encodeChallenge(const Challenge& c, uint8_t out[CHALLENGE_WIRE_LEN]) {
    put32(out, c.counter);
    memcpy(out + 4, c.nonce, NONCE_LEN);
}

bool decodeProof(const uint8_t* b, size_t len, ProofPacket* out) {
    if (!b || !out || len != PROOF_WIRE_LEN) return false;
    if (b[1] != 'P' && b[1] != 'A') return false;
    if (b[2] & 0xFC) return false;                              // bits reservados
    out->phoneId = b[0];
    out->kind = (ProofKind)b[1];
    out->ctx.hasLocation = (b[2] & 1) != 0;
    out->ctx.moving = (b[2] & 2) != 0;
    out->ctx.latE7 = (int32_t)get32(b + 3);
    out->ctx.lonE7 = (int32_t)get32(b + 7);
    out->ctx.accuracyM = get16(b + 11);
    out->ctx.speedDms = get16(b + 13);
    memcpy(out->tag, b + 15, TAG_LEN);
    return true;
}

void encodeProof(const ProofPacket& p, uint8_t o[PROOF_WIRE_LEN]) {
    o[0] = p.phoneId;
    o[1] = (uint8_t)p.kind;
    o[2] = (uint8_t)((p.ctx.hasLocation ? 1 : 0) | (p.ctx.moving ? 2 : 0));
    put32(o + 3, (uint32_t)p.ctx.latE7);
    put32(o + 7, (uint32_t)p.ctx.lonE7);
    o[11] = (uint8_t)(p.ctx.accuracyM >> 8); o[12] = (uint8_t)p.ctx.accuracyM;
    o[13] = (uint8_t)(p.ctx.speedDms >> 8); o[14] = (uint8_t)p.ctx.speedDms;
    memcpy(o + 15, p.tag, TAG_LEN);
}

void deviceIdFromSerial(const char* serial, uint8_t out[DEVICE_ID_LEN]) {
    Sha256 s;
    static const char PFX[] = "SXK-DEVICE:";
    s.update((const uint8_t*)PFX, sizeof(PFX) - 1);
    if (serial) s.update((const uint8_t*)serial, strlen(serial));
    uint8_t d[SHA256_LEN];
    s.finish(d);
    memcpy(out, d, DEVICE_ID_LEN);
}

static int b64val(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

int base64Decode(const char* in, uint8_t* out, size_t cap) {
    if (!in) return -1;
    const size_t n = strlen(in);
    if (n % 4 != 0) return -1;
    size_t w = 0;
    for (size_t i = 0; i < n; i += 4) {
        int v[4];
        int pad = 0;
        for (int k = 0; k < 4; ++k) {
            const char c = in[i + k];
            if (c == '=') {
                if (i + 4 != n || k < 2) return -1;             // "=" só no fim, e no máximo 2
                v[k] = 0; ++pad;
            } else {
                if (pad) return -1;                              // nada depois de "="
                v[k] = b64val(c);
                if (v[k] < 0) return -1;
            }
        }
        const uint32_t x = ((uint32_t)v[0] << 18) | ((uint32_t)v[1] << 12) | ((uint32_t)v[2] << 6) | (uint32_t)v[3];
        const int bytes = 3 - pad;
        if (w + (size_t)bytes > cap) return -1;
        out[w++] = (uint8_t)(x >> 16);
        if (bytes > 1) out[w++] = (uint8_t)(x >> 8);
        if (bytes > 2) out[w++] = (uint8_t)x;
    }
    return (int)w;
}

bool parsePhoneKeys(const char* json, size_t len, PhoneKey* out, uint8_t cap, uint8_t* count, bool* present) {
    if (!json || !out || !count || !present) return false;
    *present = false;
    JsonDocument doc;
    if (deserializeJson(doc, json, len)) return false;
    JsonVariantConst v = doc["phoneKeys"];
    if (v.isNull()) { *count = 0; return true; }                 // campo ausente: mantém a lista
    if (!v.is<JsonArrayConst>()) return false;
    JsonArrayConst arr = v.as<JsonArrayConst>();
    if (arr.size() > cap) return false;
    PhoneKey tmp[MAX_PHONES];
    uint8_t n = 0;
    for (JsonObjectConst o : arr) {
        if (!o["index"].is<int>()) return false;
        const int idx = o["index"].as<int>();
        if (idx < 1 || idx > 255) return false;
        for (uint8_t j = 0; j < n; ++j) if (tmp[j].id == idx) return false;   // índice repetido
        const char* p = o["presenceSecret"].as<const char*>();
        const char* a = o["authSecret"].as<const char*>();
        if (base64Decode(p, tmp[n].presenceSecret, SECRET_LEN) != (int)SECRET_LEN) return false;
        if (base64Decode(a, tmp[n].authSecret, SECRET_LEN) != (int)SECRET_LEN) return false;
        tmp[n].id = (uint8_t)idx;
        ++n;
    }
    for (uint8_t i = 0; i < n; ++i) out[i] = tmp[i];
    *count = n;
    *present = true;
    return true;
}

static void recordCheck(const PhoneKeysRecord& r, uint8_t out[8]) {
    uint8_t d[SHA256_LEN];
    sha256((const uint8_t*)&r, offsetof(PhoneKeysRecord, check), d);
    memcpy(out, d, 8);
}

PhoneKeysRecord toRecord(const PhoneKey* keys, uint8_t count) {
    PhoneKeysRecord r{};                                         // tudo a zero (sem enchimento: só bytes)
    r.magic = 0x6B;
    r.count = count > MAX_PHONES ? MAX_PHONES : count;
    for (uint8_t i = 0; i < r.count; ++i) r.keys[i] = keys[i];
    recordCheck(r, r.check);
    return r;
}

bool fromRecord(const PhoneKeysRecord& r, PhoneKey* out, uint8_t* count) {
    if (r.magic != 0x6B || r.count > MAX_PHONES) return false;
    uint8_t c[8];
    recordCheck(r, c);
    if (!equalConstTime(c, r.check, 8)) return false;
    for (uint8_t i = 0; i < r.count; ++i) out[i] = r.keys[i];
    *count = r.count;
    return true;
}

bool keyEventAlert(KeyEvent e, bool alertOnIgnition, bool alertOnMovement) {
    switch (e) {
        case KeyEvent::IGNITION_WITHOUT_KEY: return alertOnIgnition;
        case KeyEvent::MOVING_WITHOUT_KEY:
        case KeyEvent::PHONE_LEFT_MOVING:
        case KeyEvent::RELAY_SUSPECTED:      return alertOnIgnition || alertOnMovement;
        case KeyEvent::PHONE_FORGOTTEN:      return alertOnMovement;      // em Oficina não interessa
        default:                             return false;
    }
}

}  // namespace sxk
