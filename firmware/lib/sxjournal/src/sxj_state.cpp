#include "sxj_state.h"
#include <string.h>

namespace sxj {

namespace {
struct Writer {
    uint8_t* p; size_t i = 0;
    void u8(uint8_t v) { p[i++] = v; }
    void u32(uint32_t v) { for (int k = 0; k < 4; ++k) p[i++] = (uint8_t)(v >> (8 * k)); }
    void u64(uint64_t v) { for (int k = 0; k < 8; ++k) p[i++] = (uint8_t)(v >> (8 * k)); }
    void bytes(const uint8_t* b, size_t n) { memcpy(p + i, b, n); i += n; }
};
struct Reader {
    const uint8_t* p; size_t i = 0;
    uint8_t u8() { return p[i++]; }
    uint32_t u32() { uint32_t v = 0; for (int k = 0; k < 4; ++k) v |= (uint32_t)p[i++] << (8 * k); return v; }
    uint64_t u64() { uint64_t v = 0; for (int k = 0; k < 8; ++k) v |= (uint64_t)p[i++] << (8 * k); return v; }
    void bytes(uint8_t* b, size_t n) { memcpy(b, p + i, n); i += n; }
};
}  // namespace

void encodeState(const JournalState& s, uint8_t out[STATE_SIZE]) {
    memset(out, 0, STATE_SIZE);
    Writer w{out};
    w.u8(STATE_CODEC_VERSION);
    w.u64(s.epoch);
    w.bytes(s.chainId, 16);
    w.u64(s.appliedSeq);
    w.u64(s.resultSeq);
    w.u8(s.storedMode);
    w.u64(s.recoveryId);
    w.u8((uint8_t)s.phase);
    w.bytes(s.commandId, 16);
    w.u64(s.pendingSeq);
    w.u32(s.attempt);
    w.u8(s.target);
    w.u8(s.lastResultKind);
    w.u64(s.lastResultSeq);
    w.u8(s.lastResultAcked);
    w.u8(s.confidence);
    w.u8(s.physicalRetries);
    w.u64(s.bbSession);
}

bool decodeState(const uint8_t* in, size_t len, JournalState* out) {
    if (len != STATE_SIZE || in[0] != STATE_CODEC_VERSION) return false;
    Reader r{in};
    r.u8();
    JournalState s;
    s.epoch = r.u64();
    r.bytes(s.chainId, 16);
    s.appliedSeq = r.u64();
    s.resultSeq = r.u64();
    s.storedMode = r.u8();
    s.recoveryId = r.u64();
    uint8_t ph = r.u8();
    if (ph > (uint8_t)Phase::ACTUATING) return false;
    s.phase = (Phase)ph;
    r.bytes(s.commandId, 16);
    s.pendingSeq = r.u64();
    s.attempt = r.u32();
    s.target = r.u8();
    s.lastResultKind = r.u8();
    s.lastResultSeq = r.u64();
    s.lastResultAcked = r.u8();
    s.confidence = r.u8();
    s.physicalRetries = r.u8();
    s.bbSession = r.u64();
    *out = s;
    return true;
}

BootOutcome resolvePendingOnBoot(const JournalState& s, bool interrupted, bool sensorVerifiedPrevious) {
    switch (s.phase) {
        case Phase::NONE:
            return BootOutcome::NONE;
        case Phase::PENDING_EXEC:
            if (!interrupted) return BootOutcome::NOT_STARTED;
            return sensorVerifiedPrevious ? BootOutcome::NOT_REACHED : BootOutcome::UNKNOWN;
        case Phase::ACTUATING:
            return sensorVerifiedPrevious ? BootOutcome::NOT_REACHED : BootOutcome::UNKNOWN;
    }
    return BootOutcome::UNKNOWN;
}

}  // namespace sxj
