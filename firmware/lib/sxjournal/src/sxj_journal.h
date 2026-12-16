#pragma once
// SentriX V6.3 — diário A/B com marcador de manutenção M (Fase 1, só lógica).
//
// Partição "sxjournal": setor 0 = A, setor 1 = B, setor 2 = M,
// setor 3 = contagem de tentativas de escrita no arranque (ver sxj_boot.h).
// Formato de cada setor:
//   [0..31]   cabeçalho: magic u32, version u16, hdrLen u16, gen u64, payloadLen u32,
//             partTableId u32, reservado u32, hdrCrc32c u32 (sobre os 28 B anteriores)
//   [32..]    payload (payloadLen B) seguido do CRC32C do payload (u32)
//   [fim-16]  bloco de commit, 16 B fixos (COMMIT_PATTERN), escrito em último lugar
//
// A tabela de seleção é a da especificação V6.3, secção 1.4.

#include "sxj_flash.h"
#include <stdint.h>
#include <stddef.h>
#include <vector>

namespace sxj {

static const uint32_t MAGIC_JOURNAL = 0x314A5853u;  // "SXJ1"
static const uint32_t MAGIC_MAINT   = 0x314D5853u;  // "SXM1"
static const uint16_t FORMAT_VERSION    = 1;
static const uint16_t MAX_KNOWN_VERSION = 1;
static const uint64_t GEN_HARD = 1ULL << 62;
static const size_t   HDR_SIZE = 32;
static const size_t   COMMIT_SIZE = 16;
static const size_t   SLOT_A = 0, SLOT_B = 1, SLOT_M = 2;

extern const uint8_t COMMIT_PATTERN[COMMIT_SIZE];

enum class Commit : uint8_t { FF, SUB, TGT, FOR };
enum class Hdr    : uint8_t { OK, BAD, VER, RANGE, LAYOUT };

struct SlotClass {
    bool     readError = false;
    bool     empty     = false;
    Commit   commit    = Commit::FF;
    Hdr      hdr       = Hdr::BAD;
    bool     payloadOk = false;
    uint64_t gen       = 0;
    std::vector<uint8_t> payload;   // só preenchido quando hdr == OK e o CRC do payload confere

    bool valid() const { return !readError && !empty && commit == Commit::TGT && hdr == Hdr::OK && payloadOk; }
};

enum class Mode : uint8_t {
    NORMAL,            // registo selecionado, sem dúvidas
    NAI,               // NORMAL depois de uma interrupção: aplicar a regra conservadora do pendente
    QUARANTINE,        // sem escritas e sem comandos até decisão do servidor
    RECOVERY,          // sem registo confiável, ou marcador M presente
    NVM_FAULT,         // nada se escreve nem apaga
    NVM_FAULT_VER,     // formato mais recente do que este firmware
    NVM_FAULT_LAYOUT   // partTableId diferente
};

enum class Anomaly : uint8_t { NONE, OLD_PARTIAL, INTERRUPTED, GEN_UNEXPLAINED, AMBIGUOUS, MAINT_MARKER };

struct Selection {
    Mode     mode    = Mode::NVM_FAULT;
    Mode     abMode  = Mode::NVM_FAULT;  // decisão só de A/B, antes de considerar M
    int      slot    = -1;      // 0 = A, 1 = B
    uint64_t gen     = 0;
    Anomaly  anomaly = Anomaly::NONE;
    std::vector<uint8_t> payload;
    SlotClass a, b, m;
};

const char* modeName(Mode m);
bool writesAllowed(Mode m);  // NORMAL e NAI

// Classifica um setor (duas leituras completas; qualquer diferença → readError).
SlotClass classifySlot(IFlash& f, size_t sector, uint32_t magic, uint32_t partTableId);

// Decisão pura sobre duas classificações (sem M). Exposta para os testes exaustivos.
Selection decideAB(const SlotClass& a, const SlotClass& b);

// Seleção completa no arranque: A/B e depois o marcador M.
Selection select(IFlash& f, uint32_t partTableId);

enum class WriteResult : uint8_t {
    OK,
    NOT_ALLOWED,             // modo não permite escrever
    GEN_EXHAUSTED,
    PAYLOAD_TOO_LARGE,
    FAIL_BEFORE_COMMIT,      // erro de E/S ou de verificação antes do commit: o registo antigo mantém-se
    FAIL_AFTER_COMMIT        // a verificação final falhou: tratar como NVM_FAULT
};

// Escreve o registo seguinte no setor alternativo (gen = cur.gen + 1).
WriteResult writeNext(IFlash& f, uint32_t partTableId, const Selection& cur,
                      const uint8_t* payload, size_t len);

// Fecho da recuperação (linha M9): escreve o registo seguinte com o marcador M ainda
// presente. Só é permitido em RECOVERY causado por M, com um registo A/B válido por baixo.
WriteResult writeNextUnderMarker(IFlash& f, uint32_t partTableId, const Selection& cur,
                                 const uint8_t* payload, size_t len);

// Escrita fresca em RECOVERY (depois de uma concessão do servidor): apaga A e B,
// verifica e escreve em A com gen = genFloor.
WriteResult writeFresh(IFlash& f, uint32_t partTableId, uint64_t genFloor,
                       const uint8_t* payload, size_t len);

// Marcador de manutenção (setor M).
WriteResult writeMaintMarker(IFlash& f, uint32_t partTableId, const uint8_t* data, size_t len);
bool        eraseMaintMarker(IFlash& f);

}  // namespace sxj
