#include "sxg_gnss.h"
#include <math.h>
#include <string.h>
#include <stdio.h>

namespace sxg {

// ── Números: só dígitos, um ponto opcional e sinal opcional (sem locale, sem notação científica) ──
static bool parseDecimal(const char* s, size_t n, bool allowSign, double* out) {
    if (n == 0 || n > 20) return false;
    size_t i = 0;
    bool neg = false;
    if (allowSign && (s[0] == '-' || s[0] == '+')) { neg = s[0] == '-'; i = 1; if (n == 1) return false; }
    double v = 0, scale = 1;
    bool dot = false, digit = false;
    for (; i < n; ++i) {
        char c = s[i];
        if (c >= '0' && c <= '9') {
            digit = true;
            if (dot) { scale /= 10; v += (c - '0') * scale; }
            else v = v * 10 + (c - '0');
        } else if (c == '.' && !dot) dot = true;
        else return false;
    }
    if (!digit) return false;
    *out = neg ? -v : v;
    return true;
}

static bool parseUint(const char* s, size_t n, uint32_t maxV, uint32_t* out) {
    if (n == 0 || n > 9) return false;
    uint32_t v = 0;
    for (size_t i = 0; i < n; ++i) { if (s[i] < '0' || s[i] > '9') return false; v = v * 10 + (s[i] - '0'); }
    if (v > maxV) return false;
    *out = v;
    return true;
}

static int64_t daysFromCivil(int y, unsigned m, unsigned d) {   // algoritmo de H. Hinnant
    y -= m <= 2;
    const int era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = (unsigned)(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return (int64_t)era * 146097 + (int64_t)doe - 719468;
}

static bool isLeap(int y) { return (y % 4 == 0 && y % 100 != 0) || y % 400 == 0; }

// ddmm.mmmm / dddmm.mmmm → graus decimais
static bool parseCoord(const char* s, size_t n, char hemi, bool isLat, double* out) {
    double raw;
    if (!parseDecimal(s, n, false, &raw)) return false;
    const double deg = floor(raw / 100.0);
    const double minutes = raw - deg * 100.0;
    if (minutes >= 60.0) return false;
    double v = deg + minutes / 60.0;
    if (isLat) {
        if (v > 90.0) return false;
        if (hemi == 'S') v = -v; else if (hemi != 'N') return false;
    } else {
        if (v > 180.0) return false;
        if (hemi == 'W') v = -v; else if (hemi != 'E') return false;
    }
    *out = v;
    return true;
}

ParseResult parseCgnssinfo(const char* line, GnssFix* out) {
    static const char PREFIX[] = "+CGNSSINFO:";
    if (!line || strncmp(line, PREFIX, sizeof(PREFIX) - 1) != 0) return ParseResult::NOT_CGNSSINFO;
    const char* p = line + sizeof(PREFIX) - 1;
    while (*p == ' ') ++p;
    // Corta \r\n finais e divide em campos (sem copiar).
    size_t total = strlen(p);
    while (total > 0 && (p[total - 1] == '\r' || p[total - 1] == '\n' || p[total - 1] == ' ')) --total;
    const char* fs[20]; size_t fl[20]; size_t nf = 0;
    size_t start = 0;
    for (size_t i = 0; i <= total; ++i) {
        if (i == total || p[i] == ',') {
            if (nf >= 20) return ParseResult::MALFORMED;
            fs[nf] = p + start; fl[nf] = i - start; ++nf; start = i + 1;
        }
    }
    bool allEmpty = true;
    for (size_t i = 0; i < nf; ++i) if (fl[i]) { allEmpty = false; break; }
    if (allEmpty && (nf == 16 || nf == 17)) return ParseResult::NO_FIX;
    if (nf != 16 && nf != 17) return ParseResult::MALFORMED;

    GnssFix f;
    const size_t o = nf - 16;          // 1 se houver o campo extra de constelação
    f.svFields = (uint8_t)(3 + o);
    uint32_t u;
    if (fl[0]) { if (!parseUint(fs[0], fl[0], 3, &u)) return ParseResult::MALFORMED; f.mode = (uint8_t)u; }
    for (size_t k = 0; k < f.svFields; ++k) {
        if (fl[1 + k]) { if (!parseUint(fs[1 + k], fl[1 + k], 99, &u)) return ParseResult::MALFORMED; f.svCount[k] = (uint8_t)u; }
    }
    const size_t iLat = 4 + o;
    // Sem latitude/longitude não há posição, mesmo que venha o número de satélites.
    if (!fl[iLat] || !fl[iLat + 2]) return ParseResult::NO_FIX;
    if (fl[iLat + 1] != 1 || fl[iLat + 3] != 1) return ParseResult::MALFORMED;
    if (!parseCoord(fs[iLat], fl[iLat], fs[iLat + 1][0], true, &f.latDeg)) return ParseResult::MALFORMED;
    if (!parseCoord(fs[iLat + 2], fl[iLat + 2], fs[iLat + 3][0], false, &f.lonDeg)) return ParseResult::MALFORMED;

    // Data ddmmyy e hora hhmmss(.s) UTC → ms desde 1970
    const char* ds = fs[iLat + 4]; size_t dl = fl[iLat + 4];
    const char* ts = fs[iLat + 5]; size_t tl = fl[iLat + 5];
    if (dl != 6 || tl < 6) return ParseResult::MALFORMED;
    uint32_t dd, mm, yy, hh, mi;
    if (!parseUint(ds, 2, 31, &dd) || !parseUint(ds + 2, 2, 12, &mm) || !parseUint(ds + 4, 2, 99, &yy)) return ParseResult::MALFORMED;
    const int year = 2000 + (int)yy;
    static const uint8_t mdays[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (mm < 1 || dd < 1 || dd > (uint32_t)(mdays[mm - 1] + (mm == 2 && isLeap(year) ? 1 : 0))) return ParseResult::MALFORMED;
    if (!parseUint(ts, 2, 23, &hh) || !parseUint(ts + 2, 2, 59, &mi)) return ParseResult::MALFORMED;
    double sec;
    if (!parseDecimal(ts + 4, tl - 4, false, &sec) || sec >= 61.0) return ParseResult::MALFORMED;   // 60 = segundo intercalar
    f.utcMs = (daysFromCivil(year, mm, dd) * 86400LL + hh * 3600LL + mi * 60LL) * 1000LL + (int64_t)llround(sec * 1000.0);

    double v;
    struct Opt { size_t idx; bool sign; bool* has; float* val; float mult; };
    Opt opts[] = {
        {iLat + 6, true, &f.hasAlt, &f.altM, 1.0f},
        {iLat + 7, false, &f.hasSpeed, &f.speedKmh, 1.852f},   // nós → km/h
        {iLat + 8, false, &f.hasCourse, &f.courseDeg, 1.0f},
        {iLat + 9, false, &f.hasPdop, &f.pdop, 1.0f},
        {iLat + 10, false, &f.hasHdop, &f.hdop, 1.0f},
        {iLat + 11, false, &f.hasVdop, &f.vdop, 1.0f},
    };
    for (const Opt& op : opts) {
        if (!fl[op.idx]) continue;
        if (!parseDecimal(fs[op.idx], fl[op.idx], op.sign, &v)) return ParseResult::MALFORMED;
        *op.has = true; *op.val = (float)(v * op.mult);
    }
    if (f.hasCourse && (f.courseDeg < 0 || f.courseDeg >= 360.0f)) f.hasCourse = false;   // 360 → sem rumo útil
    *out = f;
    return ParseResult::OK;
}

Quality assess(const GnssFix& f, const QualityPolicy& p) {
    if (f.mode == 0 && f.utcMs == 0) return Quality::NO_FIX;
    if (f.mode < p.minMode) return Quality::LOW_MODE;
    if (f.satellites() < p.minSatellites) return Quality::LOW_SATS;
    if (!f.hasHdop || f.hdop <= 0) return Quality::NO_HDOP;
    if (f.hdop > p.maxHdop) return Quality::HIGH_HDOP;
    if (f.utcMs < p.minUtcMs) return Quality::BAD_TIME;
    if (f.hasSpeed && f.speedKmh > p.maxSpeedKmh) return Quality::IMPLAUSIBLE_SPEED;
    return Quality::GOOD;
}

const char* qualityStr(Quality q) {
    switch (q) {
        case Quality::GOOD: return "GOOD";
        case Quality::NO_FIX: return "NO_FIX";
        case Quality::LOW_MODE: return "LOW_MODE";
        case Quality::LOW_SATS: return "LOW_SATS";
        case Quality::NO_HDOP: return "NO_HDOP";
        case Quality::HIGH_HDOP: return "HIGH_HDOP";
        case Quality::BAD_TIME: return "BAD_TIME";
        case Quality::IMPLAUSIBLE_SPEED: return "IMPLAUSIBLE_SPEED";
    }
    return "UNKNOWN";
}

float estimatedAccuracyM(const GnssFix& f) { return f.hasHdop ? f.hdop * 5.0f : 0.0f; }

double distanceM(double lat1, double lon1, double lat2, double lon2) {
    const double R = 6371000.0, k = 3.14159265358979323846 / 180.0;
    const double dLat = (lat2 - lat1) * k, dLon = (lon2 - lon1) * k;
    const double a = sin(dLat / 2) * sin(dLat / 2) + cos(lat1 * k) * cos(lat2 * k) * sin(dLon / 2) * sin(dLon / 2);
    return 2 * R * atan2(sqrt(a), sqrt(1 - a));
}

Tracker::Tracker(const QualityPolicy& q, const TrackerPolicy& t) : qp_(q), tp_(t) {}

TrackerOutput Tracker::update(uint32_t nowMs, const GnssFix* fix) {
    TrackerOutput out;
    if (!started_) { started_ = true; sinceMs_ = nowMs; }
    bool good = false;
    if (fix) {
        out.quality = assess(*fix, qp_);
        good = out.quality == Quality::GOOD;
        if (good && hasLastGood_) {
            // Salto impossível em relação à última posição aceite (falha do recetor ou falsificação).
            const uint32_t dtMs = nowMs - lastGoodAtMs_;
            const double d = distanceM(lastGood_.latDeg, lastGood_.lonDeg, fix->latDeg, fix->lonDeg);
            const double maxD = (double)tp_.maxJumpSpeedKmh / 3.6 * ((double)dtMs / 1000.0) + 50.0;   // 50 m de folga
            if (d > maxD) { good = false; out.jumpRejected = true; }
        }
    }

    if (good) {
        out.accepted = true;
        lastGood_ = *fix; hasLastGood_ = true; lastGoodAtMs_ = nowMs; sinceMs_ = nowMs;
        if (goodStreak_ < 255) ++goodStreak_;
        if (state_ == GnssState::ACQUIRING) state_ = GnssState::OK;
        else if (state_ == GnssState::LOST && goodStreak_ >= tp_.recoverAfterGood) {
            state_ = GnssState::OK; out.event = GnssEvent::RECOVERED;
        }
        // Gravar: primeira posição; ou passou o intervalo máximo; ou passou o mínimo e andou o suficiente.
        if (!hasRecorded_) out.record = true;
        else {
            const uint32_t el = nowMs - lastRecordedAtMs_;
            if (el >= tp_.maxRecordIntervalMs) out.record = true;
            else if (el >= tp_.minRecordIntervalMs &&
                     distanceM(lastRecorded_.latDeg, lastRecorded_.lonDeg, fix->latDeg, fix->lonDeg) >= tp_.minDistanceM)
                out.record = true;
        }
        if (out.record) { lastRecorded_ = *fix; hasRecorded_ = true; lastRecordedAtMs_ = nowMs; }
    } else {
        goodStreak_ = 0;
        if (state_ != GnssState::LOST && (uint32_t)(nowMs - sinceMs_) >= tp_.lostAfterMs) {
            state_ = GnssState::LOST; out.event = GnssEvent::LOST;
        }
    }
    return out;
}

size_t formatEventMetadata(const Tracker& t, Quality lastQuality, char* buf, size_t len) {
    int n;
    if (t.hasLastGood()) {
        const GnssFix& f = t.lastGood();
        n = snprintf(buf, len,
                     "{\"quality\":\"%s\",\"lastFix\":{\"latitude\":%.7f,\"longitude\":%.7f,\"hdop\":%.1f,"
                     "\"satellites\":%u,\"accuracy\":%.1f,\"utcMs\":%lld}}",
                     qualityStr(lastQuality), f.latDeg, f.lonDeg, (double)f.hdop, (unsigned)f.satellites(),
                     (double)estimatedAccuracyM(f), (long long)f.utcMs);
    } else {
        n = snprintf(buf, len, "{\"quality\":\"%s\",\"lastFix\":null}", qualityStr(lastQuality));
    }
    if (n < 0 || (size_t)n >= len) { if (len) buf[0] = '\0'; return 0; }
    return (size_t)n;
}

}  // namespace sxg
