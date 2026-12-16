#include "sxn_modes.h"
#include <ArduinoJson.h>
#include <stdio.h>
#include <string.h>

namespace sxn {

const char* modeStr(Mode m) {
    switch (m) {
        case Mode::WORKSHOP:     return "WORKSHOP";
        case Mode::LONG_ABSENCE: return "LONG_ABSENCE";
        default:                 return "PROTECTED";
    }
}

ModePolicy policyFor(Mode m, bool theft) {
    ModePolicy p{3600, false, true, true, true, true, true};
    if (m == Mode::WORKSHOP) {
        p.alertOnMovement = false; p.alertOnIgnition = false;
        p.alertOnAccess = false; p.alertOnPower = false; p.alertOnObd = false;
    }
    if (m == Mode::LONG_ABSENCE) p.sensitive = true;
    if (theft) {
        p.sensitive = true;
        p.alertOnMovement = true;
        p.alertOnIgnition = true;
        p.alertOnAccess = true;
        p.alertOnPower = true;
        p.alertOnObd = true;
    }
    if (p.sensitive) p.healthIntervalSec = 1800;
    return p;
}

static int64_t daysFromCivil(int64_t y, unsigned m, unsigned d) {
    y -= m <= 2;
    const int64_t era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = (unsigned)(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + (int64_t)doe - 719468;
}

static bool digits(const char* s, int n, int* out) {
    int v = 0;
    for (int i = 0; i < n; ++i) {
        if (s[i] < '0' || s[i] > '9') return false;
        v = v * 10 + (s[i] - '0');
    }
    *out = v;
    return true;
}

int64_t parseIsoUtcMs(const char* s) {
    if (!s) return 0;
    const size_t n = strlen(s);
    // AAAA-MM-DDThh:mm:ssZ (20) ou AAAA-MM-DDThh:mm:ss.mmmZ (24)
    if (n != 20 && n != 24) return 0;
    if (s[4] != '-' || s[7] != '-' || s[10] != 'T' || s[13] != ':' || s[16] != ':' || s[n - 1] != 'Z') return 0;
    int y, mo, d, h, mi, se, ms = 0;
    if (!digits(s, 4, &y) || !digits(s + 5, 2, &mo) || !digits(s + 8, 2, &d) ||
        !digits(s + 11, 2, &h) || !digits(s + 14, 2, &mi) || !digits(s + 17, 2, &se)) return 0;
    if (n == 24 && (s[19] != '.' || !digits(s + 20, 3, &ms))) return 0;
    static const unsigned char mdays[12] = {31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (y < 2025 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > mdays[mo - 1] || h > 23 || mi > 59 || se > 59) return 0;
    if (mo == 2 && d == 29 && !((y % 4 == 0 && y % 100 != 0) || y % 400 == 0)) return 0;
    return (daysFromCivil(y, (unsigned)mo, (unsigned)d) * 86400 + h * 3600 + mi * 60 + se) * 1000 + ms;
}

bool parseModeResponse(const char* body, size_t len, ModeCommand* out) {
    if (!body || !out || len == 0) return false;
    JsonDocument doc;
    if (deserializeJson(doc, body, len)) return false;
    const char* m = doc["mode"] | (const char*)nullptr;
    if (!m) return false;
    ModeCommand c;
    if (strcmp(m, "PROTECTED") == 0) c.mode = Mode::PROTECTED;
    else if (strcmp(m, "WORKSHOP") == 0) c.mode = Mode::WORKSHOP;
    else if (strcmp(m, "LONG_ABSENCE") == 0) c.mode = Mode::LONG_ABSENCE;
    else return false;
    if (!doc["version"].is<int64_t>()) return false;
    const int64_t v = doc["version"].as<int64_t>();
    if (v < 0 || v > 0x7FFFFFFF) return false;
    c.version = (uint32_t)v;
    if (!doc["expiresAt"].isNull()) {
        const char* e = doc["expiresAt"] | (const char*)nullptr;
        if (!e) return false;
        c.expiresAtMs = parseIsoUtcMs(e);
        if (c.expiresAtMs == 0) return false;
    }
    if (!doc["theftActive"].isNull() && !doc["theftActive"].is<bool>()) return false;
    c.theftActive = doc["theftActive"] | false;
    *out = c;
    return true;
}

size_t buildModeRequestBody(bool hasApplied, uint32_t appliedVersion, char* out, size_t cap) {
    if (!out || cap == 0) return 0;
    const int w = hasApplied ? snprintf(out, cap, "{\"appliedVersion\":%lu}", (unsigned long)appliedVersion)
                             : snprintf(out, cap, "{}");
    if (w < 0 || (size_t)w >= cap) { out[0] = '\0'; return 0; }
    return (size_t)w;
}

bool ModeState::apply(const ModeCommand& c) {
    const bool changed = !hasVersion_ || c.version != version_ || c.mode != mode_ ||
                         c.expiresAtMs != expiresAtMs_ || c.theftActive != theft_;
    hasVersion_ = true;
    mode_ = c.mode; version_ = c.version; expiresAtMs_ = c.expiresAtMs; theft_ = c.theftActive;
    return changed;
}

Mode ModeState::effective(int64_t utcNowMs) const {
    if (mode_ != Mode::PROTECTED && expiresAtMs_ > 0 && utcNowMs > 0 && utcNowMs >= expiresAtMs_) return Mode::PROTECTED;
    return mode_;
}

static uint32_t recordCheck(const ModeRecord& r) {
    // FNV-1a sobre os campos (sem o próprio check).
    uint32_t h = 2166136261u;
    const uint8_t* p = reinterpret_cast<const uint8_t*>(&r);
    for (size_t i = 0; i < offsetof(ModeRecord, check); ++i) { h ^= p[i]; h *= 16777619u; }
    return h;
}

ModeRecord ModeState::toRecord() const {
    ModeRecord r;
    memset(&r, 0, sizeof(r));
    r.magic = hasVersion_ ? 0x5D : 0;
    r.mode = (uint8_t)mode_;
    r.theft = theft_ ? 1 : 0;
    r.version = version_;
    r.expiresAtMs = expiresAtMs_;
    r.check = recordCheck(r);
    return r;
}

bool ModeState::fromRecord(const ModeRecord& r) {
    if (r.magic != 0x5D || r.mode > (uint8_t)Mode::LONG_ABSENCE || r.theft > 1 || r.expiresAtMs < 0 ||
        r.check != recordCheck(r)) {
        *this = ModeState();
        return false;
    }
    hasVersion_ = true;
    mode_ = (Mode)r.mode; theft_ = r.theft == 1; version_ = r.version; expiresAtMs_ = r.expiresAtMs;
    return true;
}

void ModePoller::onResult(uint32_t now, bool transportOk, int st, bool parsedOk) {
    if (transportOk && (st == 401 || st == 403)) { blocked_ = true; return; }
    const bool ok = transportOk && st >= 200 && st < 300 && parsedOk;
    nextMs_ = now + (ok ? MODE_POLL_INTERVAL_MS : MODE_POLL_RETRY_MS);
}

}  // namespace sxn
