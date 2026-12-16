#include "sxn_health.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

namespace sxn {

bool isSafeHealthText(const char* s) {
    if (!s) return false;
    size_t n = 0;
    for (const char* p = s; *p; ++p, ++n) {
        const char c = *p;
        const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
                        || c == '.' || c == '_' || c == '+' || c == '-';
        if (!ok || n >= 32) return false;
    }
    return n >= 1;
}

namespace {
struct Writer {
    char* out; size_t cap; size_t len = 0; bool ok = true; bool first = true;
    void raw(const char* fmt, long long v) {
        if (!ok) return;
        const int w = snprintf(out + len, cap - len, fmt, v);
        if (w < 0 || (size_t)w >= cap - len) { ok = false; return; }
        len += (size_t)w;
    }
    void text(const char* s) {
        if (!ok) return;
        const int w = snprintf(out + len, cap - len, "%s", s);
        if (w < 0 || (size_t)w >= cap - len) { ok = false; return; }
        len += (size_t)w;
    }
    void sep() { if (!first) text(","); first = false; }
    void num(const char* key, long long v) { if (v < 0) return; sep(); text("\""); text(key); text("\":"); raw("%lld", v); }
    void flag(const char* key, int8_t v) { if (v < 0) return; sep(); text("\""); text(key); text("\":"); text(v ? "true" : "false"); }
    void str(const char* key, const char* v) { if (!isSafeHealthText(v)) return; sep(); text("\""); text(key); text("\":\""); text(v); text("\""); }
};
}  // namespace

size_t buildHeartbeatBody(const char* iso, uint32_t intervalSec, const HealthSnapshot& h, char* out, size_t cap) {
    if (!out || cap == 0 || !iso || !*iso) return 0;
    if (intervalSec < 300 || intervalSec > 21600) return 0;
    for (const char* p = iso; *p; ++p) if (*p == '"' || *p == '\\' || (unsigned char)*p < 0x20) return 0;
    Writer w{out, cap};
    w.text("{\"deviceTimestamp\":\""); w.text(iso); w.text("\",\"reportIntervalSec\":");
    w.raw("%lld", (long long)intervalSec);
    w.text(",\"health\":{");
    w.num("supplyMv", h.supplyMv);
    w.num("batteryMv", h.batteryMv);
    if (h.csq >= 0 && (h.csq <= 31 || h.csq == 99)) w.num("csq", h.csq);
    w.flag("registered", h.registered);
    w.flag("gnssFix", h.gnssFix);
    w.num("gnssSatellites", h.gnssSatellites);
    w.num("pendingEvents", h.pendingEvents);
    w.num("pendingPositions", h.pendingPositions);
    if (h.storageUsedPct <= 100) w.num("storageUsedPct", h.storageUsedPct);
    w.num("uptimeSec", h.uptimeSec);
    w.num("bootCount", h.bootCount);
    w.str("firmwareVersion", h.firmwareVersion);
    w.str("mode", h.mode);
    w.text("}}");
    return w.ok ? w.len : 0;
}

int parseCsq(const char* line) {
    int rssi = -1, ber = -1;
    if (!line || sscanf(line, "+CSQ: %d,%d", &rssi, &ber) != 2) return -1;
    if ((rssi >= 0 && rssi <= 31) || rssi == 99) return rssi;
    return -1;
}

int parseRegistration(const char* line) {
    if (!line || (strncmp(line, "+CEREG:", 7) != 0 && strncmp(line, "+CGREG:", 7) != 0 && strncmp(line, "+CREG:", 6) != 0)) return -1;
    const char* c = strchr(line, ',');
    if (!c) return -1;
    char* end = nullptr;
    const long st = strtol(c + 1, &end, 10);
    if (end == c + 1) return -1;
    return (st == 1 || st == 5) ? 1 : 0;
}

// Dias desde 1970-01-01 (algoritmo de Howard Hinnant, calendário gregoriano proléptico).
static int64_t daysFromCivil(int64_t y, unsigned m, unsigned d) {
    y -= m <= 2;
    const int64_t era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = (unsigned)(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + (int64_t)doe - 719468;
}

int64_t parseCclkUtcMs(const char* line) {
    int yy, mo, dd, hh, mi, ss, tz; char sign;
    if (!line || sscanf(line, "+CCLK: \"%2d/%2d/%2d,%2d:%2d:%2d%c%d\"", &yy, &mo, &dd, &hh, &mi, &ss, &sign, &tz) != 8) return 0;
    if (sign != '+' && sign != '-') return 0;
    // Ano com 2 dígitos: 25–79 → 2025–2079. 80–99 é o relógio por acertar do modem (1980 = "80/01/06").
    if (yy < 25 || yy >= 80 || mo < 1 || mo > 12 || dd < 1 || dd > 31 || hh > 23 || mi > 59 || ss > 60 || tz < 0 || tz > 56) return 0;
    static const unsigned char mdays[12] = {31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (dd > mdays[mo - 1]) return 0;
    const int year = 2000 + yy;
    if (mo == 2 && dd == 29 && !((year % 4 == 0 && year % 100 != 0) || year % 400 == 0)) return 0;
    const int64_t localSec = daysFromCivil(year, (unsigned)mo, (unsigned)dd) * 86400 + hh * 3600 + mi * 60 + ss;
    const int64_t offsetSec = (int64_t)tz * 15 * 60 * (sign == '+' ? 1 : -1);
    return (localSec - offsetSec) * 1000;
}

HealthSendResult classifyHeartbeatStatus(bool transportOk, int st) {
    if (!transportOk) return HealthSendResult::TRANSPORT_ERROR;
    if (st >= 200 && st < 300) return HealthSendResult::OK;
    if (st == 429) return HealthSendResult::RATE_LIMITED;
    if (st == 401 || st == 403) return HealthSendResult::AUTH_ERROR;
    if (st >= 400 && st < 500) return HealthSendResult::REJECTED;
    return HealthSendResult::SERVER_ERROR;
}

static uint32_t intervalMs(bool sensitive) {
    return (sensitive ? HEALTH_INTERVAL_SENSITIVE_SEC : HEALTH_INTERVAL_NORMAL_SEC) * 1000UL;
}

void HealthScheduler::begin(uint32_t now) {
    blocked_ = false; hasSent_ = false; declaredSec_ = 0;
    nextDueMs_ = now + HEALTH_FIRST_DELAY_MS;
}

uint32_t HealthScheduler::intervalToDeclareSec() const {
    return sensitive_ ? HEALTH_INTERVAL_SENSITIVE_SEC : HEALTH_INTERVAL_NORMAL_SEC;
}

void HealthScheduler::setSensitive(bool s, uint32_t now) {
    if (s == sensitive_) return;
    sensitive_ = s;
    // Encurtar: o próximo relatório não pode ficar mais longe do último do que o novo intervalo.
    if (s && hasSent_) {
        const uint32_t limit = lastOkMs_ + intervalMs(true);
        if ((int32_t)(limit - nextDueMs_) < 0) nextDueMs_ = (int32_t)(limit - now) < 0 ? now : limit;
    }
    // Alongar: nada muda agora; o próximo relatório (no intervalo curto já declarado) declara o longo.
}

bool HealthScheduler::due(uint32_t now) const {
    return !blocked_ && (int32_t)(now - nextDueMs_) >= 0;
}

void HealthScheduler::onResult(uint32_t now, HealthSendResult r, uint32_t declaredSec) {
    switch (r) {
        case HealthSendResult::OK:
            hasSent_ = true; lastOkMs_ = now; declaredSec_ = declaredSec;
            nextDueMs_ = now + declaredSec * 1000UL;
            break;
        case HealthSendResult::AUTH_ERROR:
            blocked_ = true;
            break;
        default: {
            // Nova tentativa em 5 min, mas nunca depois do prazo prometido pelo último relatório aceite.
            uint32_t next = now + HEALTH_RETRY_MS;
            if (hasSent_) {
                const uint32_t promised = lastOkMs_ + declaredSec_ * 1000UL;
                if ((int32_t)(promised - next) < 0 && (int32_t)(promised - now) > 0) next = promised;
            }
            nextDueMs_ = next;
            break;
        }
    }
}

void HealthScheduler::onNoTime(uint32_t now) {
    nextDueMs_ = now + HEALTH_RETRY_MS;
}

}  // namespace sxn
