#include "sxs_immob.h"
#include <string.h>
#include <stdio.h>
#include <stdlib.h>

namespace sxs {

const char* immobReasonStr(ImmobReason r) {
    switch (r) {
        case ImmobReason::RULES:     return "RULES";
        case ImmobReason::SERVER:    return "SERVER";
        case ImmobReason::PHONE_KEY: return "PHONE_KEY";
        default:                     return "NONE";
    }
}

void ImmobController::noteAccess(uint32_t nowMs) {
    lastAccessMs_ = nowMs;
    hasAccess_ = true;
}

ImmobOutput ImmobController::update(const ImmobInputs& in) {
    ImmobOutput o;
    const uint32_t now = in.nowMs;

    // Ignição: hora a partir da qual está desligada.
    if (in.ignition == 0 && lastIgnition_ != 0) { ignOffSinceMs_ = now; ignOffKnown_ = true; }
    if (in.ignition != 0) ignOffKnown_ = false;
    lastIgnition_ = in.ignition;

    if (in.requestVersion > seenVersion_) seenVersion_ = in.requestVersion;
    const bool wanted = in.requested && in.requestVersion != cancelledVersion_;

    // Desbloquear: sempre seguro, em qualquer situação.
    if (locked_ && in.ownerAuth) {
        locked_ = false;
        if (in.requested) cancelledVersion_ = in.requestVersion;
        o.action = ImmobAction::UNLOCK; o.reason = ImmobReason::PHONE_KEY;
        return o;
    }
    if (locked_ && !wanted) {
        locked_ = false;
        o.action = ImmobAction::UNLOCK; o.reason = ImmobReason::SERVER;
        return o;
    }
    if (locked_ || !wanted) return o;

    // A prova de dono com o pedido ativo mas o relé ainda livre também anula o pedido (o dono está no carro).
    // Sai como UNLOCK para o servidor ficar a saber e retirar o pedido (o relé já estava livre: nada muda).
    if (in.ownerAuth) {
        cancelledVersion_ = in.requestVersion;
        o.action = ImmobAction::UNLOCK; o.reason = ImmobReason::PHONE_KEY;
        return o;
    }

    // Bloquear: só com o carro parado e desligado.
    if (in.workshop || !ignOffKnown_) return o;
    o.arming = true;
    const uint32_t offFor = now - ignOffSinceMs_;
    if (offFor < p_.ignitionOffMs) return o;
    if (in.lastMotionMs != 0 && (uint32_t)(now - in.lastMotionMs) < p_.stillMs) return o;
    if (in.hasSpeed && in.speedKmh >= p_.maxSpeedKmh) return o;
    const bool door = hasAccess_ && (int32_t)(lastAccessMs_ - ignOffSinceMs_) >= 0;
    if (!door && offFor < p_.noDoorFallbackMs) return o;

    locked_ = true;
    o.action = ImmobAction::LOCK; o.reason = ImmobReason::RULES; o.doorOpened = door; o.arming = false;
    return o;
}

ImmobRecord ImmobController::toRecord() const {
    ImmobRecord r;
    r.locked = locked_ ? 1 : 0;
    r.cancelledVersion = cancelledVersion_;
    r.seenVersion = seenVersion_;
    return r;
}

void ImmobController::fromRecord(const ImmobRecord& r) {
    locked_ = r.locked == 1;
    cancelledVersion_ = r.cancelledVersion;
    seenVersion_ = r.seenVersion;
}

// Procura "key": a partir de start, dentro de [start, end). Devolve o ponteiro para o valor ou nullptr.
static const char* findValue(const char* start, const char* end, const char* key) {
    const size_t kl = strlen(key);
    for (const char* p = start; p + kl + 2 < end; ++p) {
        if (*p == '"' && memcmp(p + 1, key, kl) == 0 && p[kl + 1] == '"') {
            const char* q = p + kl + 2;
            while (q < end && (*q == ' ' || *q == '\t' || *q == '\n' || *q == '\r')) ++q;
            if (q >= end || *q != ':') return nullptr;
            ++q;
            while (q < end && (*q == ' ' || *q == '\t' || *q == '\n' || *q == '\r')) ++q;
            return q < end ? q : nullptr;
        }
    }
    return nullptr;
}

bool parseImmobCommand(const char* json, size_t len, bool* lock, uint32_t* version) {
    if (!json || !lock || !version) return false;
    const char* end = json + len;
    const char* obj = findValue(json, end, "immobilizer");
    if (!obj || *obj != '{') return false;
    const char* objEnd = (const char*)memchr(obj, '}', (size_t)(end - obj));
    if (!objEnd) return false;
    const char* l = findValue(obj, objEnd, "lock");
    const char* v = findValue(obj, objEnd, "version");
    if (!l || !v) return false;
    bool lk;
    if ((size_t)(objEnd - l) >= 4 && memcmp(l, "true", 4) == 0) lk = true;
    else if ((size_t)(objEnd - l) >= 5 && memcmp(l, "false", 5) == 0) lk = false;
    else return false;
    if (*v < '0' || *v > '9') return false;
    char* stop = nullptr;
    const unsigned long n = strtoul(v, &stop, 10);
    if (stop == v || stop > objEnd || n > 0x7FFFFFFFUL) return false;
    *lock = lk;
    *version = (uint32_t)n;
    return true;
}

bool appendImmobReport(char* body, size_t cap, uint32_t appliedVersion, bool locked) {
    if (!body || cap == 0) return false;
    const size_t n = strlen(body);
    if (n < 2 || body[n - 1] != '}') return false;
    const bool empty = n == 2;
    char tail[80];
    const int w = snprintf(tail, sizeof(tail), "%s\"immobAppliedVersion\":%lu,\"immobLocked\":%s}",
                           empty ? "" : ",", (unsigned long)appliedVersion, locked ? "true" : "false");
    if (w < 0 || (size_t)w >= sizeof(tail) || n - 1 + (size_t)w + 1 > cap) return false;
    memcpy(body + n - 1, tail, (size_t)w + 1);
    return true;
}

}  // namespace sxs
