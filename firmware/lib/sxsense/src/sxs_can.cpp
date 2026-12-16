#include "sxs_can.h"
#include <stdio.h>
#include <string.h>

namespace sxs {

static const uint32_t OBD_SESSION_IDLE_MS = 30000;

const char* obdLevelStr(ObdLevel l) {
    switch (l) {
        case ObdLevel::SENSITIVE: return "SENSITIVE";
        case ObdLevel::HIGH_RISK: return "HIGH_RISK";
        default:                  return "NONE";
    }
}

static bool isDiagRequestId(const CanFrame& f) {
    if (!f.extended) return f.id == 0x7DF || (f.id >= 0x7E0 && f.id <= 0x7E7);
    const uint32_t id = f.id & 0x1FFFFFFFu;
    return id == 0x18DB33F1u || (id & 0x1FFF00FFu) == 0x18DA00F1u;
}

// Posição do byte de serviço na trama ISO-TP, ou -1.
static int serviceIndex(const CanFrame& f) {
    if (!isDiagRequestId(f) || f.dlc < 2) return -1;
    const uint8_t pci = f.data[0] >> 4;
    if (pci == 0x0) return (f.data[0] & 0x0F) >= 1 ? 1 : -1;      // trama única
    if (pci == 0x1) return f.dlc >= 3 ? 2 : -1;                     // primeira trama
    return -1;                                                      // continuação ou controlo de fluxo
}

int diagRequestService(const CanFrame& f) {
    const int i = serviceIndex(f);
    return i < 0 ? -1 : f.data[i];
}

int diagRequestSubfunction(const CanFrame& f) {
    const int i = serviceIndex(f);
    if (i < 0) return -1;
    if (i == 1 && (f.data[0] & 0x0F) < 2) return -1;   // trama única só com o serviço
    if (i + 1 >= f.dlc) return -1;
    return f.data[i + 1];
}

bool isHighRiskService(int s) {
    return s == 0x27 || s == 0x2E || s == 0x31 || (s >= 0x34 && s <= 0x37) || s == 0x3D;
}

bool isSensitiveService(int s, int sub) {
    if (s < 0) return false;
    if (s == 0x10) return sub >= 0 && (sub & 0x7F) != 0x01;   // sessão de diagnóstico diferente da normal
    return isHighRiskService(s) || s == 0x11 || s == 0x14 || s == 0x28 || s == 0x2F || s == 0x85;
}

void ObdSessionDetector::addService(uint8_t s) {
    for (uint8_t i = 0; i < count_; ++i) if (services_[i] == s) return;
    if (count_ < sizeof(services_)) services_[count_++] = s;
}

ObdOutput ObdSessionDetector::snapshot(ObdEvent e) const {
    ObdOutput o;
    o.event = e;
    o.level = level_;
    memcpy(o.services, services_, sizeof(services_));
    o.serviceCount = count_;
    o.frames = frames_;
    return o;
}

ObdOutput ObdSessionDetector::onFrame(uint32_t now, const CanFrame& f) {
    const int s = diagRequestService(f);
    if (s < 0) return ObdOutput();
    if (!isSensitiveService(s, diagRequestSubfunction(f))) {
        if (s >= 0x01 && s <= 0x0A) ++reads_;
        return ObdOutput();
    }
    const ObdLevel lvl = isHighRiskService(s) ? ObdLevel::HIGH_RISK : ObdLevel::SENSITIVE;
    lastMs_ = now;
    ++frames_;
    addService((uint8_t)s);
    if (!active_) {
        active_ = true; startMs_ = now; level_ = lvl;
        return snapshot(ObdEvent::STARTED);
    }
    if (lvl > level_) {
        level_ = lvl;
        return snapshot(ObdEvent::ESCALATED);
    }
    return ObdOutput();
}

ObdOutput ObdSessionDetector::tick(uint32_t now) {
    if (!active_ || (uint32_t)(now - lastMs_) < OBD_SESSION_IDLE_MS) return ObdOutput();
    ObdOutput o = snapshot(ObdEvent::ENDED);
    o.durationMs = lastMs_ - startMs_;
    active_ = false; level_ = ObdLevel::NONE; count_ = 0; frames_ = 0;
    memset(services_, 0, sizeof(services_));
    return o;
}

static const uint32_t BITRATES[4] = {500000, 250000, 125000, 1000000};

uint32_t BitrateProbe::bitrate() const { return BITRATES[idx_]; }

bool BitrateProbe::tick(uint32_t now) {
    if (locked_) return false;
    if ((uint32_t)(now - since_) < WINDOW_MS) return false;
    // Velocidade certa: tramas recebidas e (quase) nenhum erro.
    if (frames_ >= 10 && errors_ * 10 <= frames_) { locked_ = true; return false; }
    idx_ = (uint8_t)((idx_ + 1) % 4);
    since_ = now; frames_ = 0; errors_ = 0;
    return true;
}

size_t buildObdMetadata(const ObdOutput& o, int ignition, char* out, size_t cap) {
    if (!out || cap == 0 || o.event == ObdEvent::NONE) return 0;
    size_t len = 0;
    auto put = [&](const char* fmt, auto... args) -> bool {
        const int w = snprintf(out + len, cap - len, fmt, args...);
        if (w < 0 || (size_t)w >= cap - len) return false;
        len += (size_t)w;
        return true;
    };
    bool ok = put("{\"level\":\"%s\",\"services\":[", obdLevelStr(o.level));
    for (uint8_t i = 0; ok && i < o.serviceCount; ++i) ok = put(i ? ",\"0x%02X\"" : "\"0x%02X\"", (unsigned)o.services[i]);
    if (ok) ok = put("],\"frames\":%lu", (unsigned long)o.frames);
    if (ok && ignition >= 0) ok = put(",\"ignition\":%s", ignition ? "true" : "false");
    if (ok && o.event == ObdEvent::ENDED) ok = put(",\"ended\":true,\"durationSec\":%lu", (unsigned long)(o.durationMs / 1000));
    if (ok) ok = put("}");
    if (!ok) { out[0] = '\0'; return 0; }
    return len;
}

bool appendModeAlert(char* buf, size_t cap, const char* mode, bool alert) {
    if (!buf || !mode) return false;
    for (const char* p = mode; *p; ++p) if (!((*p >= 'A' && *p <= 'Z') || *p == '_')) return false;
    const size_t n = strnlen(buf, cap);
    if (n < 2 || n >= cap || buf[0] != '{' || buf[n - 1] != '}') return false;
    char tail[64];
    const int w = snprintf(tail, sizeof(tail), "%s\"mode\":\"%s\",\"alert\":%s}", n > 2 ? "," : "", mode, alert ? "true" : "false");
    if (w < 0 || (size_t)w >= sizeof(tail) || n - 1 + (size_t)w >= cap) return false;
    memcpy(buf + n - 1, tail, (size_t)w + 1);
    return true;
}

}  // namespace sxs
