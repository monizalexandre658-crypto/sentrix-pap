#include "sxs_voltage.h"

namespace sxs {

// Sem a tensão recuperar, a referência volta a acompanhar a medida ao fim de 10 min (uma carga nova permanente,
// ou uma porta deixada aberta, não pode deixar o detetor desarmado para sempre).
static const uint32_t ACCESS_RESYNC_MS = 10UL * 60UL * 1000UL;

const char* voltageEventStr(VoltageEvent e) {
    switch (e) {
        case VoltageEvent::IGNITION_ON:      return "IGNITION_ON";
        case VoltageEvent::IGNITION_OFF:     return "IGNITION_OFF";
        case VoltageEvent::POWER_LOST:       return "POWER_LOST";
        case VoltageEvent::POWER_RECOVERED:  return "POWER_RECOVERED";
        case VoltageEvent::ACCESS_SUSPECTED: return "ACCESS_SUSPECTED";
        default:                             return "NONE";
    }
}

// Condição que tem de durar `holdMs` seguidos. Devolve true no instante em que completa.
static bool held(bool cond, uint32_t now, bool& running, uint32_t& since, uint32_t holdMs) {
    if (!cond) { running = false; return false; }
    if (!running) { running = true; since = now; }
    return (uint32_t)(now - since) >= holdMs;
}

VoltageOutput VoltageMonitor::update(uint32_t now, int32_t mv) {
    VoltageOutput o;
    if (mv < p_.minValidMv || mv > p_.maxValidMv) {
        o.fastMv = has_ ? (int32_t)fast_ : -1;
        o.baselineMv = has_ ? (int32_t)base_ : -1;
        return o;
    }
    if (!has_) {
        has_ = true;
        fast_ = base_ = (float)mv;
        lastMs_ = now; nearBaseMs_ = now;
        powered_ = mv >= p_.powerLostMv;
        o.fastMv = o.baselineMv = mv;
        return o;
    }
    const uint32_t dt = now - lastMs_;
    lastMs_ = now;
    fast_ += ((float)mv - fast_) * ((float)dt / (float)(p_.fastTauMs + dt));
    const int32_t f = (int32_t)fast_;
    const float drop = base_ - fast_;

    // ── Alimentação ──
    if (powered_) {
        if (held(f < p_.powerLostMv, now, lowRun_, lowSince_, p_.powerLostMs)) {
            powered_ = false; lowRun_ = false;
            ignition_ = false; ignOnRun_ = ignOffRun_ = false;   // sem alimentação não se sabe da ignição
            dipRun_ = false; armed_ = false; rearmRun_ = false;
            o.event = VoltageEvent::POWER_LOST;
        }
    } else {
        lowRun_ = false;
        if (held(f >= p_.powerOkMv, now, okRun_, okSince_, p_.powerOkMs)) {
            powered_ = true; okRun_ = false;
            base_ = fast_; armed_ = false; rearmRun_ = false; disarmedAt_ = now;
            o.event = VoltageEvent::POWER_RECOVERED;
        }
    }

    // ── Ignição (só com alimentação) ──
    if (o.event == VoltageEvent::NONE && powered_) {
        if (!ignition_) {
            ignOffRun_ = false;
            if (held(f >= p_.ignitionOnMv, now, ignOnRun_, ignOnSince_, p_.ignitionOnMs)) {
                ignition_ = true; ignOnRun_ = false; dipRun_ = false;
                o.event = VoltageEvent::IGNITION_ON;
            }
        } else {
            ignOnRun_ = false;
            if (held(f <= p_.ignitionOffMv, now, ignOffRun_, ignOffSince_, p_.ignitionOffMs)) {
                ignition_ = false; ignOffRun_ = false;
                // A tensão desce ao parar o motor: não é uma porta. Nova referência e espera até estabilizar.
                base_ = fast_; armed_ = false; rearmRun_ = false; disarmedAt_ = now;
                o.event = VoltageEvent::IGNITION_OFF;
            }
        }
    }

    // ── Acesso suspeito (ignição desligada, com alimentação) ──
    if (o.event == VoltageEvent::NONE && powered_ && !ignition_) {
        if (armed_) {
            if (drop < (float)p_.accessRearmMv) nearBaseMs_ = now;
            if (!dipRun_) {
                if (drop > (float)p_.accessMaxDropMv) {
                    armed_ = false; rearmRun_ = false; disarmedAt_ = now;   // arranque ou corte: não é uma porta
                } else if (drop >= (float)p_.accessDropMv) {
                    if ((uint32_t)(now - nearBaseMs_) <= p_.accessRiseMs) { dipRun_ = true; dipStart_ = now; }
                    else base_ = fast_;      // descida lenta (bateria a descarregar, frio): acompanha
                }
            } else if (drop > (float)p_.accessMaxDropMv) {
                dipRun_ = false; armed_ = false; rearmRun_ = false; disarmedAt_ = now;
            } else if (drop < (float)p_.accessDropMv) {
                dipRun_ = false;              // durou pouco: um pico, não uma porta
            } else if ((uint32_t)(now - dipStart_) >= p_.accessHoldMs) {
                dipRun_ = false; armed_ = false; rearmRun_ = false; disarmedAt_ = now;
                o.event = VoltageEvent::ACCESS_SUSPECTED;
                o.dropMv = (int32_t)drop;
            }
        } else {
            if (held(drop <= (float)p_.accessRearmMv, now, rearmRun_, rearmSince_, p_.accessRearmMs)) {
                armed_ = true; rearmRun_ = false; nearBaseMs_ = now;
            } else if (!rearmRun_ && (uint32_t)(now - disarmedAt_) >= ACCESS_RESYNC_MS) {
                base_ = fast_; disarmedAt_ = now;   // a tensão não voltou: nova referência
            }
        }
    }

    // A referência só acompanha a medida fora de uma queda (senão "aprendia" a porta aberta).
    const bool follow = !dipRun_ && (armed_ || drop <= (float)p_.accessRearmMv || ignition_);
    if (follow) base_ += (fast_ - base_) * ((float)dt / (float)(p_.baselineTauMs + dt));

    o.fastMv = (int32_t)fast_;
    o.baselineMv = (int32_t)base_;
    return o;
}

}  // namespace sxs
