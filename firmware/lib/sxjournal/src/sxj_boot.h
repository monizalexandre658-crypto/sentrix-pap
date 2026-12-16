#pragma once
// SentriX V6.5 (corrigida na implementação) — escritas feitas no arranque:
// época antes do HELLO e sessão da caixa negra (bootSessionId), e concessão de recuperação.
//
// Proteção contra desgaste: sem relógio e sem RTC RAM. Cada TENTATIVA de escrita
// feita no arranque limpa primeiro um bit no setor de contagem (setor 3 da partição).
// Limpar um bit é programar (1→0), não apagar, por isso não gasta ciclos de apagamento.
// Contar tentativas, e não escritas concluídas, cobre o caso em que cada escrita é
// cortada a meio (por exemplo, uma quebra de tensão provocada pelo próprio apagamento):
// um contador gravado só no fim da escrita nunca subiria.
//
// Setor de contagem:
//   bytes [0, TALLY_HDR)  carimbo "SXT1" | hora do servidor da última reposição (u64, s) | CRC32C
//                         (tudo a 0xFF = sem carimbo)
//   bytes [TALLY_HDR, …)  um bit por tentativa (0 = gasta)
//
// Orçamento (correção I1): a reposição apaga o setor de contagem e só é permitida
//   - uma vez por arranque, com o arranque já estável (STABLE_UPTIME_MS), com pelo menos
//     RESET_MIN_ATTEMPTS gastas, e
//   - (a) hora do servidor ≥ carimbo + RESET_INTERVAL_SEC, com carimbo válido; ou
//   - (b) sem hora do servidor (ou carimbo estragado): OFFLINE_RESET_UPTIME_MS seguidos neste arranque.
// Assim, entre duas reposições passam sempre ≥ 24 h (de servidor ou de funcionamento contínuo)
// e o desgaste médio fica ≤ ATTEMPT_BUDGET escritas + 1 apagamento da contagem por 24 h.
// Pressuposto [I]: a hora do servidor vem de uma resposta autenticada e não anda para trás.
//
// Reserva para arranques estáveis: os arranques curtos só gastam até ATTEMPT_BUDGET − STABLE_RESERVE.
// As últimas STABLE_RESERVE ficam para arranques estáveis, para que um dispositivo com o
// orçamento gasto ainda consiga escrever a época, enviar o HELLO e obter a hora do servidor.

#include "sxj_journal.h"
#include "sxj_state.h"

namespace sxj {

static const size_t   SLOT_TALLY = 3;
static const size_t   TALLY_HDR = 16;
static const uint32_t ATTEMPT_BUDGET = 100;
static const uint32_t STABLE_RESERVE = 4;
static const uint32_t SHORT_BOOT_BUDGET = ATTEMPT_BUDGET - STABLE_RESERVE;
static const uint32_t RESET_MIN_ATTEMPTS = ATTEMPT_BUDGET / 2;
static const uint64_t STABLE_UPTIME_MS = 10ULL * 60ULL * 1000ULL;
static const uint64_t RESET_INTERVAL_SEC = 24ULL * 3600ULL;
static const uint64_t OFFLINE_RESET_UPTIME_MS = 24ULL * 3600ULL * 1000ULL;
static const uint32_t MAX_BIT_TRIES = 16;   // bits tentados por tentativa antes de falhar fechado

// Tentativas registadas. Devolve false se a leitura falhar ou for instável
// (o chamador deve tratar como orçamento esgotado).
bool tallyRead(IFlash& f, uint32_t* attempts);
// Regista uma tentativa, confirmada por releitura. `stableBoot` permite usar a reserva.
// Devolve false se o orçamento estiver esgotado, a leitura falhar, ou nenhum de
// MAX_BIT_TRIES bits aceitar ser programado.
bool tallyConsume(IFlash& f, bool stableBoot);

enum class TallyStamp : uint8_t { BLANK, VALID, CORRUPT };
// Lê o carimbo (hora do servidor da última reposição). false se a leitura falhar.
bool tallyStamp(IFlash& f, TallyStamp* kind, uint64_t* lastResetSec);

enum class ResetResult : uint8_t { NONE, RESET, STAMPED, FAULT };
// Manutenção do orçamento. Pode ser chamada várias vezes por arranque (por exemplo, quando a
// hora do servidor fica conhecida, ou periodicamente); só apaga no máximo uma vez por arranque.
//   serverNowSec: hora do servidor de uma resposta autenticada deste arranque (0 = desconhecida).
ResetResult tallyMaintain(IFlash& f, uint64_t uptimeMs, uint64_t serverNowSec, bool* resetThisBoot);

enum class EpochResult : uint8_t { WRITTEN, NOT_ALLOWED, DEFERRED_BUDGET, EXHAUSTED, FAILED };

// Escreve epoch+1 antes do HELLO (write-before-use). Só depois de WRITTEN se pode enviar o HELLO.
EpochResult writeEpochForHello(IFlash& f, uint32_t partTableId, Selection& cur, JournalState& st,
                               bool stableBoot, uint64_t* epochOut);

enum class IdKind : uint8_t { J_EPOCH, J_DEDICATED, P, W };
struct BootSessionId { IdKind kind; uint64_t value; };

// Garantia de cada tipo:
//   J_EPOCH, J_DEDICATED — únicos por construção (escritos antes de usados), enquanto o diário
//                          não for revertido; depois de uma perda, pela concessão de recuperação;
//   P — probabilístico, só tão bom quanto o gerador (uma repetição não é detetável);
//   W — sem garantia.
// O J dedicado passa sempre pela contagem de tentativas (correção I2).
BootSessionId chooseBootSession(IFlash& f, uint32_t partTableId, Selection& cur, JournalState& st,
                                bool epochWrittenThisBoot, uint64_t epochThisBoot,
                                bool rngReady, uint64_t rngValue, uint64_t weakValue);

// ── Concessão de recuperação (correção I3) ───────────────────────────────────
// Depois de uma perda do diário (modo RECOVERY), o servidor envia uma concessão autenticada com
// os maiores valores que viu. O dispositivo escreve um diário novo em que
//   epoch     = max(epochFloor, época local legível)      → a próxima época é > tudo o que o servidor viu
//   bbSession = max(bbSessionFloor, sessão local legível) → o próximo J dedicado também
// A verificação da assinatura da concessão é feita por quem chama (fora desta biblioteca).
static const uint64_t FLOOR_MAX = GEN_HARD - (1ULL << 40);   // teto da V6.4 (reserva de recuperação)

struct RecoveryGrant {
    uint64_t recoveryId;      // ≠ 0
    uint64_t epochFloor;      // [0, FLOOR_MAX]
    uint64_t bbSessionFloor;  // [0, FLOOR_MAX]
    uint64_t genFloor;        // [1, GEN_HARD]
};

enum class RecoveryResult : uint8_t { OK, NOT_ALLOWED, BAD_GRANT, DEFERRED_BUDGET, FAILED };

// `localHint`: estado ainda legível de antes da perda (ou nullptr). Nunca faz descer os valores.
RecoveryResult applyRecoveryGrant(IFlash& f, uint32_t partTableId, Selection& cur, JournalState& st,
                                  const RecoveryGrant& g, const JournalState* localHint);

}  // namespace sxj
