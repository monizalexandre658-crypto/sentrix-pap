#include "sxj_journal.h"
#include "sxj_crc32c.h"
#include <string.h>

namespace sxj {

const uint8_t COMMIT_PATTERN[COMMIT_SIZE] = {
    0xA5, 0xA5, 0x5A, 0x5A,  0x5A, 0x5A, 0xA5, 0xA5,
    0x3C, 0xC3, 0xC3, 0x3C,  0xC3, 0x3C, 0x3C, 0xC3,
};

// ── Utilitários ──────────────────────────────────────────────────────────────

static void put16(uint8_t* p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void put32(uint8_t* p, uint32_t v) { for (int i = 0; i < 4; ++i) p[i] = (uint8_t)(v >> (8 * i)); }
static void put64(uint8_t* p, uint64_t v) { for (int i = 0; i < 8; ++i) p[i] = (uint8_t)(v >> (8 * i)); }
static uint16_t get16(const uint8_t* p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t get32(const uint8_t* p) { uint32_t v = 0; for (int i = 3; i >= 0; --i) v = (v << 8) | p[i]; return v; }
static uint64_t get64(const uint8_t* p) { uint64_t v = 0; for (int i = 7; i >= 0; --i) v = (v << 8) | p[i]; return v; }

static size_t maxPayload(const IFlash& f) { return f.sectorSize() - HDR_SIZE - 4 - COMMIT_SIZE; }

static int severity(Mode m) {
    switch (m) {
        case Mode::NORMAL: return 0;
        case Mode::NAI: return 1;
        case Mode::QUARANTINE: return 2;
        case Mode::RECOVERY: return 3;
        default: return 4;
    }
}

const char* modeName(Mode m) {
    switch (m) {
        case Mode::NORMAL: return "NORMAL";
        case Mode::NAI: return "NAI";
        case Mode::QUARANTINE: return "QUARANTINE";
        case Mode::RECOVERY: return "RECOVERY";
        case Mode::NVM_FAULT: return "NVM_FAULT";
        case Mode::NVM_FAULT_VER: return "NVM_FAULT_VER";
        case Mode::NVM_FAULT_LAYOUT: return "NVM_FAULT_LAYOUT";
    }
    return "?";
}

bool writesAllowed(Mode m) { return m == Mode::NORMAL || m == Mode::NAI; }

// ── Classificação ────────────────────────────────────────────────────────────

static Commit classifyCommit(const uint8_t* c) {
    bool allFF = true, exact = true, subset = true;
    for (size_t i = 0; i < COMMIT_SIZE; ++i) {
        if (c[i] != 0xFF) allFF = false;
        if (c[i] != COMMIT_PATTERN[i]) exact = false;
        // Programar só tira uns; perder carga ou apagar só repõe uns. Um zero onde o
        // padrão tem um não se explica por nenhum dos dois.
        if ((uint8_t)(c[i] & COMMIT_PATTERN[i]) != COMMIT_PATTERN[i]) subset = false;
    }
    if (allFF) return Commit::FF;
    if (exact) return Commit::TGT;
    if (subset) return Commit::SUB;
    return Commit::FOR;
}

SlotClass classifySlot(IFlash& f, size_t sector, uint32_t magic, uint32_t partTableId) {
    SlotClass s;
    const size_t n = f.sectorSize();
    std::vector<uint8_t> r1(n), r2(n);
    bool ok1 = f.read(sector * n, r1.data(), n);
    bool ok2 = f.read(sector * n, r2.data(), n);
    if (!ok1 || !ok2 || r1 != r2) { s.readError = true; return s; }

    s.empty = true;
    for (size_t i = 0; i < n; ++i) if (r1[i] != 0xFF) { s.empty = false; break; }
    if (s.empty) return s;

    s.commit = classifyCommit(&r1[n - COMMIT_SIZE]);

    const uint8_t* h = r1.data();
    if (get32(h) != magic || crc32c(h, 28) != get32(h + 28)) { s.hdr = Hdr::BAD; return s; }
    uint16_t version = get16(h + 4);
    uint32_t payloadLen = get32(h + 16);
    s.gen = get64(h + 8);
    if (version > MAX_KNOWN_VERSION)                { s.hdr = Hdr::VER; return s; }
    if (get32(h + 20) != partTableId)               { s.hdr = Hdr::LAYOUT; return s; }
    if (get16(h + 6) != HDR_SIZE || version == 0
        || payloadLen > maxPayload(f))              { s.hdr = Hdr::BAD; return s; }
    if (s.gen == 0 || s.gen > GEN_HARD)             { s.hdr = Hdr::RANGE; return s; }
    s.hdr = Hdr::OK;

    const uint8_t* p = h + HDR_SIZE;
    if (crc32c(p, payloadLen) == get32(p + payloadLen)) {
        s.payloadOk = true;
        s.payload.assign(p, p + payloadLen);
    }
    return s;
}

// ── Decisão (tabela V6.3, secção 1.4) ────────────────────────────────────────

static bool fatalClass(const SlotClass& x, Mode* out) {
    if (x.empty) return false;
    if (x.commit == Commit::FOR || x.hdr == Hdr::RANGE) { *out = Mode::NVM_FAULT; return true; }
    if (x.hdr == Hdr::VER)    { *out = Mode::NVM_FAULT_VER; return true; }
    if (x.hdr == Hdr::LAYOUT) { *out = Mode::NVM_FAULT_LAYOUT; return true; }
    return false;
}

Selection decideAB(const SlotClass& a, const SlotClass& b) {
    Selection s;
    s.a = a; s.b = b;
    if (a.readError || b.readError) { s.mode = Mode::NVM_FAULT; return s; }

    Mode fa, fb;
    bool hasFa = fatalClass(a, &fa), hasFb = fatalClass(b, &fb);
    if (hasFa || hasFb) {
        Mode m = hasFa ? fa : fb;
        if (hasFa && hasFb && fa != fb) m = Mode::NVM_FAULT;
        s.mode = m;
        return s;
    }

    const bool va = a.valid(), vb = b.valid();
    if (va && vb) {
        const SlotClass& hi = (a.gen > b.gen) ? a : b;
        const SlotClass& lo = (a.gen > b.gen) ? b : a;
        if (hi.gen - lo.gen != 1) { s.mode = Mode::NVM_FAULT; return s; }
        s.mode = Mode::NORMAL;
        s.slot = (&hi == &a) ? 0 : 1;
        s.gen = hi.gen;
        s.payload = hi.payload;
        return s;
    }

    if (va || vb) {
        const SlotClass& V = va ? a : b;
        const SlotClass& O = va ? b : a;
        const uint64_t g = V.gen;
        s.slot = va ? 0 : 1;
        s.gen = g;
        s.payload = V.payload;

        if (O.empty) { s.mode = Mode::NORMAL; return s; }

        if (O.hdr == Hdr::OK) {
            if (g >= 2 && O.gen == g - 1) {          // o registo antigo a meio do apagamento
                s.mode = Mode::NORMAL; s.anomaly = Anomaly::OLD_PARTIAL; return s;
            }
            if (O.commit == Commit::TGT) {           // terminado e corrompido; pode ser o mais recente
                s.mode = Mode::NVM_FAULT; s.slot = -1; s.payload.clear(); return s;
            }
            if (O.gen == g + 1) {                    // interrupção antes ou durante o commit
                s.mode = Mode::NAI; s.anomaly = Anomaly::INTERRUPTED; return s;
            }
            s.mode = Mode::QUARANTINE; s.anomaly = Anomaly::GEN_UNEXPLAINED; return s;
        }

        // Cabeçalho ilegível.
        if (O.commit == Commit::TGT) {               // apagamento parcial ou registo novo degradado
            s.mode = Mode::QUARANTINE; s.anomaly = Anomaly::AMBIGUOUS; return s;
        }
        s.mode = Mode::NAI; s.anomaly = Anomaly::INTERRUPTED;   // FF ou SUB
        return s;
    }

    // Nenhum registo válido.
    for (const SlotClass* x : {&a, &b}) {
        if (!x->empty && x->commit == Commit::TGT) { s.mode = Mode::NVM_FAULT; return s; }
    }
    s.mode = Mode::RECOVERY;
    return s;
}

Selection select(IFlash& f, uint32_t partTableId) {
    SlotClass a = classifySlot(f, SLOT_A, MAGIC_JOURNAL, partTableId);
    SlotClass b = classifySlot(f, SLOT_B, MAGIC_JOURNAL, partTableId);
    Selection s = decideAB(a, b);
    s.abMode = s.mode;
    s.m = classifySlot(f, SLOT_M, MAGIC_MAINT, partTableId);
    if (s.m.readError) {
        s.mode = Mode::NVM_FAULT;
    } else if (!s.m.empty && severity(s.mode) < severity(Mode::RECOVERY)) {
        s.mode = Mode::RECOVERY;
        s.anomaly = Anomaly::MAINT_MARKER;
    }
    return s;
}

// ── Escrita ──────────────────────────────────────────────────────────────────

static bool verifyErased(IFlash& f, size_t sector) {
    SlotClass c = classifySlot(f, sector, 0, 0);   // magic irrelevante: só interessa "vazio"
    return !c.readError && c.empty;
}

static bool readEquals(IFlash& f, size_t offset, const uint8_t* expected, size_t len) {
    std::vector<uint8_t> r1(len), r2(len);
    if (!f.read(offset, r1.data(), len) || !f.read(offset, r2.data(), len)) return false;
    return r1 == r2 && memcmp(r1.data(), expected, len) == 0;
}

static WriteResult writeRecord(IFlash& f, size_t sector, uint32_t magic, uint64_t gen,
                               uint32_t partTableId, const uint8_t* payload, size_t len) {
    const size_t n = f.sectorSize();
    if (len > maxPayload(f)) return WriteResult::PAYLOAD_TOO_LARGE;
    if (gen == 0 || gen > GEN_HARD) return WriteResult::GEN_EXHAUSTED;

    if (!f.eraseSector(sector) || !verifyErased(f, sector)) return WriteResult::FAIL_BEFORE_COMMIT;

    std::vector<uint8_t> img(HDR_SIZE + len + 4, 0);
    put32(&img[0], magic);
    put16(&img[4], FORMAT_VERSION);
    put16(&img[6], (uint16_t)HDR_SIZE);
    put64(&img[8], gen);
    put32(&img[16], (uint32_t)len);
    put32(&img[20], partTableId);
    put32(&img[24], 0);
    put32(&img[28], crc32c(&img[0], 28));
    if (len) memcpy(&img[HDR_SIZE], payload, len);
    put32(&img[HDR_SIZE + len], crc32c(payload, len));

    const size_t base = sector * n;
    if (!f.program(base, img.data(), img.size())) return WriteResult::FAIL_BEFORE_COMMIT;
    if (!readEquals(f, base, img.data(), img.size())) return WriteResult::FAIL_BEFORE_COMMIT;
    if (!f.program(base + n - COMMIT_SIZE, COMMIT_PATTERN, COMMIT_SIZE)) return WriteResult::FAIL_BEFORE_COMMIT;
    if (!readEquals(f, base + n - COMMIT_SIZE, COMMIT_PATTERN, COMMIT_SIZE)) return WriteResult::FAIL_AFTER_COMMIT;
    return WriteResult::OK;
}

static WriteResult writeFollowing(IFlash& f, uint32_t partTableId, const Selection& cur,
                                  const uint8_t* payload, size_t len, Mode expectedMode) {
    if (cur.gen >= GEN_HARD) return WriteResult::GEN_EXHAUSTED;
    const uint64_t gen = cur.gen + 1;
    const size_t target = (cur.slot == 0) ? SLOT_B : SLOT_A;

    WriteResult r = writeRecord(f, target, MAGIC_JOURNAL, gen, partTableId, payload, len);
    if (r != WriteResult::OK) return r;

    Selection after = select(f, partTableId);
    if (after.mode != expectedMode || after.abMode != Mode::NORMAL || after.slot != (int)target
        || after.gen != gen || after.payload.size() != len
        || (len && memcmp(after.payload.data(), payload, len) != 0)) {
        return WriteResult::FAIL_AFTER_COMMIT;
    }
    return WriteResult::OK;
}

WriteResult writeNext(IFlash& f, uint32_t partTableId, const Selection& cur,
                      const uint8_t* payload, size_t len) {
    if (!writesAllowed(cur.mode) || cur.slot < 0) return WriteResult::NOT_ALLOWED;
    return writeFollowing(f, partTableId, cur, payload, len, Mode::NORMAL);
}

WriteResult writeNextUnderMarker(IFlash& f, uint32_t partTableId, const Selection& cur,
                                 const uint8_t* payload, size_t len) {
    if (cur.mode != Mode::RECOVERY || cur.anomaly != Anomaly::MAINT_MARKER
        || !writesAllowed(cur.abMode) || cur.slot < 0) {
        return WriteResult::NOT_ALLOWED;
    }
    return writeFollowing(f, partTableId, cur, payload, len, Mode::RECOVERY);
}

WriteResult writeFresh(IFlash& f, uint32_t partTableId, uint64_t genFloor,
                       const uint8_t* payload, size_t len) {
    if (genFloor == 0 || genFloor > GEN_HARD) return WriteResult::GEN_EXHAUSTED;
    if (!f.eraseSector(SLOT_B) || !verifyErased(f, SLOT_B)) return WriteResult::FAIL_BEFORE_COMMIT;
    WriteResult r = writeRecord(f, SLOT_A, MAGIC_JOURNAL, genFloor, partTableId, payload, len);
    if (r != WriteResult::OK) return r;
    Selection s = decideAB(classifySlot(f, SLOT_A, MAGIC_JOURNAL, partTableId),
                           classifySlot(f, SLOT_B, MAGIC_JOURNAL, partTableId));
    if (s.mode != Mode::NORMAL || s.slot != 0 || s.gen != genFloor) return WriteResult::FAIL_AFTER_COMMIT;
    return WriteResult::OK;
}

WriteResult writeMaintMarker(IFlash& f, uint32_t partTableId, const uint8_t* data, size_t len) {
    WriteResult r = writeRecord(f, SLOT_M, MAGIC_MAINT, 1, partTableId, data, len);
    if (r != WriteResult::OK) return r;
    if (!classifySlot(f, SLOT_M, MAGIC_MAINT, partTableId).valid()) return WriteResult::FAIL_AFTER_COMMIT;
    return WriteResult::OK;
}

bool eraseMaintMarker(IFlash& f) {
    return f.eraseSector(SLOT_M) && verifyErased(f, SLOT_M);
}

}  // namespace sxj
