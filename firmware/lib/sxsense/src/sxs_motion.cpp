#include "sxs_motion.h"
#include <math.h>

namespace sxs {

const char* motionKindStr(MotionKind k) {
    switch (k) {
        case MotionKind::IMPACT: return "IMPACT";
        case MotionKind::TILT:   return "TILT";
        case MotionKind::MOTION: return "MOTION";
        case MotionKind::TOW:    return "TOW";
        default:                 return "NONE";
    }
}

static const float RAD2DEG = 57.2957795f;

float MotionMonitor::tiltFromRef(float x, float y, float z) const {
    const float n = sqrtf(x * x + y * y + z * z);
    if (n < 1.0f) return 0;
    float c = (x * rx_ + y * ry_ + z * rz_) / n;
    if (c > 1.0f) c = 1.0f;
    if (c < -1.0f) c = -1.0f;
    return acosf(c) * RAD2DEG;
}

bool MotionMonitor::cooled(MotionKind k, uint32_t now) const {
    const int i = (int)k;
    return !fired_[i] || (uint32_t)(now - lastEvent_[i]) >= p_.cooldownMs;
}

void MotionMonitor::mark(MotionKind k, uint32_t now) {
    fired_[(int)k] = true;
    lastEvent_[(int)k] = now;
}

MotionOutput MotionMonitor::update(uint32_t now, const Accel& a, int ign) {
    MotionOutput o;
    const bool ignitionOn = ign == 1;
    const float x = a.x, y = a.y, z = a.z;
    const float mag = sqrtf(x * x + y * y + z * z);
    const int32_t dev = (int32_t)fabsf(mag - 1000.0f);

    // Pancada: amostra isolada (com a ignição ligada, buracos da estrada não contam).
    if (dev >= p_.impactMg) {
        lastActivityMs_ = now;
        if (!ignitionOn && cooled(MotionKind::IMPACT, now)) {
            mark(MotionKind::IMPACT, now);
            o.event = MotionKind::IMPACT;
            o.peakMg = dev;
        }
    }

    // Janela de 1 s: desvio-padrão de |a| (vibração) e direção média (inclinação).
    if (!winOpen_) { winOpen_ = true; winStart_ = now; sum_ = sumSq_ = sx_ = sy_ = sz_ = 0; n_ = 0; }
    sum_ += mag; sumSq_ += (double)mag * mag; sx_ += x; sy_ += y; sz_ += z; ++n_;

    if ((uint32_t)(now - winStart_) >= 1000 && n_ >= 2) {
        winOpen_ = false;
        const double mean = sum_ / n_;
        double var = sumSq_ / n_ - mean * mean;
        if (var < 0) var = 0;
        const double sd = sqrt(var);
        const bool active = sd >= p_.motionStdMg;
        const bool still = sd < p_.stillStdMg;
        if (active) lastActivityMs_ = now;
        hist_ = (uint8_t)((hist_ << 1) | (active ? 1 : 0));
        if (histLen_ < 8) ++histLen_;
        uint8_t mask = (uint8_t)((p_.motionWindows >= 8) ? 0xFF : ((1u << p_.motionWindows) - 1));
        uint8_t bits = hist_ & mask, cnt = 0;
        while (bits) { cnt += bits & 1; bits >>= 1; }
        moving_ = cnt >= p_.motionMinActive;

        const float mx = (float)(sx_ / n_), my = (float)(sy_ / n_), mz = (float)(sz_ / n_);
        const float mn = sqrtf(mx * mx + my * my + mz * mz);

        // Referência de estacionado: depois de 30 s quieto (só com a ignição desligada).
        if (still && !ignitionOn) {
            if (!stillRun_) { stillRun_ = true; stillSince_ = now; }
            if ((uint32_t)(now - stillSince_) >= p_.settleMs && mn > 500.0f) {
                rx_ = mx / mn; ry_ = my / mn; rz_ = mz / mn;
                hasRef_ = true;
                tiltOut_ = false; tiltRun_ = false;
                stillSince_ = now;      // revê a referência a cada 30 s quieto
            }
        } else {
            stillRun_ = false;
        }

        // Inclinação face à referência.
        if (hasRef_ && mn > 500.0f) {
            lastTilt_ = tiltFromRef(mx, my, mz);
            if (lastTilt_ >= p_.tiltDeg) {
                if (!tiltRun_) { tiltRun_ = true; tiltSince_ = now; }
                if ((uint32_t)(now - tiltSince_) >= p_.tiltHoldMs) tiltOut_ = true;
            } else {
                tiltRun_ = false;
                if (lastTilt_ < p_.tiltDeg / 2) tiltOut_ = false;
            }
        }

        if (o.event == MotionKind::NONE && !ignitionOn) {
            if (moving_ && tiltOut_ && cooled(MotionKind::TOW, now)) {
                mark(MotionKind::TOW, now); o.event = MotionKind::TOW;
            } else if (tiltOut_ && !moving_ && cooled(MotionKind::TILT, now)) {
                mark(MotionKind::TILT, now); o.event = MotionKind::TILT;
            } else if (moving_ && !tiltOut_ && cooled(MotionKind::MOTION, now)) {
                mark(MotionKind::MOTION, now); o.event = MotionKind::MOTION;
            }
        }
    }

    o.moving = moving_;
    o.driving = moving_ && ignitionOn;
    o.tiltDeg = hasRef_ ? lastTilt_ : -1;
    return o;
}

TamperEvent TamperMonitor::update(uint32_t now, bool openLevel) {
    if (!known_) {
        known_ = true;
        state_ = openLevel;
        // Caixa já aberta ao arrancar/acordar: abriram-na com o dispositivo desligado ou a dormir.
        return openLevel ? TamperEvent::OPENED : TamperEvent::NONE;
    }
    if (openLevel == state_) { pending_ = false; return TamperEvent::NONE; }
    if (!pending_) { pending_ = true; pendingSince_ = now; return TamperEvent::NONE; }
    if ((uint32_t)(now - pendingSince_) < DEBOUNCE_MS) return TamperEvent::NONE;
    pending_ = false;
    state_ = openLevel;
    return openLevel ? TamperEvent::OPENED : TamperEvent::CLOSED;
}

}  // namespace sxs
