#pragma once
// CRC32C (Castagnoli, polinómio refletido 0x82F63B78). Só deteta corrupção acidental;
// não protege contra adulteração intencional.

#include <stdint.h>
#include <stddef.h>

namespace sxj {

inline uint32_t crc32c(const uint8_t* data, size_t len, uint32_t crc = 0) {
    crc = ~crc;
    for (size_t i = 0; i < len; ++i) {
        crc ^= data[i];
        for (int b = 0; b < 8; ++b) {
            crc = (crc >> 1) ^ (0x82F63B78u & (0u - (crc & 1u)));
        }
    }
    return ~crc;
}

}  // namespace sxj
