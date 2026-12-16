#include "sxj_boot.h"
#include "sxj_crc32c.h"
#include <string.h>
#include <vector>

namespace sxj {

static const uint8_t STAMP_MAGIC[4] = {'S', 'X', 'T', '1'};

static bool readTally(IFlash& f, std::vector<uint8_t>& out) {
    const size_t n = f.sectorSize();
    std::vector<uint8_t> r1(n), r2(n);
    if (!f.read(SLOT_TALLY * n, r1.data(), n) || !f.read(SLOT_TALLY * n, r2.data(), n)) return false;
    if (r1 != r2) return false;
    out.swap(r1);
    return true;
}

// Só a zona de contagem (depois do carimbo).
static uint32_t countZeros(const std::vector<uint8_t>& t) {
    uint32_t zeros = 0;
    for (size_t i = TALLY_HDR; i < t.size(); ++i)
        for (int b = 0; b < 8; ++b) if (!((t[i] >> b) & 1u)) ++zeros;
    return zeros;
}

static void parseStamp(const std::vector<uint8_t>& t, TallyStamp* kind, uint64_t* last) {
    *last = 0;
    bool blank = true;
    for (size_t i = 0; i < TALLY_HDR; ++i) if (t[i] != 0xFF) { blank = false; break; }
    if (blank) { *kind = TallyStamp::BLANK; return; }
    uint32_t crc = 0;
    for (int i = 0; i < 4; ++i) crc |= (uint32_t)t[12 + i] << (8 * i);
    if (memcmp(t.data(), STAMP_MAGIC, 4) != 0 || crc32c(t.data(), 12) != crc) {
        *kind = TallyStamp::CORRUPT;
        return;
    }
    uint64_t v = 0;
    for (int i = 0; i < 8; ++i) v |= (uint64_t)t[4 + i] << (8 * i);
    *kind = TallyStamp::VALID;
    *last = v;
}

bool tallyRead(IFlash& f, uint32_t* attempts) {
    std::vector<uint8_t> t;
    if (!readTally(f, t)) return false;
    *attempts = countZeros(t);
    return true;
}

bool tallyStamp(IFlash& f, TallyStamp* kind, uint64_t* lastResetSec) {
    std::vector<uint8_t> t;
    if (!readTally(f, t)) return false;
    parseStamp(t, kind, lastResetSec);
    return true;
}

// Grava o carimbo (só sobre bytes a 0xFF: é programação, não apagamento) e confirma-o.
static bool writeStamp(IFlash& f, uint64_t serverNowSec) {
    uint8_t h[TALLY_HDR];
    memcpy(h, STAMP_MAGIC, 4);
    for (int i = 0; i < 8; ++i) h[4 + i] = (uint8_t)(serverNowSec >> (8 * i));
    const uint32_t crc = crc32c(h, 12);
    for (int i = 0; i < 4; ++i) h[12 + i] = (uint8_t)(crc >> (8 * i));
    if (!f.program(SLOT_TALLY * f.sectorSize(), h, TALLY_HDR)) return false;
    TallyStamp k; uint64_t v;
    return tallyStamp(f, &k, &v) && k == TallyStamp::VALID && v == serverNowSec;
}

// Regista uma tentativa e CONFIRMA-A por releitura. A tentativa só conta se o bit escolhido
// passou mesmo a 0 e o número de zeros subiu. Uma célula que recusa a programação (sem a API
// dar erro) é saltada e tenta-se o bit seguinte, até MAX_BIT_TRIES; se nenhum aceitar, falha
// fechada: sem tentativa registada não há escrita. Tudo isto acontece antes de qualquer apagamento.
bool tallyConsume(IFlash& f, bool stableBoot) {
    const uint32_t limit = stableBoot ? ATTEMPT_BUDGET : SHORT_BOOT_BUDGET;
    std::vector<uint8_t> t;
    if (!readTally(f, t)) return false;
    uint32_t zeros = countZeros(t);
    if (zeros >= limit) return false;

    const size_t base = SLOT_TALLY * f.sectorSize();
    uint32_t tries = 0;
    for (size_t i = TALLY_HDR; i < t.size() && tries < MAX_BIT_TRIES; ++i) {
        for (int b = 0; b < 8 && tries < MAX_BIT_TRIES; ++b) {
            if (!((t[i] >> b) & 1u)) continue;            // já a 0
            ++tries;
            uint8_t v = (uint8_t)(t[i] & (uint8_t)~(1u << b));
            if (!f.program(base + i, &v, 1)) return false;    // erro ou corte: sem escrita
            std::vector<uint8_t> after;
            if (!readTally(f, after)) return false;           // leitura instável: falha fechada
            const uint32_t z2 = countZeros(after);
            if (!((after[i] >> b) & 1u) && z2 > zeros) return true;
            // O bit recusou. Recomeça a partir do estado relido.
            t.swap(after);
            zeros = z2;
            if (zeros >= limit) return false;
        }
    }
    return false;
}

ResetResult tallyMaintain(IFlash& f, uint64_t uptimeMs, uint64_t serverNowSec, bool* resetThisBoot) {
    if (*resetThisBoot || uptimeMs < STABLE_UPTIME_MS) return ResetResult::NONE;
    std::vector<uint8_t> t;
    if (!readTally(f, t)) return ResetResult::FAULT;
    TallyStamp kind; uint64_t last;
    parseStamp(t, &kind, &last);
    const uint32_t attempts = countZeros(t);

    // (a) hora do servidor: só com carimbo válido, sem andar para trás, e 24 h depois do carimbo.
    const bool serverOk = serverNowSec != 0 && kind == TallyStamp::VALID &&
                          serverNowSec >= last && serverNowSec - last >= RESET_INTERVAL_SEC;
    // (b) sem hora do servidor: 24 h seguidas neste arranque (o tempo de funcionamento não se
    //     falsifica com reinícios, porque recomeça do zero em cada arranque).
    const bool offlineOk = uptimeMs >= OFFLINE_RESET_UPTIME_MS;

    if (attempts >= RESET_MIN_ATTEMPTS && (serverOk || offlineOk)) {
        *resetThisBoot = true;
        if (!f.eraseSector(SLOT_TALLY)) return ResetResult::FAULT;
        std::vector<uint8_t> e;
        TallyStamp ek; uint64_t ev;
        if (!readTally(f, e)) return ResetResult::FAULT;
        parseStamp(e, &ek, &ev);
        if (countZeros(e) != 0 || ek != TallyStamp::BLANK) return ResetResult::FAULT;
        // Sem carimbo, a reposição seguinte só pode vir do caminho (b) ou de um carimbo posterior.
        if (serverNowSec != 0) (void)writeStamp(f, serverNowSec);
        return ResetResult::RESET;
    }
    // Primeiro contacto depois de um apagamento: carimba sem apagar. A reposição seguinte pelo
    // servidor fica a ≥ 24 h deste momento.
    if (kind == TallyStamp::BLANK && serverNowSec != 0) {
        return writeStamp(f, serverNowSec) ? ResetResult::STAMPED : ResetResult::FAULT;
    }
    return ResetResult::NONE;
}

EpochResult writeEpochForHello(IFlash& f, uint32_t partTableId, Selection& cur, JournalState& st,
                               bool stableBoot, uint64_t* epochOut) {
    if (!writesAllowed(cur.mode)) return EpochResult::NOT_ALLOWED;
    if (st.epoch >= GEN_HARD) return EpochResult::EXHAUSTED;
    if (!tallyConsume(f, stableBoot)) return EpochResult::DEFERRED_BUDGET;
    JournalState next = st;
    next.epoch = st.epoch + 1;
    uint8_t buf[STATE_SIZE];
    encodeState(next, buf);
    if (writeNext(f, partTableId, cur, buf, STATE_SIZE) != WriteResult::OK) return EpochResult::FAILED;
    st = next;
    cur = select(f, partTableId);
    *epochOut = next.epoch;
    return EpochResult::WRITTEN;
}

// Reserva do J dedicado. Interna (correção I2): só é chamada depois de tallyConsume.
static bool reserveBootSessionCounted(IFlash& f, uint32_t partTableId, Selection& cur, JournalState& st,
                                      uint64_t* out) {
    if (!writesAllowed(cur.mode) || st.bbSession >= UINT64_MAX) return false;
    if (!tallyConsume(f, false)) return false;
    JournalState next = st;
    next.bbSession = st.bbSession + 1;
    uint8_t buf[STATE_SIZE];
    encodeState(next, buf);
    if (writeNext(f, partTableId, cur, buf, STATE_SIZE) != WriteResult::OK) return false;
    st = next;
    cur = select(f, partTableId);
    *out = next.bbSession;
    return true;
}

BootSessionId chooseBootSession(IFlash& f, uint32_t partTableId, Selection& cur, JournalState& st,
                                bool epochWrittenThisBoot, uint64_t epochThisBoot,
                                bool rngReady, uint64_t rngValue, uint64_t weakValue) {
    // 1. A época desta sessão já foi escrita para o HELLO: reutiliza-se, sem escrita extra.
    if (epochWrittenThisBoot) return {IdKind::J_EPOCH, epochThisBoot};

    // 2. Reserva dedicada, se o diário permitir escrever e houver orçamento.
    uint64_t id = 0;
    if (reserveBootSessionCounted(f, partTableId, cur, st, &id)) return {IdKind::J_DEDICATED, id};

    // 3. Sem escrita possível: probabilístico com gerador, fraco sem ele.
    if (rngReady) return {IdKind::P, rngValue};
    return {IdKind::W, weakValue};
}

RecoveryResult applyRecoveryGrant(IFlash& f, uint32_t partTableId, Selection& cur, JournalState& st,
                                  const RecoveryGrant& g, const JournalState* localHint) {
    if (cur.mode != Mode::RECOVERY || cur.anomaly == Anomaly::MAINT_MARKER) return RecoveryResult::NOT_ALLOWED;
    if (g.recoveryId == 0 || g.epochFloor > FLOOR_MAX || g.bbSessionFloor > FLOOR_MAX ||
        g.genFloor == 0 || g.genFloor > GEN_HARD) {
        return RecoveryResult::BAD_GRANT;
    }
    JournalState next;   // diário novo: nada do pendente antigo é confiável
    next.epoch = g.epochFloor;
    next.bbSession = g.bbSessionFloor;
    if (localHint) {
        if (localHint->epoch > next.epoch) next.epoch = localHint->epoch;
        if (localHint->bbSession > next.bbSession) next.bbSession = localHint->bbSession;
    }
    if (next.epoch > FLOOR_MAX || next.bbSession > FLOOR_MAX) return RecoveryResult::BAD_GRANT;
    next.recoveryId = g.recoveryId;
    next.storedMode = 0;
    if (!tallyConsume(f, true)) return RecoveryResult::DEFERRED_BUDGET;
    uint8_t buf[STATE_SIZE];
    encodeState(next, buf);
    if (writeFresh(f, partTableId, g.genFloor, buf, STATE_SIZE) != WriteResult::OK) return RecoveryResult::FAILED;
    st = next;
    cur = select(f, partTableId);
    return RecoveryResult::OK;
}

}  // namespace sxj
