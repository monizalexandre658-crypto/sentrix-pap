#include "sxj_time.h"
#include <string.h>

namespace sxj {

static const uint8_t TIME_MAGIC[4] = {'S', 'X', 'C', '1'};

static uint32_t be32(const uint8_t* p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}
static uint64_t be64(const uint8_t* p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; ++i) v = (v << 8) | p[i];
    return v;
}

TimeResult acceptServerTime(const uint8_t* msg, size_t len, const uint8_t* sig, size_t sigLen,
                            uint32_t deviceId, const uint8_t nonce[16],
                            SigVerifier verify, void* ctx, uint64_t* serverSec) {
    if (!msg || len != TIME_MSG_SIZE || memcmp(msg, TIME_MAGIC, 4) != 0) return TimeResult::MALFORMED;
    if (!sig || sigLen == 0 || !verify) return TimeResult::BAD_SIGNATURE;
    if (be32(msg + 4) != deviceId) return TimeResult::WRONG_DEVICE;
    if (memcmp(msg + 8, nonce, 16) != 0) return TimeResult::WRONG_NONCE;
    if (!verify(msg, len, sig, sigLen, ctx)) return TimeResult::BAD_SIGNATURE;
    const uint64_t t = be64(msg + 24);
    if (t < TIME_MIN_PLAUSIBLE_SEC || t > TIME_MAX_PLAUSIBLE_SEC) return TimeResult::IMPLAUSIBLE;
    *serverSec = t;
    return TimeResult::OK;
}

}  // namespace sxj
