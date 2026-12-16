// SentriX — "Ninguém fica para trás" (ver sxs_occupant.h).
#include "sxs_occupant.h"

namespace sxs {

const char* occupantClearStr(OccupantClear c) {
    switch (c) {
        case OccupantClear::OWNER_RETURNED: return "OWNER_RETURNED";
        case OccupantClear::NO_PRESENCE:    return "NO_PRESENCE";
        case OccupantClear::DISABLED:       return "DISABLED";
        default:                            return "NONE";
    }
}

const char* occupantTriggerStr(OccupantTrigger t) {
    switch (t) {
        case OccupantTrigger::PHONE_AWAY:     return "PHONE_AWAY";
        case OccupantTrigger::PARKED_TIMEOUT: return "PARKED_TIMEOUT";
        default:                              return "NONE";
    }
}

void OccupantMonitor::reset() {
    offKnown_ = awayKnown_ = inRun_ = active_ = false;
    offSinceMs_ = awaySinceMs_ = runStartMs_ = lastPresenceMs_ = lastSentMs_ = 0;
    trigger_ = OccupantTrigger::NONE;
    lastTempValid_ = false; lastTempC_ = 0.0f;
}

OccupantOutput OccupantMonitor::update(const OccupantInputs& in) {
    OccupantOutput o;
    const uint32_t now = in.nowMs;
    o.tempValid = in.tempValid;
    o.tempC = in.tempC;

    // Ignição: desligada ou desconhecida conta desde a primeira vez que se vê assim.
    if (in.ignition == 1) offKnown_ = false;
    else if (!offKnown_) { offKnown_ = true; offSinceMs_ = now; }

    // Telemóvel-chave fora de alcance desde quando.
    if (in.phoneNear == 0) { if (!awayKnown_) { awayKnown_ = true; awaySinceMs_ = now; } }
    else awayKnown_ = false;

    // Presença contínua, tolerando falhas curtas (o radar pode perder por instantes quem está muito quieto).
    if (in.radarOk && in.presence) {
        if (!inRun_) { inRun_ = true; runStartMs_ = now; }
        lastPresenceMs_ = now;
    } else if (inRun_ && in.radarOk && now - lastPresenceMs_ > p_.presenceGapMs) {
        inRun_ = false;
    }
    o.presenceForMs = inRun_ ? now - runStartMs_ : 0;

    if (active_) {
        // Radar calado: não se sabe se ainda há alguém, por isso conta como presença (não termina o episódio).
        if (!in.radarOk) lastPresenceMs_ = now;
        OccupantClear why = OccupantClear::NONE;
        if (!in.enabled) why = OccupantClear::DISABLED;
        else if (in.ignition == 1 || in.phoneNear == 1) why = OccupantClear::OWNER_RETURNED;
        else if (in.radarOk && now - lastPresenceMs_ >= p_.clearAfterNoPresenceMs) why = OccupantClear::NO_PRESENCE;
        if (why != OccupantClear::NONE) {
            active_ = false;
            inRun_ = false;
            o.action = OccupantAction::CLEARED;
            o.clear = why;
            o.trigger = trigger_;
            return o;
        }
        o.trigger = trigger_;
        o.stayAwake = true;
        const bool hotter = in.tempValid && (!lastTempValid_ || in.tempC - lastTempC_ >= p_.repeatTempDeltaC);
        if (now - lastSentMs_ >= p_.repeatEveryMs || hotter) {
            o.action = OccupantAction::REPEAT;
            lastSentMs_ = now;
            if (in.tempValid) { lastTempValid_ = true; lastTempC_ = in.tempC; }
        }
        return o;
    }

    if (!in.enabled || !in.radarOk || in.ignition == 1) return o;
    o.stayAwake = inRun_;
    const bool armed = offKnown_ && now - offSinceMs_ >= p_.armAfterIgnitionOffMs;
    const bool confirmed = inRun_ && now - runStartMs_ >= p_.presenceConfirmMs;
    if (!armed || !confirmed) return o;

    OccupantTrigger t = OccupantTrigger::NONE;
    if (in.phoneNear == 0 && awayKnown_ && now - awaySinceMs_ >= p_.phoneAwayConfirmMs) t = OccupantTrigger::PHONE_AWAY;
    else if (in.phoneNear == -1 && now - offSinceMs_ >= p_.noKeyFallbackMs) t = OccupantTrigger::PARKED_TIMEOUT;
    if (t == OccupantTrigger::NONE) return o;

    active_ = true;
    trigger_ = t;
    lastSentMs_ = now;
    lastTempValid_ = in.tempValid;
    lastTempC_ = in.tempC;
    o.action = OccupantAction::LEFT_BEHIND;
    o.trigger = t;
    o.stayAwake = true;
    return o;
}

// ── Ld2410Parser ──
static const uint8_t HEAD[4] = {0xF4, 0xF3, 0xF2, 0xF1};
static const uint8_t TAIL[4] = {0xF8, 0xF7, 0xF6, 0xF5};

bool Ld2410Parser::feed(uint8_t b, RadarReport& out) {
    // Procura o cabeçalho byte a byte; um byte errado recomeça (verificando se ele próprio inicia um cabeçalho).
    if (len_ < 4) {
        if (b == HEAD[len_]) { buf_[len_++] = b; return false; }
        len_ = (b == HEAD[0]) ? 1 : 0;
        if (len_) buf_[0] = b;
        return false;
    }
    buf_[len_++] = b;
    if (len_ == 6) {
        need_ = (uint16_t)(buf_[4] | (buf_[5] << 8));
        if (need_ < 13 || (size_t)need_ + 10 > sizeof(buf_)) { ++bad_; len_ = 0; return false; }
        return false;
    }
    if (len_ < 6 || len_ < 6 + need_ + 4) return false;

    // Trama completa: [0..3] cabeçalho, [4..5] comprimento, [6..6+need) dados, 4 bytes de cauda.
    const uint8_t* d = buf_ + 6;
    const uint8_t* t = buf_ + 6 + need_;
    len_ = 0;
    for (int i = 0; i < 4; ++i) if (t[i] != TAIL[i]) { ++bad_; return false; }
    // Relatório básico (0x02) ou de engenharia (0x01): os primeiros 13 bytes têm o mesmo formato.
    if ((d[0] != 0x02 && d[0] != 0x01) || d[1] != 0xAA) { ++bad_; return false; }
    if (d[need_ - 2] != 0x55) { ++bad_; return false; }
    if (d[2] > 3) { ++bad_; return false; }
    out.state = d[2];
    out.movingCm = (uint16_t)(d[3] | (d[4] << 8));
    out.movingEnergy = d[5];
    out.stillCm = (uint16_t)(d[6] | (d[7] << 8));
    out.stillEnergy = d[8];
    out.detectCm = (uint16_t)(d[9] | (d[10] << 8));
    return true;
}

}  // namespace sxs
