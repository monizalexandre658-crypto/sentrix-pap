#pragma once
// SentriX — hora do servidor assinada (pedido independente do HELLO).
//
// Necessária para repor o orçamento de escritas (sxj_boot.h, I1): com o orçamento gasto não há
// época nova nem HELLO, por isso a hora não pode depender da sessão.
//
// Resposta do servidor (big-endian, igual a backend/src/services/device-session/server-time.ts):
//   "SXC1" | deviceId u32 | nonce (16 B) | hora do servidor em segundos u64   = 32 B
//   + assinatura ECDSA P-256 DER sobre esses 32 B, com a chave do servidor.
// O nonce é gerado em cada arranque e liga a resposta a este pedido (sem repetição de respostas
// antigas). Sem gerador aleatório pronto o nonce é fraco: nesse caso não se pede a hora.
//
// A verificação da assinatura é injetada (no ESP32: mbedtls_pk_verify com a chave pública do
// servidor gravada no firmware). A biblioteca não guarda segredos.

#include <stdint.h>
#include <stddef.h>

namespace sxj {

static const size_t   TIME_MSG_SIZE = 32;
static const uint64_t TIME_MIN_PLAUSIBLE_SEC = 1735689600ULL;   // 2025-01-01T00:00:00Z
static const uint64_t TIME_MAX_PLAUSIBLE_SEC = 1ULL << 40;

typedef bool (*SigVerifier)(const uint8_t* msg, size_t len, const uint8_t* sig, size_t sigLen, void* ctx);

enum class TimeResult : uint8_t { OK, MALFORMED, WRONG_DEVICE, WRONG_NONCE, BAD_SIGNATURE, IMPLAUSIBLE };

// Só devolve OK (e escreve *serverSec) se o formato, o dispositivo, o nonce, a assinatura e a
// plausibilidade da hora estiverem todos certos. Em qualquer outro caso, *serverSec fica intacto.
TimeResult acceptServerTime(const uint8_t* msg, size_t len, const uint8_t* sig, size_t sigLen,
                            uint32_t deviceId, const uint8_t nonce[16],
                            SigVerifier verify, void* ctx, uint64_t* serverSec);

}  // namespace sxj
