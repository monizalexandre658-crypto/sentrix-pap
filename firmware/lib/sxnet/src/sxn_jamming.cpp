#include "sxn_jamming.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

namespace sxn {

const char* jamLevelStr(JamLevel l) {
    switch (l) {
        case JamLevel::SUSPECTED: return "SUSPECTED";
        case JamLevel::LIKELY:    return "LIKELY";
        default:                  return "NONE";
    }
}

int16_t csqToDbm10(int csq) {
    if (csq < 0 || csq > 31) return SIG_UNKNOWN;
    return (int16_t)((-113 + 2 * csq) * 10);
}

// Inteiro decimal com sinal opcional; o campo tem de ser só isso (sem espaços nem lixo).
static bool parseIntField(const char* s, size_t n, long* out) {
    if (n == 0 || n > 11) return false;
    char tmp[12];
    memcpy(tmp, s, n); tmp[n] = '\0';
    char* end = nullptr;
    const long v = strtol(tmp, &end, 10);
    if (end == tmp || *end != '\0') return false;
    *out = v;
    return true;
}

int parseCpsi(const char* line, CellSample* out) {
    static const char PFX[] = "+CPSI: ";
    if (!line || !out || strncmp(line, PFX, sizeof(PFX) - 1) != 0) return -1;
    const char* p = line + sizeof(PFX) - 1;
    // Separar por vírgulas (até 16 campos), sem copiar a linha.
    const char* start[16]; size_t len[16]; size_t n = 0;
    const char* s = p;
    for (const char* c = p;; ++c) {
        if (*c == ',' || *c == '\0') {
            if (n < 16) { start[n] = s; len[n] = (size_t)(c - s); ++n; }
            else return -1;
            if (*c == '\0') break;
            s = c + 1;
        }
    }
    if (n < 1 || len[0] == 0) return -1;
    const bool lte = (len[0] == 3 && strncmp(start[0], "LTE", 3) == 0);
    if (!lte) return 0;                       // "NO SERVICE", GSM, WCDMA…: sem RSRP/RSRQ/SINR
    if (n < 14) return -1;
    long rsrq, rsrp, rssi, sinr;
    if (!parseIntField(start[10], len[10], &rsrq) || !parseIntField(start[11], len[11], &rsrp) ||
        !parseIntField(start[12], len[12], &rssi) || !parseIntField(start[13], len[13], &sinr)) return -1;
    // Gamas plausíveis (décimas): RSRQ -3…-20 dB (aceita -1…-35), RSRP -44…-140 dBm, RSSI ≤ 0, SINR -20…+40 dB.
    if (rsrq > 0 || rsrq < -350 || rsrp > -300 || rsrp < -1500 || rssi > 0 || rssi < -1500 || sinr < -30 || sinr > 50) return -1;
    out->rsrqDb10 = (int16_t)rsrq;
    out->rsrpDbm10 = (int16_t)rsrp;
    out->rssiDbm10 = (int16_t)rssi;
    out->sinrDb10 = (int16_t)(sinr * 10);   // o SIM7600 dá o SINR em dB inteiros
    return 1;
}

bool JamDetector::isInterference(const CellSample& c) const {
    if (c.registered == 1) {
        if (c.rssiDbm10 == SIG_UNKNOWN || c.rssiDbm10 < p_.interfMinRssiDbm10) return false;
        const bool badSinr = c.sinrDb10 != SIG_UNKNOWN && c.sinrDb10 <= p_.interfMaxSinrDb10;
        const bool badRsrq = c.rsrqDb10 != SIG_UNKNOWN && c.rsrqDb10 <= p_.interfMaxRsrqDb10;
        return badSinr || badRsrq;
    }
    if (c.registered == 0) return c.csq >= p_.unregMinCsq && c.csq <= 31;
    return false;
}

bool JamDetector::isGoodRegistered(const CellSample& c) const {
    if (c.registered != 1) return false;
    if (c.rsrpDbm10 != SIG_UNKNOWN) return c.rsrpDbm10 >= p_.goodRsrpDbm10;
    return c.csq >= p_.goodCsq && c.csq <= 31;
}

JamOutput JamDetector::update(uint32_t now, const CellSample& cell, const GnssStatus& gnss, const VehicleContext& v) {
    // ── Rede móvel (uma amostra sem resposta do modem não muda nada) ──
    if (cell.registered >= 0) {
        const bool interf = isInterference(cell);
        if (interf) {
            if (interfStreak_ < 255) ++interfStreak_;
            cleanStreak_ = 0;
        } else {
            interfStreak_ = 0;
            if (cell.registered == 1) { if (cleanStreak_ < 255) ++cleanStreak_; }
            else cleanStreak_ = 0;   // sem rede depois de interferência: o bloqueio pode ter-se intensificado
        }
        if (interfStreak_ >= p_.confirmSamples) interfConfirmed_ = true;
        else if (interfConfirmed_ && cleanStreak_ >= p_.confirmSamples) interfConfirmed_ = false;

        if (cell.registered == 0) {
            if (lossStreak_ == 0) { lossAbrupt_ = prevGood_; lossStartMs_ = now; }
            if (lossStreak_ < 255) ++lossStreak_;
            prevGood_ = false;
        } else {
            lossStreak_ = 0; lossAbrupt_ = false;
            prevGood_ = isGoodRegistered(cell);
        }
    }
    const bool cellInterf = interfConfirmed_;
    const bool cellLoss = lossAbrupt_ && lossStreak_ >= p_.confirmSamples;

    // ── GNSS ──
    const bool gnssAbrupt = gnss.everGood && gnss.lastGoodAgeMs >= p_.gnssConfirmMs &&
                            gnss.lastGoodSatellites >= p_.gnssMinSatellites;
    const bool moving = gnssAbrupt && gnss.lastGoodAgeMs >= p_.gnssMovingMs && gnss.hasSpeed &&
                        gnss.lastGoodSpeedKmh >= p_.movingMinKmh;
    bool coincident = false;
    if (gnssAbrupt && cellLoss) {
        const uint32_t gnssStart = now - gnss.lastGoodAgeMs;
        const int32_t d = (int32_t)(lossStartMs_ - gnssStart);
        coincident = (uint32_t)(d < 0 ? -d : d) <= p_.coincidenceMs;
    }

    // ── GNSS perdido com o carro parado (o céu não mudou) ──
    if (!gnss.everGood || gnss.lastGoodAgeMs < p_.gnssConfirmMs) {
        lostParked_ = false; movedRun_ = false;               // há posição (ou nunca houve): nada a seguir
    } else if (!gnss.receiverOk) {
        movedRun_ = false;                                    // modem sem resposta: não é bloqueio; não avança
    } else {
        const uint32_t goodAt = now - gnss.lastGoodAgeMs;
        if (lostParked_) {
            const int32_t d = (int32_t)(goodAt - lostGoodAtMs_);
            if ((uint32_t)(d < 0 ? -d : d) > 1000) { lostParked_ = false; movedRun_ = false; }   // outra perda
        }
        if (!lostParked_ && gnssAbrupt && v.known && !v.ignitionOn && !v.moving &&
            gnss.lastGoodAgeMs >= p_.parkedConfirmMs &&
            (uint64_t)v.parkedForMs >= (uint64_t)gnss.lastGoodAgeMs + p_.parkedLeadMs) {
            lostParked_ = true; lostGoodAtMs_ = goodAt; movedRun_ = false;
        }
        if (lostParked_ && v.known && (v.ignitionOn || v.moving) && !movedRun_) { movedRun_ = true; movedSinceMs_ = now; }
    }
    const bool lostParked = lostParked_;
    // (Com o modem sem resposta, movedRun_ já foi reposto a false acima.)
    const bool movedNoGnss = lostParked_ && movedRun_ && (uint32_t)(now - movedSinceMs_) >= p_.movedConfirmMs;

    active_ = (uint8_t)((cellInterf ? JAM_CELL_INTERFERENCE : 0) | (cellLoss ? JAM_CELL_ABRUPT_LOSS : 0) |
                        (gnssAbrupt ? JAM_GNSS_ABRUPT_LOSS : 0) | (moving ? JAM_GNSS_LOST_MOVING : 0) |
                        (lostParked ? JAM_GNSS_LOST_PARKED : 0) | (movedNoGnss ? JAM_MOVED_WITHOUT_GNSS : 0));

    JamLevel lvl = JamLevel::NONE;
    if ((cellInterf && gnssAbrupt) || movedNoGnss) lvl = JamLevel::LIKELY;
    else if (cellInterf || (gnssAbrupt && cellLoss && coincident) || moving || lostParked) lvl = JamLevel::SUSPECTED;
    level_ = lvl;

    // ── Episódio ──
    JamOutput o;
    o.level = lvl;
    o.indicators = active_;
    if (!inEpisode_) {
        if (lvl != JamLevel::NONE) {
            inEpisode_ = true; episodeLevel_ = lvl; episodeSeen_ = active_;
            episodeStartMs_ = now; quiet_ = false;
            o.event = JamEvent::STARTED;
        }
    } else {
        episodeSeen_ |= active_;
        if (lvl > episodeLevel_) {
            episodeLevel_ = lvl; quiet_ = false;
            o.event = JamEvent::ESCALATED;
        } else if (lvl == JamLevel::NONE) {
            if (!quiet_) { quiet_ = true; quietSinceMs_ = now; }
            else if ((uint32_t)(now - quietSinceMs_) >= p_.clearAfterMs) {
                o.event = JamEvent::CLEARED;
                o.maxLevel = episodeLevel_;
                o.indicators = episodeSeen_;
                o.durationMs = quietSinceMs_ - episodeStartMs_;
                inEpisode_ = false; episodeLevel_ = JamLevel::NONE; episodeSeen_ = 0; quiet_ = false;
                return o;
            }
        } else {
            quiet_ = false;
        }
    }
    o.maxLevel = episodeLevel_;
    return o;
}

SleepCarry makeSleepCarry(const SleepCarry& prev, int32_t gnssGoodAgeMs, uint16_t sats, const VehicleContext& v,
                          uint32_t sessionMs, const JamPolicy& p) {
    SleepCarry c;
    const bool parkedNow = v.known && !v.ignitionOn && !v.moving;
    const bool parkedWhole = parkedNow && (uint64_t)v.parkedForMs + 10000 >= sessionMs;
    const bool prevValid = prev.magic == SLEEP_CARRY_MAGIC;
    if (gnssGoodAgeMs >= 0 && (uint32_t)gnssGoodAgeMs < 60000 && sats >= p.gnssMinSatellites) {
        c.skyGood = true; c.satellites = sats;                  // posição boa recente: céu limpo agora
    } else if (prevValid && prev.skyGood && parkedWhole && prev.parked) {
        c.skyGood = true; c.satellites = prev.satellites;       // não se mexeu desde então: o céu é o mesmo
    }
    c.parked = parkedNow;
    if (parkedNow) {
        c.parkedForMs = v.parkedForMs;
        if (parkedWhole && prevValid && prev.parked) {
            const uint64_t sum = (uint64_t)prev.parkedForMs + v.parkedForMs;
            c.parkedForMs = sum > 0xFFFFFFFFull ? 0xFFFFFFFFu : (uint32_t)sum;
        }
    }
    c.magic = SLEEP_CARRY_MAGIC;
    return c;
}

bool applyWakeCarry(const SleepCarry& c, uint32_t sinceWakeMs, GnssStatus* g, VehicleContext* v, const JamPolicy& p) {
    if (!g || !v || c.magic != SLEEP_CARRY_MAGIC || !c.skyGood || c.satellites < p.gnssMinSatellites) return false;
    if (g->everGood || sinceWakeMs < p.wakeAcqGraceMs) return false;   // já houve posição, ou ainda é cedo
    g->everGood = true;
    g->lastGoodAgeMs = sinceWakeMs - p.wakeAcqGraceMs;
    g->lastGoodSatellites = c.satellites;
    g->hasSpeed = true;
    g->lastGoodSpeedKmh = 0;
    // Parado antes de dormir e desde que acordou: conta o tempo todo.
    if (c.parked && v->known && !v->ignitionOn && !v->moving && (uint64_t)v->parkedForMs + 10000 >= sinceWakeMs) {
        const uint64_t sum = (uint64_t)v->parkedForMs + c.parkedForMs;
        v->parkedForMs = sum > 0xFFFFFFFFull ? 0xFFFFFFFFu : (uint32_t)sum;
    }
    return true;
}

namespace {
struct W {
    char* out; size_t cap; size_t len = 0; bool ok = true; bool first = true;
    void text(const char* s) {
        if (!ok) return;
        const int w = snprintf(out + len, cap - len, "%s", s);
        if (w < 0 || (size_t)w >= cap - len) { ok = false; return; }
        len += (size_t)w;
    }
    void key(const char* k) { if (!first) text(","); first = false; text("\""); text(k); text("\":"); }
    void integer(const char* k, long v) { key(k); char b[16]; snprintf(b, sizeof(b), "%ld", v); text(b); }
    void tenths(const char* k, int16_t v) {
        if (v == SIG_UNKNOWN) return;
        key(k);
        const int a = v < 0 ? -v : v;
        char b[16]; snprintf(b, sizeof(b), "%s%d.%d", v < 0 ? "-" : "", a / 10, a % 10);
        text(b);
    }
    void indicators(uint8_t m) {
        key("indicators"); text("[");
        static const struct { uint8_t bit; const char* name; } names[] = {
            {JAM_CELL_INTERFERENCE, "CELL_INTERFERENCE"}, {JAM_CELL_ABRUPT_LOSS, "CELL_ABRUPT_LOSS"},
            {JAM_GNSS_ABRUPT_LOSS, "GNSS_ABRUPT_LOSS"}, {JAM_GNSS_LOST_MOVING, "GNSS_LOST_MOVING"},
            {JAM_GNSS_LOST_PARKED, "GNSS_LOST_PARKED"}, {JAM_MOVED_WITHOUT_GNSS, "MOVED_WITHOUT_GNSS"},
        };
        bool f = true;
        for (const auto& n : names) {
            if (!(m & n.bit)) continue;
            if (!f) text(",");
            f = false; text("\""); text(n.name); text("\"");
        }
        text("]");
    }
};
}  // namespace

size_t buildJamMetadata(const JamOutput& o, const CellSample& cell, const GnssStatus& gnss, char* out, size_t cap) {
    if (!out || cap == 0 || o.event == JamEvent::NONE) return 0;
    W w{out, cap};
    w.text("{");
    if (o.event == JamEvent::CLEARED) {
        w.key("maxLevel"); w.text("\""); w.text(jamLevelStr(o.maxLevel)); w.text("\"");
        w.indicators(o.indicators);
        w.integer("durationSec", (long)(o.durationMs / 1000UL));
    } else {
        w.key("level"); w.text("\""); w.text(jamLevelStr(o.level)); w.text("\"");
        w.indicators(o.indicators);
        w.tenths("rssiDbm", cell.rssiDbm10);
        w.tenths("rsrpDbm", cell.rsrpDbm10);
        w.tenths("rsrqDb", cell.rsrqDb10);
        w.tenths("sinrDb", cell.sinrDb10);
        if (cell.csq >= 0 && cell.csq <= 31) w.integer("csq", cell.csq);
        if (cell.registered >= 0) { w.key("registered"); w.text(cell.registered ? "true" : "false"); }
        if (gnss.everGood) {
            w.integer("gnssLastSats", gnss.lastGoodSatellites);
            w.integer("gnssLostSec", (long)(gnss.lastGoodAgeMs / 1000UL));
        }
    }
    w.text("}");
    if (!w.ok) { out[0] = '\0'; return 0; }
    return w.len;
}

}  // namespace sxn
