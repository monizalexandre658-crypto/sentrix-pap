#include "sxk_phonekey.h"
#include <string.h>
#include <math.h>

namespace sxk {

static void put32(uint8_t* p, uint32_t v) { p[0] = (uint8_t)(v >> 24); p[1] = (uint8_t)(v >> 16); p[2] = (uint8_t)(v >> 8); p[3] = (uint8_t)v; }
static void put16(uint8_t* p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }

void buildProofMessage(ProofKind kind, const uint8_t deviceId[DEVICE_ID_LEN], const Challenge& c,
                       const PhoneContext& ctx, uint8_t out[PROOF_MSG_LEN]) {
    out[0] = 'S'; out[1] = 'X'; out[2] = 'K'; out[3] = '2';
    out[4] = (uint8_t)kind;
    memcpy(out + 5, deviceId, DEVICE_ID_LEN);
    memcpy(out + 5 + DEVICE_ID_LEN, c.nonce, NONCE_LEN);
    size_t o = 5 + DEVICE_ID_LEN + NONCE_LEN;
    put32(out + o, c.counter); o += 4;
    out[o++] = (uint8_t)((ctx.hasLocation ? 1 : 0) | (ctx.moving ? 2 : 0));
    put32(out + o, (uint32_t)(ctx.hasLocation ? ctx.latE7 : 0)); o += 4;
    put32(out + o, (uint32_t)(ctx.hasLocation ? ctx.lonE7 : 0)); o += 4;
    put16(out + o, ctx.hasLocation ? ctx.accuracyM : 0); o += 2;
    put16(out + o, ctx.speedDms);
}

void computeProof(const uint8_t secret[SECRET_LEN], ProofKind kind, const uint8_t deviceId[DEVICE_ID_LEN],
                  const Challenge& c, const PhoneContext& ctx, uint8_t tag[TAG_LEN]) {
    uint8_t msg[PROOF_MSG_LEN];
    buildProofMessage(kind, deviceId, c, ctx, msg);
    hmacSha256(secret, SECRET_LEN, msg, PROOF_MSG_LEN, tag);
}

const char* verifyResultStr(VerifyResult r) {
    switch (r) {
        case VerifyResult::OK:           return "OK";
        case VerifyResult::NO_CHALLENGE: return "NO_CHALLENGE";
        case VerifyResult::EXPIRED:      return "EXPIRED";
        case VerifyResult::UNKNOWN_KEY:  return "UNKNOWN_KEY";
        case VerifyResult::BAD_TAG:      return "BAD_TAG";
        case VerifyResult::REPLAY:       return "REPLAY";
    }
    return "?";
}

KeyVerifier::KeyVerifier(const uint8_t deviceId[DEVICE_ID_LEN]) {
    memcpy(deviceId_, deviceId, DEVICE_ID_LEN);
    for (uint8_t i = 0; i < MAX_PHONES; ++i) phones_[i] = PhoneKey();
}

void KeyVerifier::setPhones(const PhoneKey* phones, uint8_t count) {
    for (uint8_t i = 0; i < MAX_PHONES; ++i) phones_[i] = PhoneKey();
    count_ = 0;
    for (uint8_t i = 0; i < count && count_ < MAX_PHONES; ++i) {
        if (phones[i].id == 0) continue;
        phones_[count_++] = phones[i];
    }
}

const PhoneKey* KeyVerifier::find(uint8_t id) const {
    if (id == 0) return nullptr;
    for (uint8_t i = 0; i < count_; ++i) if (phones_[i].id == id) return &phones_[i];
    return nullptr;
}

Challenge KeyVerifier::issue(uint32_t now, const uint8_t random[NONCE_LEN]) {
    current_.counter++;
    memcpy(current_.nonce, random, NONCE_LEN);
    issuedMs_ = now;
    usedKinds_ = 0;
    open_ = true;
    return current_;
}

VerifyResult KeyVerifier::verify(uint32_t now, uint8_t phoneId, ProofKind kind, const PhoneContext& ctx,
                                 const uint8_t tag[TAG_LEN]) {
    if (!open_) return VerifyResult::NO_CHALLENGE;
    if ((uint32_t)(now - issuedMs_) > CHALLENGE_TTL_MS) { open_ = false; return VerifyResult::EXPIRED; }
    const PhoneKey* k = find(phoneId);
    if (!k) return VerifyResult::UNKNOWN_KEY;
    const uint8_t bit = kind == ProofKind::AUTH ? 2 : 1;
    if (usedKinds_ & bit) return VerifyResult::REPLAY;
    uint8_t expected[TAG_LEN];
    computeProof(kind == ProofKind::AUTH ? k->authSecret : k->presenceSecret, kind, deviceId_, current_, ctx, expected);
    const bool ok = equalConstTime(expected, tag, TAG_LEN);
    memset(expected, 0, sizeof(expected));
    if (!ok) return VerifyResult::BAD_TAG;
    usedKinds_ |= bit;
    return VerifyResult::OK;
}

const char* keyEventStr(KeyEvent e) {
    switch (e) {
        case KeyEvent::IGNITION_WITHOUT_KEY: return "IGNITION_WITHOUT_KEY";
        case KeyEvent::PHONE_FORGOTTEN:      return "PHONE_FORGOTTEN";
        case KeyEvent::PHONE_LEFT_MOVING:    return "PHONE_LEFT_MOVING";
        case KeyEvent::RELAY_SUSPECTED:      return "RELAY_SUSPECTED";
        case KeyEvent::MOVING_WITHOUT_KEY:   return "MOVING_WITHOUT_KEY";
        default:                             return "NONE";
    }
}

uint32_t distanceM(int32_t lat1E7, int32_t lon1E7, int32_t lat2E7, int32_t lon2E7) {
    const double k = 1e-7 * 3.14159265358979 / 180.0;
    const double lat1 = lat1E7 * k, lat2 = lat2E7 * k;
    const double x = (double)((int64_t)lon2E7 - lon1E7) * k * cos((lat1 + lat2) / 2);
    const double y = (double)((int64_t)lat2E7 - lat1E7) * k;
    const double d = sqrt(x * x + y * y) * 6371000.0;
    return d > 4.0e9 ? 4000000000u : (uint32_t)d;
}

void KeyMonitor::onProof(uint32_t now, ProofKind kind, const PhoneContext& ctx) {
    hasPresence_ = true; lastPresence_ = now;              // uma prova AUTH também prova presença
    if (kind == ProofKind::AUTH) { hasAuth_ = true; lastAuth_ = now; }
    ctx_ = ctx;
    newCtx_ = true;
}

bool KeyMonitor::presentRecent(uint32_t now) const {
    return hasPresence_ && (uint32_t)(now - lastPresence_) < p_.presenceWindowMs;
}

bool KeyMonitor::relayCheck(const CarState& car) {
    if (!newCtx_) return false;
    newCtx_ = false;
    // Distância entre o telemóvel e o carro (as duas posições têm de existir).
    if (car.hasFix && ctx_.hasLocation) {
        const uint32_t limit0 = (uint32_t)car.accuracyM + ctx_.accuracyM + p_.relayMarginM;
        const uint32_t limit = limit0 > p_.relayMinDistanceM ? limit0 : p_.relayMinDistanceM;
        if (distanceM(car.latE7, car.lonE7, ctx_.latE7, ctx_.lonE7) > limit) ++distStreak_;
        else distStreak_ = 0;
    } else {
        distStreak_ = 0;
    }
    // Carro a andar (GNSS) e telemóvel parado.
    if (car.hasFix && car.speedKmh >= p_.relayCarMinKmh && !ctx_.moving && ctx_.speedDms < p_.relayPhoneStillDms) ++motionStreak_;
    else motionStreak_ = 0;
    return distStreak_ >= p_.relayDistanceSamples || motionStreak_ >= p_.relayMotionSamples;
}

void KeyMonitor::resetAll() {
    authorized_ = false; ignAlerted_ = false; leftAlerted_ = false;
    forgottenCandidate_ = false; forgottenAlerted_ = false;
    distStreak_ = 0; motionStreak_ = 0; relayAlerted_ = false; newCtx_ = false;
    episode_ = false; episodeAlerted_ = false; stillRun_ = false;
}

KeyOutput KeyMonitor::update(uint32_t now, const CarState& car, bool enrolled) {
    KeyOutput o;
    const int ign = car.ignition;
    if (!enrolled) { lastIgn_ = ign; resetAll(); return o; }
    const bool present = presentRecent(now);
    // Uma AUTH recebida até 60 s antes de "from" (ou depois) autoriza.
    auto authSince = [&](uint32_t from) {
        return hasAuth_ && (int32_t)(lastAuth_ - (from - p_.authBeforeIgnitionMs)) >= 0;
    };
    auto relayStep = [&]() -> bool {
        if (relayCheck(car) && !relayAlerted_) {
            relayAlerted_ = true;
            authorized_ = false;
            return true;
        }
        return false;
    };

    if (ign >= 0) {
        episode_ = false; episodeAlerted_ = false; stillRun_ = false;
        if (ign == 1 && lastIgn_ != 1) {                    // ignição acabou de ligar
            ignOnSince_ = now;
            ignAlerted_ = false; leftAlerted_ = false; relayAlerted_ = false;
            distStreak_ = 0; motionStreak_ = 0;
            authorized_ = authSince(now);
        } else if (ign == 0 && lastIgn_ != 0) {             // acabou de estacionar
            parkedSince_ = now;
            forgottenCandidate_ = present;
            forgottenAlerted_ = false;
        }
        lastIgn_ = ign;

        if (ign == 1) {
            if (!authorized_ && !relayAlerted_ && authSince(ignOnSince_)) authorized_ = true;
            if (relayStep()) {
                o.event = KeyEvent::RELAY_SUSPECTED;
            } else if (!authorized_ && !ignAlerted_ && !relayAlerted_ &&
                       (uint32_t)(now - ignOnSince_) >= p_.ignitionGraceMs) {
                ignAlerted_ = true;
                o.event = KeyEvent::IGNITION_WITHOUT_KEY;
            } else if (authorized_ && car.moving && !leftAlerted_ && hasPresence_ &&
                       (uint32_t)(now - lastPresence_) >= p_.leftMovingMs) {
                leftAlerted_ = true;
                o.event = KeyEvent::PHONE_LEFT_MOVING;
            }
        } else {
            newCtx_ = false;
            if (!present) forgottenCandidate_ = false;
            if (forgottenCandidate_ && !forgottenAlerted_ && !car.moving &&
                (uint32_t)(now - parkedSince_) >= p_.forgottenAfterMs) {
                forgottenAlerted_ = true;
                o.event = KeyEvent::PHONE_FORGOTTEN;
            }
        }
    } else {
        // Sem sensor de tensão: o "ciclo" é um episódio de movimento.
        lastIgn_ = ign;
        const bool inMotion = car.moving || (car.hasFix && car.speedKmh >= p_.movingMinKmh);
        if (inMotion) {
            stillRun_ = false;
            if (!episode_) {
                episode_ = true; episodeAlerted_ = false; episodeSince_ = now;
                leftAlerted_ = false; relayAlerted_ = false; distStreak_ = 0; motionStreak_ = 0;
                authorized_ = authSince(now);
            }
        } else if (episode_) {
            if (!stillRun_) { stillRun_ = true; stillSince_ = now; }
            else if ((uint32_t)(now - stillSince_) >= p_.episodeEndStillMs) { episode_ = false; stillRun_ = false; }
        }
        if (episode_) {
            if (!authorized_ && !relayAlerted_ && authSince(episodeSince_)) authorized_ = true;
            if (relayStep()) {
                o.event = KeyEvent::RELAY_SUSPECTED;
            } else if (!authorized_ && !episodeAlerted_ && !relayAlerted_ &&
                       (uint32_t)(now - episodeSince_) >= p_.movingNoKeyMs) {
                episodeAlerted_ = true;
                o.event = KeyEvent::MOVING_WITHOUT_KEY;
            } else if (authorized_ && inMotion && !leftAlerted_ && hasPresence_ &&
                       (uint32_t)(now - lastPresence_) >= p_.leftMovingMs) {
                leftAlerted_ = true;
                o.event = KeyEvent::PHONE_LEFT_MOVING;
            }
        } else {
            newCtx_ = false;
        }
    }
    o.ownerPresent = present;
    o.cycleAuthorized = authorized_;
    return o;
}

}  // namespace sxk
