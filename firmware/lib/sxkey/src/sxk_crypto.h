#pragma once
// SentriX — SHA-256 (FIPS 180-4) e HMAC-SHA256 (RFC 2104) portáteis, para a chave do telemóvel.
// Sem dependências: o mesmo código corre no ESP32 e nos testes nativos (vetores NIST e RFC 4231).

#include <stdint.h>
#include <stddef.h>

namespace sxk {

static const size_t SHA256_LEN = 32;

class Sha256 {
public:
    Sha256() { reset(); }
    void reset();
    void update(const uint8_t* data, size_t len);
    void finish(uint8_t out[SHA256_LEN]);
private:
    void block(const uint8_t* p);
    uint32_t h_[8];
    uint8_t buf_[64];
    size_t bufLen_ = 0;
    uint64_t totalLen_ = 0;
};

void sha256(const uint8_t* data, size_t len, uint8_t out[SHA256_LEN]);
void hmacSha256(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t msgLen, uint8_t out[SHA256_LEN]);

// Comparação em tempo constante (não revela em que byte a etiqueta difere).
bool equalConstTime(const uint8_t* a, const uint8_t* b, size_t len);

}  // namespace sxk
