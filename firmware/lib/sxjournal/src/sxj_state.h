#pragma once
// SentriX V6.3 — conteúdo do diário (payload), regra conservadora do pendente e
// reserva da sessão de arranque da caixa negra quando não há gerador aleatório.

#include "sxj_journal.h"
#include <stdint.h>
#include <stddef.h>

namespace sxj {

enum class Phase : uint8_t { NONE = 0, PENDING_EXEC = 1, ACTUATING = 2 };
enum class BootOutcome : uint8_t { NONE, NOT_STARTED, NOT_REACHED, UNKNOWN };

struct JournalState {
    uint64_t epoch = 0;
    uint8_t  chainId[16] = {0};
    uint64_t appliedSeq = 0;
    uint64_t resultSeq = 0;
    uint8_t  storedMode = 0;        // 0 NORMAL, 1 QUARANTINE, 2 RECOVERY
    uint64_t recoveryId = 0;
    // Pendente
    Phase    phase = Phase::NONE;
    uint8_t  commandId[16] = {0};
    uint64_t pendingSeq = 0;
    uint32_t attempt = 0;
    uint8_t  target = 0;
    // Último resultado
    uint8_t  lastResultKind = 0;
    uint64_t lastResultSeq = 0;
    uint8_t  lastResultAcked = 0;
    // Estado físico
    uint8_t  confidence = 0;        // 0 UNKNOWN, 1 UNVERIFIED, 2 VERIFIED
    uint8_t  physicalRetries = 0;
    // Caixa negra: contador de sessões quando não há gerador
    uint64_t bbSession = 0;
};

static const uint8_t STATE_CODEC_VERSION = 1;
static const size_t  STATE_SIZE = 128;

void encodeState(const JournalState& s, uint8_t out[STATE_SIZE]);
bool decodeState(const uint8_t* in, size_t len, JournalState* out);

// Resultado de um pendente encontrado no arranque.
//  - sem interrupção: PENDING_EXEC → NOT_STARTED (o impulso só começa depois de ACTUATING persistido)
//  - NAI (escrita interrompida): PENDING_EXEC nunca é NOT_STARTED, porque o registo
//    seguinte (ACTUATING) pode ter existido e degradado
//  - ACTUATING: NOT_REACHED só se o sensor confirmar o estado anterior; senão UNKNOWN
BootOutcome resolvePendingOnBoot(const JournalState& s, bool interrupted, bool sensorVerifiedPrevious);

// A reserva do J dedicado (write-before-use) deixou de ser pública: passa sempre pela
// contagem de tentativas, dentro de chooseBootSession (sxj_boot.h, correção I2).

}  // namespace sxj
