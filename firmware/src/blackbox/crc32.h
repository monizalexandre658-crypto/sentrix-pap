#pragma once
#include <stdint.h>
#include <stddef.h>

// CRC32 (IEEE 802.3 polynomial 0xEDB88320, little-endian)
// Used for event record integrity validation.

inline uint32_t crc32_update(uint32_t crc, const uint8_t* data, size_t len) {
    crc ^= 0xFFFFFFFFu;
    for (size_t i = 0; i < len; ++i) {
        crc ^= data[i];
        for (int j = 0; j < 8; ++j) {
            crc = (crc >> 1) ^ (0xEDB88320u & -(crc & 1u));
        }
    }
    return crc ^ 0xFFFFFFFFu;
}

inline uint32_t crc32(const uint8_t* data, size_t len) {
    return crc32_update(0, data, len);
}
