// SentriX V6.3 — Fase 1: testes nativos do diário A/B + M (sem hardware).
// Executados a partir do main() de test_blackbox.cpp (ver run_journal_tests).
//
// IDs dos testes seguem a especificação V6.3 (T-J-*, T-M-*, T-E-08).
// A flash é simulada (sxj_sim_flash.h). O modelo físico da simulação é uma hipótese:
// estes testes provam a lógica, não o comportamento real do chip (T-J-11/17 em placa).

#ifdef NATIVE_TEST

#include <unity.h>
#include <stdio.h>
#include <string.h>
#include <set>
#include <vector>
#include <sxj_journal.h>
#include <sxj_state.h>
#include <sxj_sim_flash.h>
#include <sxj_crc32c.h>
#include <sxj_boot.h>
#include <sxj_time.h>
#include <map>
#include <string>

using namespace sxj;

static const uint32_t PT = 0x00010001u;   // partTableId dos testes
static const size_t SEC = 4096;

// ─── Construção direta de setores (para o teste exaustivo) ───────────────────

enum class HdrKind { OK_PREV, OK_NEXT, OK_OTHER, VER, BAD };
static const char* hdrName(HdrKind h) {
    switch (h) { case HdrKind::OK_PREV: return "H(g-1)"; case HdrKind::OK_NEXT: return "H(g+1)";
                 case HdrKind::OK_OTHER: return "H(outro)"; case HdrKind::VER: return "HX"; default: return "HB"; }
}
static const char* commitName(Commit c) {
    switch (c) { case Commit::FF: return "FF"; case Commit::SUB: return "SUB"; case Commit::TGT: return "TGT"; default: return "FOR"; }
}

static void put32(uint8_t* p, uint32_t v) { for (int i = 0; i < 4; ++i) p[i] = (uint8_t)(v >> (8 * i)); }
static void put64(uint8_t* p, uint64_t v) { for (int i = 0; i < 8; ++i) p[i] = (uint8_t)(v >> (8 * i)); }

static void sampleState(JournalState* s, uint64_t marker, Phase phase = Phase::NONE) {
    *s = JournalState();
    s->epoch = marker;
    s->appliedSeq = marker * 10;
    s->phase = phase;
    s->pendingSeq = marker * 10 + 1;
}

// Escreve um setor com o formato do diário, permitindo estragar cada parte.
static void craft(SimFlash& f, size_t sector, uint64_t gen, Commit commit, bool hdrOk, uint16_t version,
                  bool payloadOk, uint32_t magic = MAGIC_JOURNAL, uint32_t pt = PT) {
    uint8_t* s = f.raw(sector);
    memset(s, 0xFF, SEC);
    JournalState st; sampleState(&st, gen);
    uint8_t pl[STATE_SIZE]; encodeState(st, pl);
    put32(s + 0, magic);
    s[4] = (uint8_t)version; s[5] = (uint8_t)(version >> 8);
    s[6] = 32; s[7] = 0;
    put64(s + 8, gen);
    put32(s + 16, STATE_SIZE);
    put32(s + 20, pt);
    put32(s + 24, 0);
    put32(s + 28, crc32c(s, 28));
    if (!hdrOk) s[9] ^= 0x10;                       // estraga o gen sem atualizar o hdrCrc
    memcpy(s + 32, pl, STATE_SIZE);
    put32(s + 32 + STATE_SIZE, crc32c(pl, STATE_SIZE));
    if (!payloadOk) s[40] ^= 0x01;
    uint8_t* c = s + SEC - COMMIT_SIZE;
    switch (commit) {
        case Commit::FF:  break;
        case Commit::TGT: memcpy(c, COMMIT_PATTERN, COMMIT_SIZE); break;
        case Commit::SUB: memcpy(c, COMMIT_PATTERN, COMMIT_SIZE); c[3] |= 0xA5; c[9] |= 0x3C; break;
        case Commit::FOR: memcpy(c, COMMIT_PATTERN, COMMIT_SIZE); c[0] &= 0x7F; break;  // zero onde o padrão tem 1
    }
}

static void craftValid(SimFlash& f, size_t sector, uint64_t gen) {
    craft(f, sector, gen, Commit::TGT, true, FORMAT_VERSION, true);
}

// Saída esperada segundo a tabela V6.3 §1.4, para V(g) num setor e O no outro.
struct Expect { Mode mode; int genDelta; };   // genDelta: gen selecionada relativa a g (ou -99 = sem seleção)
static Expect expectedWithV(Commit c, HdrKind h, bool payloadOk) {
    if (c == Commit::FOR) return {Mode::NVM_FAULT, -99};
    if (h == HdrKind::VER) return {Mode::NVM_FAULT_VER, -99};
    if (c == Commit::TGT && payloadOk && h == HdrKind::OK_PREV)  return {Mode::NORMAL, 0};
    if (c == Commit::TGT && payloadOk && h == HdrKind::OK_NEXT)  return {Mode::NORMAL, +1};
    if (c == Commit::TGT && payloadOk && h == HdrKind::OK_OTHER) return {Mode::NVM_FAULT, -99};
    if (h == HdrKind::OK_PREV) return {Mode::NORMAL, 0};                       // OLD_PARTIAL
    if (c == Commit::TGT && (h == HdrKind::OK_NEXT || h == HdrKind::OK_OTHER)) return {Mode::NVM_FAULT, -99};
    if (h == HdrKind::OK_NEXT)  return {Mode::NAI, 0};
    if (h == HdrKind::OK_OTHER) return {Mode::QUARANTINE, 0};
    if (h == HdrKind::BAD && c == Commit::TGT) return {Mode::QUARANTINE, 0};
    return {Mode::NAI, 0};                                                     // FF/SUB + HB
}

// ─── T-J-01: tabela exaustiva com um registo válido ──────────────────────────
void test_TJ01_exhaustive_with_valid() {
    const uint64_t g = 5;
    const Commit commits[] = {Commit::FF, Commit::SUB, Commit::TGT, Commit::FOR};
    const HdrKind hdrs[] = {HdrKind::OK_PREV, HdrKind::OK_NEXT, HdrKind::OK_OTHER, HdrKind::VER, HdrKind::BAD};
    int checked = 0;
    for (int vSlot = 0; vSlot < 2; ++vSlot) {
        const size_t vs = vSlot ? SLOT_B : SLOT_A, os = vSlot ? SLOT_A : SLOT_B;
        // E e R
        {
            SimFlash f; craftValid(f, vs, g);
            Selection s = select(f, PT);
            TEST_ASSERT_EQUAL_STRING("NORMAL", modeName(s.mode));
            TEST_ASSERT_EQUAL_UINT64(g, s.gen);
            f.failReadSector = (long)os;
            TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(select(f, PT).mode));
            checked += 2;
        }
        for (Commit c : commits) for (HdrKind h : hdrs) for (int pok = 0; pok < 2; ++pok) {
            SimFlash f;
            craftValid(f, vs, g);
            uint64_t og = (h == HdrKind::OK_PREV) ? g - 1 : (h == HdrKind::OK_NEXT) ? g + 1 : g + 3;
            uint16_t ver = (h == HdrKind::VER) ? (uint16_t)(MAX_KNOWN_VERSION + 1) : FORMAT_VERSION;
            craft(f, os, og, c, h != HdrKind::BAD, ver, pok != 0);
            Selection s = select(f, PT);
            Expect e = expectedWithV(c, h, pok != 0);
            char msg[96];
            snprintf(msg, sizeof(msg), "V em %c; O = %s %s payload=%s", vSlot ? 'B' : 'A',
                     commitName(c), hdrName(h), pok ? "OK" : "BAD");
            TEST_ASSERT_EQUAL_STRING_MESSAGE(modeName(e.mode), modeName(s.mode), msg);
            if (e.genDelta != -99) TEST_ASSERT_EQUAL_UINT64_MESSAGE(g + e.genDelta, s.gen, msg);
            ++checked;
        }
    }
    TEST_ASSERT_EQUAL_INT(2 * 42, checked);
}

// ─── T-J-08: sem nenhum registo válido ───────────────────────────────────────
void test_TJ08_no_valid_record() {
    struct C { const char* name; bool empty; Commit c; bool hdrOk; bool payloadOk; uint16_t ver; };
    const C cls[] = {
        {"E", true, Commit::FF, false, false, 1},
        {"FF+HB", false, Commit::FF, false, false, 1},
        {"SUB+HB", false, Commit::SUB, false, false, 1},
        {"FF+H", false, Commit::FF, true, true, 1},
        {"SUB+H", false, Commit::SUB, true, true, 1},
        {"TGT+HB", false, Commit::TGT, false, false, 1},
        {"TGT+H+BAD", false, Commit::TGT, true, false, 1},
        {"FOR", false, Commit::FOR, true, true, 1},
        {"HX", false, Commit::FF, true, true, 2},
    };
    const size_t n = sizeof(cls) / sizeof(cls[0]);
    for (size_t i = 0; i < n; ++i) for (size_t j = 0; j < n; ++j) {
        SimFlash f;
        if (!cls[i].empty) craft(f, SLOT_A, 7, cls[i].c, cls[i].hdrOk, cls[i].ver, cls[i].payloadOk);
        if (!cls[j].empty) craft(f, SLOT_B, 9, cls[j].c, cls[j].hdrOk, cls[j].ver, cls[j].payloadOk);
        Selection s = select(f, PT);
        auto isFault = [](const C& x) { return !x.empty && (x.c == Commit::FOR || x.ver > MAX_KNOWN_VERSION || x.c == Commit::TGT); };
        char msg[64]; snprintf(msg, sizeof(msg), "A=%s B=%s", cls[i].name, cls[j].name);
        if (isFault(cls[i]) || isFault(cls[j])) {
            TEST_ASSERT_TRUE_MESSAGE(s.mode == Mode::NVM_FAULT || s.mode == Mode::NVM_FAULT_VER, msg);
        } else {
            TEST_ASSERT_EQUAL_STRING_MESSAGE("RECOVERY", modeName(s.mode), msg);
        }
        TEST_ASSERT_TRUE_MESSAGE(s.mode != Mode::NORMAL && s.mode != Mode::NAI, msg);
    }
}

// ─── Preparação comum: V(1) em A, V(2) em B (atual), com um pendente ─────────
static void prepareTwoRecords(SimFlash& f, Phase phaseInCurrent) {
    JournalState s1; sampleState(&s1, 1);
    uint8_t b[STATE_SIZE]; encodeState(s1, b);
    TEST_ASSERT_EQUAL_INT((int)WriteResult::OK, (int)writeFresh(f, PT, 1, b, STATE_SIZE));
    Selection cur = select(f, PT);
    JournalState s2; sampleState(&s2, 2, phaseInCurrent);
    encodeState(s2, b);
    TEST_ASSERT_EQUAL_INT((int)WriteResult::OK, (int)writeNext(f, PT, cur, b, STATE_SIZE));
    Selection now = select(f, PT);
    TEST_ASSERT_EQUAL_STRING("NORMAL", modeName(now.mode));
    TEST_ASSERT_EQUAL_UINT64(2, now.gen);
    TEST_ASSERT_EQUAL_INT(1, now.slot);
}

// ─── T-J-02 + T-J-03 + T-J-16: corte em cada passo de uma escrita ────────────
void test_TJ02_cut_at_every_step() {
    SimFlash base(SEC, 4, 7);
    prepareTwoRecords(base, Phase::PENDING_EXEC);
    Selection cur = select(base, PT);
    JournalState s3; sampleState(&s3, 3, Phase::ACTUATING);
    uint8_t b3[STATE_SIZE]; encodeState(s3, b3);

    const long ERASE = (long)SEC, PROG = (long)(HDR_SIZE + STATE_SIZE + 4), COMMIT = (long)COMMIT_SIZE;
    const long TOTAL = ERASE + PROG + COMMIT;
    const int SEEDS = 24;
    long cuts = 0, quarantines = 0, nai = 0, normalOld = 0, normalNew = 0, forSeen = 0;

    for (int seed = 1; seed <= SEEDS; ++seed) {
        for (long k = 0; k <= TOTAL; ++k) {
            SimFlash f = base;
            f.reseed((uint64_t)seed * 1000003ULL + (uint64_t)k);
            f.cutAfter(k);
            WriteResult r = writeNext(f, PT, cur, b3, STATE_SIZE);
            f.powerCycle();
            ++cuts;
            Selection s = select(f, PT);
            char msg[96]; snprintf(msg, sizeof(msg), "seed=%d k=%ld modo=%s", seed, k, modeName(s.mode));

            // Proibido em qualquer ponto
            TEST_ASSERT_TRUE_MESSAGE(s.mode == Mode::NORMAL || s.mode == Mode::NAI || s.mode == Mode::QUARANTINE, msg);
            TEST_ASSERT_TRUE_MESSAGE(s.gen == 2 || s.gen == 3, msg);
            if (s.a.commit == Commit::FOR && !s.a.empty) ++forSeen;

            if (s.mode == Mode::QUARANTINE) {
                // Só no apagamento e só no caso ambíguo (commit intacto, cabeçalho ilegível)
                TEST_ASSERT_TRUE_MESSAGE(k < ERASE, msg);
                TEST_ASSERT_EQUAL_INT_MESSAGE((int)Anomaly::AMBIGUOUS, (int)s.anomaly, msg);
                ++quarantines;
            }
            if (s.gen == 3) {
                TEST_ASSERT_TRUE_MESSAGE(k >= ERASE + PROG, msg);    // só depois do commit começar
                ++normalNew;
            } else if (s.mode == Mode::NAI) {
                ++nai;
            } else if (s.mode == Mode::NORMAL) {
                ++normalOld;
            }
            if (k == TOTAL) TEST_ASSERT_EQUAL_INT_MESSAGE((int)WriteResult::OK, (int)r, msg);

            // T-J-03: o registo selecionado (gen 2) tem PENDING_EXEC; numa interrupção nunca é NOT_STARTED
            if (s.gen == 2 && s.mode == Mode::NAI) {
                JournalState st;
                TEST_ASSERT_TRUE(decodeState(s.payload.data(), s.payload.size(), &st));
                TEST_ASSERT_TRUE_MESSAGE(resolvePendingOnBoot(st, true, false) != BootOutcome::NOT_STARTED, msg);
                TEST_ASSERT_TRUE_MESSAGE(resolvePendingOnBoot(st, true, true) != BootOutcome::NOT_STARTED, msg);
            }
        }
    }
    // T-J-16: o modelo de apagamento nunca cria um commit "FOR"
    TEST_ASSERT_EQUAL_INT(0, forSeen);
    printf("[T-J-02] cortes=%ld NORMAL(g2)=%ld NAI=%ld QUARANTINE=%ld NORMAL(g3)=%ld\n",
           cuts, normalOld, nai, quarantines, normalNew);
    TEST_ASSERT_GREATER_OR_EQUAL(100000, cuts);
}

// ─── T-J-04: commit do registo mais recente degradado ────────────────────────
void test_TJ04_degraded_commit_of_actuating() {
    for (int variant = 0; variant < 2; ++variant) {
        SimFlash f;
        // V(2) em A com PENDING_EXEC; em B o registo ACTUATING gen 3 cujo commit se degradou
        JournalState s2; sampleState(&s2, 2, Phase::PENDING_EXEC);
        uint8_t b[STATE_SIZE]; encodeState(s2, b);
        TEST_ASSERT_EQUAL_INT((int)WriteResult::OK, (int)writeFresh(f, PT, 2, b, STATE_SIZE));
        craft(f, SLOT_B, 3, variant ? Commit::FF : Commit::SUB, true, FORMAT_VERSION, true);
        Selection s = select(f, PT);
        TEST_ASSERT_EQUAL_STRING("NAI", modeName(s.mode));
        TEST_ASSERT_EQUAL_UINT64(2, s.gen);
        JournalState st;
        TEST_ASSERT_TRUE(decodeState(s.payload.data(), s.payload.size(), &st));
        TEST_ASSERT_EQUAL_INT((int)BootOutcome::UNKNOWN, (int)resolvePendingOnBoot(st, true, false));
        TEST_ASSERT_EQUAL_INT((int)BootOutcome::NOT_REACHED, (int)resolvePendingOnBoot(st, true, true));
    }
    // Sem interrupção, PENDING_EXEC continua a poder ser NOT_STARTED
    JournalState p; sampleState(&p, 1, Phase::PENDING_EXEC);
    TEST_ASSERT_EQUAL_INT((int)BootOutcome::NOT_STARTED, (int)resolvePendingOnBoot(p, false, false));
    JournalState a; sampleState(&a, 1, Phase::ACTUATING);
    TEST_ASSERT_EQUAL_INT((int)BootOutcome::UNKNOWN, (int)resolvePendingOnBoot(a, false, false));
}

// ─── T-J-07: QUARANTINE não escreve ──────────────────────────────────────────
void test_TJ07_quarantine_never_writes() {
    SimFlash f;
    craftValid(f, SLOT_A, 5);
    craft(f, SLOT_B, 6, Commit::TGT, false, FORMAT_VERSION, true);   // commit intacto, cabeçalho ilegível
    uint8_t b[STATE_SIZE] = {0};
    unsigned long before = f.programCalls + f.eraseCalls;
    for (int i = 0; i < 1000; ++i) {
        Selection s = select(f, PT);
        TEST_ASSERT_EQUAL_STRING("QUARANTINE", modeName(s.mode));
        TEST_ASSERT_EQUAL_INT((int)WriteResult::NOT_ALLOWED, (int)writeNext(f, PT, s, b, sizeof(b)));
    }
    TEST_ASSERT_EQUAL_UINT32(before, f.programCalls + f.eraseCalls);
}

// ─── T-J-09: leituras instáveis ──────────────────────────────────────────────
void test_TJ09_unstable_reads() {
    for (long sec = 0; sec < 3; ++sec) {
        SimFlash f;
        craftValid(f, SLOT_A, 5);
        craftValid(f, SLOT_B, 4);
        f.flakySector = sec;
        TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(select(f, PT).mode));
    }
}

// ─── T-J-12: versão e layout desconhecidos não escrevem ──────────────────────
void test_TJ12_version_and_layout() {
    SimFlash f;
    craftValid(f, SLOT_A, 5);
    craft(f, SLOT_B, 6, Commit::TGT, true, (uint16_t)(MAX_KNOWN_VERSION + 1), true);
    unsigned long before = f.programCalls + f.eraseCalls;
    Selection s = select(f, PT);
    TEST_ASSERT_EQUAL_STRING("NVM_FAULT_VER", modeName(s.mode));
    uint8_t b[STATE_SIZE] = {0};
    TEST_ASSERT_EQUAL_INT((int)WriteResult::NOT_ALLOWED, (int)writeNext(f, PT, s, b, sizeof(b)));
    TEST_ASSERT_EQUAL_UINT32(before, f.programCalls + f.eraseCalls);

    SimFlash g;
    craftValid(g, SLOT_A, 5);
    TEST_ASSERT_EQUAL_STRING("NVM_FAULT_LAYOUT", modeName(select(g, PT + 1).mode));
}

// ─── Geração no limite ───────────────────────────────────────────────────────
void test_TJ_gen_hard_limit() {
    SimFlash f;
    craftValid(f, SLOT_A, GEN_HARD);
    Selection s = select(f, PT);
    TEST_ASSERT_EQUAL_STRING("NORMAL", modeName(s.mode));
    uint8_t b[STATE_SIZE] = {0};
    TEST_ASSERT_EQUAL_INT((int)WriteResult::GEN_EXHAUSTED, (int)writeNext(f, PT, s, b, sizeof(b)));
    SimFlash g;
    craftValid(g, SLOT_A, GEN_HARD + 1);       // fora do intervalo → avaria
    TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(select(g, PT).mode));
    SimFlash h;
    TEST_ASSERT_EQUAL_INT((int)WriteResult::GEN_EXHAUSTED, (int)writeFresh(h, PT, GEN_HARD + 1, b, sizeof(b)));
}

// ─── T-M-01..12: marcador de manutenção ──────────────────────────────────────
static const uint8_t SESSION[48] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10};

static Mode modeAfterCut(SimFlash f, long cut, int op) {
    f.cutAfter(cut);
    uint8_t b[STATE_SIZE] = {0};
    switch (op) {
        case 0: f.eraseSector(SLOT_M); break;                              // apagar M
        case 1: writeMaintMarker(f, PT, SESSION, sizeof(SESSION)); break;  // escrever M
        case 2: f.eraseSector(SLOT_A); break;
        case 3: f.eraseSector(SLOT_B); break;
        case 4: writeFresh(f, PT, 50, b, sizeof(b)); break;
    }
    f.powerCycle();
    return select(f, PT).mode;
}

void test_TM_maintenance_marker_table() {
    const long ERASE = (long)SEC;
    // Estado inicial em falha: V(5) em A e um registo g+1 terminado mas corrompido em B → NVM_FAULT
    SimFlash faulty;
    craftValid(faulty, SLOT_A, 5);
    craft(faulty, SLOT_B, 6, Commit::TGT, true, FORMAT_VERSION, false);
    TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(select(faulty, PT).mode));

    // M1: apagar M (já vazio) com corte → mantém-se o modo original
    for (long k = 0; k < ERASE; k += 97) TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(modeAfterCut(faulty, k, 0)));

    // M2/M3: corte ao escrever M (programação e commit) → RECOVERY ou, se o corte apanhou só o apagamento, o original
    const long M_PROG = (long)(HDR_SIZE + sizeof(SESSION) + 4);
    for (long k = ERASE + 1; k <= ERASE + M_PROG + (long)COMMIT_SIZE; ++k) {
        Mode m = modeAfterCut(faulty, k, 1);
        TEST_ASSERT_TRUE(m == Mode::RECOVERY || m == Mode::NVM_FAULT);
        TEST_ASSERT_TRUE(m != Mode::NORMAL && m != Mode::NAI);
    }
    // Com M válido, nenhuma operação seguinte devolve NORMAL
    SimFlash marked = faulty;
    TEST_ASSERT_EQUAL_INT((int)WriteResult::OK, (int)writeMaintMarker(marked, PT, SESSION, sizeof(SESSION)));
    TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(select(marked, PT).mode));  // a falha de A/B continua a mandar
    // M4/M5: cortes ao apagar A e B
    for (long k = 0; k < ERASE; k += 61) {
        Mode a = modeAfterCut(marked, k, 2), b = modeAfterCut(marked, k, 3);
        TEST_ASSERT_TRUE(a == Mode::RECOVERY || a == Mode::NVM_FAULT);
        TEST_ASSERT_TRUE(b == Mode::RECOVERY || b == Mode::NVM_FAULT);
    }
    // M6: A e B apagados, M válido → RECOVERY
    SimFlash erased = marked;
    TEST_ASSERT_TRUE(erased.eraseSector(SLOT_A));
    TEST_ASSERT_TRUE(erased.eraseSector(SLOT_B));
    TEST_ASSERT_EQUAL_STRING("RECOVERY", modeName(select(erased, PT).mode));
    // M7: corte durante a escrita fresca → RECOVERY
    const long FRESH = 2 * ERASE + (long)(HDR_SIZE + STATE_SIZE + 4 + COMMIT_SIZE);
    for (long k = 0; k <= FRESH; k += 13) TEST_ASSERT_EQUAL_STRING("RECOVERY", modeName(modeAfterCut(erased, k, 4)));
    // M8: registo fresco escrito, M ainda presente → RECOVERY
    SimFlash fresh = erased;
    JournalState rs; sampleState(&rs, 50); rs.storedMode = 2;
    uint8_t b[STATE_SIZE]; encodeState(rs, b);
    TEST_ASSERT_EQUAL_INT((int)WriteResult::OK, (int)writeFresh(fresh, PT, 50, b, STATE_SIZE));
    Selection s8 = select(fresh, PT);
    TEST_ASSERT_EQUAL_STRING("RECOVERY", modeName(s8.mode));
    TEST_ASSERT_EQUAL_STRING("NORMAL", modeName(s8.abMode));
    // writeNext normal não é permitido com M presente
    TEST_ASSERT_EQUAL_INT((int)WriteResult::NOT_ALLOWED, (int)writeNext(fresh, PT, s8, b, STATE_SIZE));
    // M9: escrever NORMAL com M presente, com corte em cada passo → sempre RECOVERY
    JournalState ns; sampleState(&ns, 51); ns.storedMode = 0;
    uint8_t nb[STATE_SIZE]; encodeState(ns, nb);
    const long NEXT = ERASE + (long)(HDR_SIZE + STATE_SIZE + 4 + COMMIT_SIZE);
    for (long k = 0; k <= NEXT; k += 7) {
        SimFlash f = fresh;
        f.cutAfter(k);
        writeNextUnderMarker(f, PT, s8, nb, STATE_SIZE);
        f.powerCycle();
        Mode m = select(f, PT).mode;
        TEST_ASSERT_TRUE(m == Mode::RECOVERY);
    }
    SimFlash closed = fresh;
    TEST_ASSERT_EQUAL_INT((int)WriteResult::OK, (int)writeNextUnderMarker(closed, PT, s8, nb, STATE_SIZE));
    TEST_ASSERT_EQUAL_STRING("RECOVERY", modeName(select(closed, PT).mode));
    // M10: corte ao apagar M → RECOVERY ou NORMAL (só se M ficou totalmente apagado)
    long normals = 0;
    for (long k = 0; k <= ERASE; k += 3) {
        SimFlash f = closed;
        f.cutAfter(k);
        f.eraseSector(SLOT_M);
        f.powerCycle();
        Selection s = select(f, PT);
        if (s.mode == Mode::NORMAL) {
            TEST_ASSERT_TRUE(s.m.empty);
            ++normals;
        } else {
            TEST_ASSERT_EQUAL_STRING("RECOVERY", modeName(s.mode));
        }
    }
    // M11: M apagado e verificado → NORMAL
    TEST_ASSERT_TRUE(eraseMaintMarker(closed));
    Selection s11 = select(closed, PT);
    TEST_ASSERT_EQUAL_STRING("NORMAL", modeName(s11.mode));
    TEST_ASSERT_EQUAL_UINT64(51, s11.gen);
    // M12: leitura de M falha → NVM_FAULT
    closed.failReadSector = (long)SLOT_M;
    TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(select(closed, PT).mode));
    printf("[T-M-10] cortes ao apagar M que acabaram em NORMAL (M já todo apagado): %ld\n", normals);
}

// ─── T-E-08: reserva da sessão de arranque (write-before-use) ────────────────
void test_TE08_boot_session_reservation() {
    SimFlash base(SEC, 4, 11);
    JournalState st0; sampleState(&st0, 1); st0.bbSession = 100;
    uint8_t b[STATE_SIZE]; encodeState(st0, b);
    TEST_ASSERT_EQUAL_INT((int)WriteResult::OK, (int)writeFresh(base, PT, 1, b, STATE_SIZE));

    const long STEPS = (long)SEC + (long)(HDR_SIZE + STATE_SIZE + 4 + COMMIT_SIZE);
    long refused = 0;
    for (long k = 0; k <= STEPS; ++k) {
        SimFlash f = base;
        f.reseed((uint64_t)k + 5);
        std::set<uint64_t> used;

        // 1.º arranque: reserva com corte em k
        Selection cur = select(f, PT);
        JournalState st; TEST_ASSERT_TRUE(decodeState(cur.payload.data(), cur.payload.size(), &st));
        // A reserva só existe através de chooseBootSession (passa pela contagem, correção I2).
        f.cutAfter(k);
        BootSessionId a = chooseBootSession(f, PT, cur, st, false, 0, false, 0, 7);
        if (a.kind == IdKind::J_DEDICATED) used.insert(a.value);
        f.powerCycle();

        // 2.º arranque: nova reserva, sem corte
        Selection cur2 = select(f, PT);
        if (!writesAllowed(cur2.mode)) { ++refused; continue; }   // QUARANTINE: a caixa negra usa id WEAK
        JournalState st2; TEST_ASSERT_TRUE(decodeState(cur2.payload.data(), cur2.payload.size(), &st2));
        BootSessionId b2 = chooseBootSession(f, PT, cur2, st2, false, 0, false, 0, 7);
        TEST_ASSERT_EQUAL_INT((int)IdKind::J_DEDICATED, (int)b2.kind);
        const uint64_t id2 = b2.value;
        TEST_ASSERT_TRUE_MESSAGE(used.count(id2) == 0, "sessão repetida");
        TEST_ASSERT_TRUE(id2 > 100);
    }
    printf("[T-E-08] cortes=%ld recusas por QUARANTINE no 2.o arranque=%ld\n", STEPS + 1, refused);
}

// ═════════════════════════════════════════════════════════════════════════════
// V6.5 — T-J-01b: 26 classes absolutas por setor, relações de gen, limites
// ═════════════════════════════════════════════════════════════════════════════

enum HK { HK_OK = 0, HK_X, HK_B, HK_R, HK_L };
struct AbsClass { int kind; Commit c; int hk; bool payOk; char name[24]; };   // kind: 0 E, 1 R, 2 dados

static std::vector<AbsClass> allClasses() {
    std::vector<AbsClass> v;
    AbsClass e{0, Commit::FF, HK_B, false, "E"}; v.push_back(e);
    AbsClass r{1, Commit::FF, HK_B, false, "R"}; v.push_back(r);
    const Commit cs[] = {Commit::FF, Commit::SUB, Commit::TGT, Commit::FOR};
    const char* hn[] = {"Hok", "HX", "HB", "HR", "HL"};
    for (Commit c : cs) {
        for (int h = 0; h < 5; ++h) {
            for (int p = 0; p < (h == HK_OK ? 2 : 1); ++p) {
                AbsClass x{2, c, h, h == HK_OK ? (p == 0) : true, ""};
                snprintf(x.name, sizeof(x.name), "%s+%s%s", commitName(c), hn[h],
                         h == HK_OK ? (p == 0 ? "+OK" : "+BAD") : "");
                v.push_back(x);
            }
        }
    }
    return v;
}

static void craftAbs(SimFlash& f, size_t sector, const AbsClass& k, uint64_t gen) {
    if (k.kind == 0) return;
    if (k.kind == 1) { f.failReadMask |= (1u << sector); return; }
    switch (k.hk) {
        case HK_OK: craft(f, sector, gen, k.c, true, FORMAT_VERSION, k.payOk); break;
        case HK_X:  craft(f, sector, gen, k.c, true, (uint16_t)(MAX_KNOWN_VERSION + 1), true); break;
        case HK_B:  craft(f, sector, gen, k.c, false, FORMAT_VERSION, true); break;
        case HK_R:  craft(f, sector, GEN_HARD + 1, k.c, true, FORMAT_VERSION, true); break;
        case HK_L:  craft(f, sector, gen, k.c, true, FORMAT_VERSION, true, MAGIC_JOURNAL, PT + 7); break;
    }
}

struct Oracle { Mode mode; int slot; uint64_t gen; };

// Regras P1–P6 da V6.4/V6.5, escritas de novo aqui (não partilham código com decideAB).
static Oracle oracle(const AbsClass& A, const AbsClass& B, uint64_t gA, uint64_t gB) {
    const AbsClass* s[2] = {&A, &B};
    const uint64_t g[2] = {gA, gB};
    if (A.kind == 1 || B.kind == 1) return {Mode::NVM_FAULT, -1, 0};                       // P1
    for (int i = 0; i < 2; ++i)
        if (s[i]->kind == 2 && (s[i]->c == Commit::FOR || s[i]->hk == HK_R)) return {Mode::NVM_FAULT, -1, 0};  // P2
    bool hx = false, hl = false;
    for (int i = 0; i < 2; ++i) if (s[i]->kind == 2) { hx |= s[i]->hk == HK_X; hl |= s[i]->hk == HK_L; }
    if (hx && hl) return {Mode::NVM_FAULT, -1, 0};                                            // P3
    if (hx) return {Mode::NVM_FAULT_VER, -1, 0};
    if (hl) return {Mode::NVM_FAULT_LAYOUT, -1, 0};
    auto isV = [](const AbsClass* x) { return x->kind == 2 && x->c == Commit::TGT && x->hk == HK_OK && x->payOk; };
    const bool v0 = isV(s[0]), v1 = isV(s[1]);
    if (v0 && v1) {                                                                           // P4
        bool one = (g[0] > g[1]) ? (g[0] - g[1] == 1) : (g[1] > g[0] && g[1] - g[0] == 1);
        if (!one) return {Mode::NVM_FAULT, -1, 0};
        int hi = g[0] > g[1] ? 0 : 1;
        return {Mode::NORMAL, hi, g[hi]};
    }
    if (v0 || v1) {                                                                           // P5
        const int vi = v0 ? 0 : 1, oi = 1 - vi;
        const uint64_t gv = g[vi], go = g[oi];
        const AbsClass* O = s[oi];
        Oracle keep{Mode::NORMAL, vi, gv};
        if (O->kind == 0) return keep;
        if (O->hk == HK_B) { keep.mode = (O->c == Commit::TGT) ? Mode::QUARANTINE : Mode::NAI; return keep; }
        if (go < gv && gv - go == 1) return keep;                      // Δ = −1
        if (O->c == Commit::TGT) return {Mode::NVM_FAULT, -1, 0};      // TGT+BAD com Δ ≠ −1
        if (go > gv && go - gv == 1) { keep.mode = Mode::NAI; return keep; }
        keep.mode = Mode::QUARANTINE; return keep;                     // Δ = 0 ou |Δ| ≥ 2
    }
    for (int i = 0; i < 2; ++i) if (s[i]->kind == 2 && s[i]->c == Commit::TGT) return {Mode::NVM_FAULT, -1, 0};  // P6
    return {Mode::RECOVERY, -1, 0};
}

static void checkCase(const AbsClass& A, const AbsClass& B, uint64_t gA, uint64_t gB, const char* tag) {
    SimFlash f;
    craftAbs(f, SLOT_A, A, gA);
    craftAbs(f, SLOT_B, B, gB);
    Selection s = select(f, PT);
    Oracle o = oracle(A, B, gA, gB);
    char msg[160];
    snprintf(msg, sizeof(msg), "%s A=%s(%llu) B=%s(%llu)", tag, A.name, (unsigned long long)gA, B.name,
             (unsigned long long)gB);
    TEST_ASSERT_EQUAL_STRING_MESSAGE(modeName(o.mode), modeName(s.mode), msg);
    if (o.mode == Mode::NORMAL || o.mode == Mode::NAI || o.mode == Mode::QUARANTINE) {
        TEST_ASSERT_EQUAL_INT_MESSAGE(o.slot, s.slot, msg);
        TEST_ASSERT_EQUAL_UINT64_MESSAGE(o.gen, s.gen, msg);
    }
    TEST_ASSERT_EQUAL_UINT32_MESSAGE(0, f.programCalls + f.eraseCalls, msg);   // a seleção nunca escreve
}

void test_TJ01b_exhaustive_with_gen_limits() {
    const std::vector<AbsClass> cls = allClasses();
    TEST_ASSERT_EQUAL_INT(26, (int)cls.size());
    const uint64_t bases[] = {6, 1000, GEN_HARD - 6};
    const long deltas[] = {+1, -1, 0, +2, -2, +5, -5};
    std::map<std::string, long> cover;
    long runV = 0, runRel = 0;

    for (size_t i = 0; i < cls.size(); ++i) {
        for (size_t j = 0; j < cls.size(); ++j) {
            const bool rel = cls[i].kind == 2 && cls[i].hk == HK_OK && cls[j].kind == 2 && cls[j].hk == HK_OK;
            for (uint64_t g : bases) {
                if (!rel) {
                    checkCase(cls[i], cls[j], g, g, "V");
                    ++runV;
                    cover[std::to_string(i) + "," + std::to_string(j) + ",n"]++;
                    continue;
                }
                for (long d : deltas) {
                    // Guarda: o caso tem de ficar dentro de [1, GEN_HARD], verificado por comparação.
                    uint64_t mag = (uint64_t)(d < 0 ? -d : d);
                    bool inside = (d < 0) ? (g > mag) : (GEN_HARD - g >= mag);
                    if (!inside) TEST_FAIL_MESSAGE("gerador produziu gen fora do domínio");
                    uint64_t gB = (d < 0) ? g - mag : g + mag;
                    checkCase(cls[i], cls[j], g, gB, "V-rel");
                    ++runRel;
                    const char* cat = (d == 1) ? "+1" : (d == -1) ? "-1" : (d == 0) ? "0" : "big";
                    cover[std::to_string(i) + "," + std::to_string(j) + "," + cat]++;
                }
            }
        }
    }
    TEST_ASSERT_EQUAL_INT(1836, (int)runV);
    TEST_ASSERT_EQUAL_INT(1344, (int)runRel);
    TEST_ASSERT_EQUAL_INT(868, (int)cover.size());

    // Conjunto L — fronteiras alcançáveis
    const AbsClass& E = cls[0];
    AbsClass V{2, Commit::TGT, HK_OK, true, "V"};
    AbsClass FFok{2, Commit::FF, HK_OK, true, "FF+Hok"};
    AbsClass SUBok{2, Commit::SUB, HK_OK, true, "SUB+Hok"};
    checkCase(V, E, 1, 1, "L1");
    checkCase(V, V, GEN_HARD - 1, GEN_HARD, "L2");
    {   // L3/L4: o outro setor com gen fora do domínio e cabeçalho válido → HR → NVM_FAULT
        SimFlash f; craftValid(f, SLOT_A, GEN_HARD);
        craft(f, SLOT_B, GEN_HARD + 1, Commit::FF, true, FORMAT_VERSION, true);
        TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(select(f, PT).mode));
        SimFlash h; craftValid(h, SLOT_A, 1);
        craft(h, SLOT_B, 0, Commit::SUB, true, FORMAT_VERSION, true);
        TEST_ASSERT_EQUAL_STRING("NVM_FAULT", modeName(select(h, PT).mode));
        (void)FFok; (void)SUBok;
    }
    {   // L5/L6: limites de escrita sem tocar na flash
        SimFlash f; craftValid(f, SLOT_A, GEN_HARD);
        Selection s = select(f, PT);
        uint8_t b[STATE_SIZE] = {0};
        TEST_ASSERT_EQUAL_INT((int)WriteResult::GEN_EXHAUSTED, (int)writeNext(f, PT, s, b, sizeof(b)));
        TEST_ASSERT_EQUAL_INT((int)WriteResult::GEN_EXHAUSTED, (int)writeFresh(f, PT, 0, b, sizeof(b)));
        TEST_ASSERT_EQUAL_INT((int)WriteResult::GEN_EXHAUSTED, (int)writeFresh(f, PT, GEN_HARD + 1, b, sizeof(b)));
        TEST_ASSERT_EQUAL_UINT32(0, f.programCalls + f.eraseCalls);
    }

    // Conjunto I — gen inválido com cabeçalho válido, contra as 26 classes, nas duas posições
    const uint64_t bad[] = {0, GEN_HARD + 1, 1ULL << 63, UINT64_MAX};
    const Commit cs[] = {Commit::FF, Commit::SUB, Commit::TGT, Commit::FOR};
    long runI = 0;
    for (uint64_t bg : bad) for (Commit c : cs) for (int p = 0; p < 2; ++p) {
        for (const AbsClass& other : cls) for (int pos = 0; pos < 2; ++pos) {
            SimFlash f;
            const size_t badSlot = pos ? SLOT_B : SLOT_A, otherSlot = pos ? SLOT_A : SLOT_B;
            craft(f, badSlot, bg, c, true, FORMAT_VERSION, p == 0);
            craftAbs(f, otherSlot, other, 1000);
            Selection s = select(f, PT);
            char msg[96];
            snprintf(msg, sizeof(msg), "I gen=%llu %s outro=%s", (unsigned long long)bg, commitName(c), other.name);
            TEST_ASSERT_EQUAL_STRING_MESSAGE("NVM_FAULT", modeName(s.mode), msg);
            TEST_ASSERT_EQUAL_UINT32_MESSAGE(0, f.programCalls + f.eraseCalls, msg);
            ++runI;
        }
    }
    TEST_ASSERT_EQUAL_INT(1664, (int)runI);
    printf("[T-J-01b] V=%ld V-rel=%ld celulas=%zu L=6 I=%ld\n", runV, runRel, cover.size(), runI);
}

// ═════════════════════════════════════════════════════════════════════════════
// V6.5 — T-E-17..21: desgaste do bootSessionId e da época
// ═════════════════════════════════════════════════════════════════════════════

struct BootOut { bool helloOk; uint64_t epoch; BootSessionId id; };

static uint64_t g_rngCounter = 0;

// Um arranque: (rede) hora do servidor numa resposta assinada que não depende da sessão nem
// escreve no diário; escrever a época → HELLO; criar 1 evento; (arranque longo) manutenção do
// orçamento. `uptimeMs` é o tempo de funcionamento ao fim do arranque.
// A hora do servidor não pode depender do HELLO: com o orçamento gasto não há época nova, e o
// dispositivo nunca chegaria à hora que permite repor (bloqueio encontrado pelo T-E-24).
static ResetResult g_lastMaint = ResetResult::NONE;
static BootOut simulateBoot(SimFlash& f, bool network, uint64_t uptimeMs, long cutAt, uint64_t serverNowSec = 0) {
    BootOut out{false, 0, {IdKind::W, 0}};
    if (cutAt >= 0) f.cutAfter(cutAt);
    Selection cur = select(f, PT);
    JournalState st;
    bool haveState = writesAllowed(cur.mode) && decodeState(cur.payload.data(), cur.payload.size(), &st);
    if (!haveState) st = JournalState();
    const bool stable = uptimeMs >= STABLE_UPTIME_MS;
    const uint64_t serverNow = network ? serverNowSec : 0;
    EpochResult er = EpochResult::NOT_ALLOWED;
    if (network && haveState) er = writeEpochForHello(f, PT, cur, st, stable, &out.epoch);
    bool resetDone = false;
    ResetResult m1 = ResetResult::NONE;
    if (er == EpochResult::DEFERRED_BUDGET) {
        m1 = tallyMaintain(f, uptimeMs, serverNow, &resetDone);
        if (m1 == ResetResult::RESET) er = writeEpochForHello(f, PT, cur, st, stable, &out.epoch);
    }
    out.helloOk = (er == EpochResult::WRITTEN);
    out.id = chooseBootSession(f, PT, cur, st, out.helloOk, out.epoch, true, ++g_rngCounter, 0);
    const ResetResult m2 = tallyMaintain(f, uptimeMs, serverNow, &resetDone);
    g_lastMaint = (m1 != ResetResult::NONE) ? m1 : m2;
    f.powerCycle();
    return out;
}

static void freshDevice(SimFlash& f) {
    JournalState s; sampleState(&s, 0); s.epoch = 0; s.bbSession = 0;
    uint8_t b[STATE_SIZE]; encodeState(s, b);
    TEST_ASSERT_EQUAL_INT((int)WriteResult::OK, (int)writeFresh(f, PT, 1, b, STATE_SIZE));
    f.erasePerSector[0] = f.erasePerSector[1] = 0;
}

void test_TE17_power_loop_without_network() {
    SimFlash f(SEC, 4, 99);
    freshDevice(f);
    std::set<uint64_t> jd;
    uint64_t rng = 12345;
    long kinds[4] = {0, 0, 0, 0};
    for (int boot = 0; boot < 10000; ++boot) {
        rng ^= rng << 13; rng ^= rng >> 7; rng ^= rng << 17;
        long cut = (rng & 1) ? (long)(rng % 4400) : -1;          // metade dos arranques cortados a meio
        BootOut o = simulateBoot(f, false, 1000, cut);
        kinds[(int)o.id.kind]++;
        if (o.id.kind == IdKind::J_DEDICATED) {
            TEST_ASSERT_TRUE_MESSAGE(jd.insert(o.id.value).second, "J_DEDICATED repetido");
        }
    }
    unsigned long erases = f.erasePerSector[0] + f.erasePerSector[1];
    printf("[T-E-17] arranques=10000 apagamentos A/B=%lu J_DED=%ld P=%ld W=%ld\n",
           erases, kinds[1], kinds[2], kinds[3]);
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(ATTEMPT_BUDGET, erases);
}

// Sem cortes: o limite é atingido exatamente e depois não há mais escritas.
void test_TE17b_budget_reached_exactly() {
    SimFlash f(SEC, 4, 8);
    freshDevice(f);
    long jd = 0;
    for (int boot = 0; boot < 10000; ++boot) {
        BootOut o = simulateBoot(f, false, 1000, -1);
        if (o.id.kind == IdKind::J_DEDICATED) ++jd;
    }
    unsigned long erases = f.erasePerSector[0] + f.erasePerSector[1];
    printf("[T-E-17b] arranques=10000 J_DED=%ld apagamentos A/B=%lu\n", jd, erases);
    // Arranques curtos: só até SHORT_BOOT_BUDGET; a reserva fica para arranques estáveis.
    TEST_ASSERT_EQUAL_INT((int)SHORT_BOOT_BUDGET, (int)jd);
    TEST_ASSERT_EQUAL_UINT32(SHORT_BOOT_BUDGET, erases);
}

// Todas as escritas cortadas a meio da programação (depois do apagamento): o caso em que um
// contador gravado só no fim nunca subiria. Com a contagem de tentativas, o desgaste fica limitado.
void test_TE17c_every_write_interrupted() {
    SimFlash f(SEC, 4, 13);
    freshDevice(f);
    uint64_t rng = 777;
    long interruptedBoots = 0;
    for (int boot = 0; boot < 10000; ++boot) {
        rng ^= rng << 13; rng ^= rng >> 7; rng ^= rng << 17;
        // passo 0 = bit da contagem; depois 4096 passos de apagamento; corte durante a programação
        long cut = 1 + (long)SEC + 1 + (long)(rng % (HDR_SIZE + STATE_SIZE));
        BootOut o = simulateBoot(f, false, 1000, cut);
        TEST_ASSERT_TRUE(o.id.kind != IdKind::J_DEDICATED);   // nenhuma escrita chega ao fim
        Selection s = select(f, PT);
        if (s.mode == Mode::NAI) ++interruptedBoots;
    }
    unsigned long erases = f.erasePerSector[0] + f.erasePerSector[1];
    printf("[T-E-17c] arranques=10000 em NAI=%ld apagamentos A/B=%lu\n", interruptedBoots, erases);
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(ATTEMPT_BUDGET, erases);
    TEST_ASSERT_TRUE(interruptedBoots > 0);
}

void test_TE18_TE19_power_loop_with_network_then_stable() {
    SimFlash f(SEC, 4, 5);
    freshDevice(f);
    uint64_t lastEpoch = 0;
    long hellos = 0;
    const uint64_t T0 = 1800000000ULL;   // hora do servidor (s)
    for (int boot = 0; boot < 10000; ++boot) {
        BootOut o = simulateBoot(f, true, 2 * 60 * 1000, -1, T0 + (uint64_t)boot * 120);
        if (o.helloOk) {
            TEST_ASSERT_TRUE(o.epoch > lastEpoch);
            lastEpoch = o.epoch;
            ++hellos;
        }
    }
    unsigned long erases = f.erasePerSector[0] + f.erasePerSector[1];
    printf("[T-E-18] arranques=10000 HELLO=%ld apagamentos A/B=%lu\n", hellos, erases);
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(ATTEMPT_BUDGET, erases);
    TEST_ASSERT_EQUAL_INT((int)SHORT_BOOT_BUDGET, (int)hellos);

    // T-E-19 (I1): com o orçamento curto gasto, um arranque estável usa a reserva para o HELLO.
    // A hora do servidor só carimba (não havia carimbo); a reposição exige 24 h de servidor depois.
    const unsigned long tallyErases0 = f.erasePerSector[SLOT_TALLY];
    const uint64_t T1 = T0 + 10000ULL * 120ULL;
    BootOut lb1 = simulateBoot(f, true, 11 * 60 * 1000, -1, T1);
    TEST_ASSERT_TRUE(lb1.helloOk);
    TEST_ASSERT_TRUE(lb1.epoch > lastEpoch);
    TEST_ASSERT_EQUAL_INT((int)ResetResult::STAMPED, (int)g_lastMaint);
    BootOut lb2 = simulateBoot(f, true, 11 * 60 * 1000, -1, T1 + 3600);          // +1 h: não repõe
    TEST_ASSERT_TRUE(lb2.helloOk);
    TEST_ASSERT_EQUAL_INT((int)ResetResult::NONE, (int)g_lastMaint);
    TEST_ASSERT_EQUAL_UINT32(tallyErases0, f.erasePerSector[SLOT_TALLY]);
    BootOut sb = simulateBoot(f, true, 1000, -1, T1 + 7200);                      // curto: sem reserva
    TEST_ASSERT_FALSE(sb.helloOk);
    BootOut lb3 = simulateBoot(f, true, 11 * 60 * 1000, -1, T1 + RESET_INTERVAL_SEC);
    TEST_ASSERT_TRUE(lb3.helloOk);
    TEST_ASSERT_EQUAL_INT((int)ResetResult::RESET, (int)g_lastMaint);
    TEST_ASSERT_EQUAL_UINT32(tallyErases0 + 1, f.erasePerSector[SLOT_TALLY]);
    uint32_t attempts = 99;
    TEST_ASSERT_TRUE(tallyRead(f, &attempts));
    TEST_ASSERT_EQUAL_UINT32(0, attempts);   // a reposição vem depois da escrita da época deste arranque
    TallyStamp k; uint64_t last = 0;
    TEST_ASSERT_TRUE(tallyStamp(f, &k, &last));
    TEST_ASSERT_EQUAL_INT((int)TallyStamp::VALID, (int)k);
    TEST_ASSERT_EQUAL_UINT64(T1 + RESET_INTERVAL_SEC, last);
}

void test_TE20_cuts_never_reuse_ids() {
    SimFlash base(SEC, 4, 21);
    freshDevice(base);
    const long STEPS = 1 + (long)SEC + (long)(HDR_SIZE + STATE_SIZE + 4 + COMMIT_SIZE) + 8;
    for (int net = 0; net < 2; ++net) {
        for (long k = 0; k <= STEPS; ++k) {
            SimFlash f = base;
            f.reseed((uint64_t)k * 31 + (uint64_t)net);
            BootOut a = simulateBoot(f, net != 0, 1000, k);
            BootOut b = simulateBoot(f, net != 0, 1000, -1);
            char msg[64]; snprintf(msg, sizeof(msg), "net=%d k=%ld", net, k);
            if (a.helloOk && b.helloOk) TEST_ASSERT_TRUE_MESSAGE(b.epoch > a.epoch, msg);
            if (a.id.kind == b.id.kind && (a.id.kind == IdKind::J_EPOCH || a.id.kind == IdKind::J_DEDICATED)) {
                TEST_ASSERT_TRUE_MESSAGE(a.id.value != b.id.value, msg);
            }
        }
    }
}

void test_TE21_epoch_session_costs_no_extra_write() {
    SimFlash f(SEC, 4, 3);
    freshDevice(f);
    BootOut o = simulateBoot(f, true, 1000, -1);
    TEST_ASSERT_TRUE(o.helloOk);
    TEST_ASSERT_EQUAL_INT((int)IdKind::J_EPOCH, (int)o.id.kind);
    TEST_ASSERT_EQUAL_UINT64(o.epoch, o.id.value);
    TEST_ASSERT_EQUAL_UINT32(1, f.erasePerSector[0] + f.erasePerSector[1]);
}

// ═════════════════════════════════════════════════════════════════════════════
// Correção C1 — a contagem só conta tentativas confirmadas por releitura
// ═════════════════════════════════════════════════════════════════════════════

// T-E-22: o primeiro bit do setor de contagem está preso a 1. A contagem salta-o e o limite mantém-se.
void test_TE22_stuck_bit_is_skipped() {
    SimFlash f(SEC, 4, 17);
    freshDevice(f);
    f.stuckOffset = (long)(SLOT_TALLY * SEC + TALLY_HDR);   // primeiro byte da zona de contagem
    f.stuckMask = 0x01;                                      // bit 0 nunca passa a 0
    long jd = 0;
    for (int boot = 0; boot < 1000; ++boot) {
        BootOut o = simulateBoot(f, false, 1000, -1);
        if (o.id.kind == IdKind::J_DEDICATED) ++jd;
    }
    uint32_t attempts = 0;
    TEST_ASSERT_TRUE(tallyRead(f, &attempts));
    unsigned long erases = f.erasePerSector[0] + f.erasePerSector[1];
    printf("[T-E-22] bit preso: J_DED=%ld tentativas=%u apagamentos A/B=%lu\n", jd, attempts, erases);
    TEST_ASSERT_EQUAL_INT((int)SHORT_BOOT_BUDGET, (int)jd);
    TEST_ASSERT_EQUAL_UINT32(SHORT_BOOT_BUDGET, attempts);
    TEST_ASSERT_EQUAL_UINT32(SHORT_BOOT_BUDGET, erases);
    TEST_ASSERT_EQUAL_HEX8(0x01, f.raw(SLOT_TALLY)[TALLY_HDR] & 0x01);   // o bit preso continua a 1
}

// T-E-23: nenhuma célula do setor de contagem aceita programação, e a API não dá erro.
// Sem verificação, cada arranque escreveria; com verificação há 0 escritas (falha fechada).
void test_TE23_silent_program_failure_fails_closed() {
    SimFlash f(SEC, 4, 19);
    freshDevice(f);
    f.silentFailSector = (long)SLOT_TALLY;
    long kinds[4] = {0, 0, 0, 0};
    unsigned long progBefore = f.programCalls;
    for (int boot = 0; boot < 10000; ++boot) {
        BootOut o = simulateBoot(f, boot % 2 == 0, 1000, -1);   // com e sem rede
        TEST_ASSERT_FALSE(o.helloOk);
        kinds[(int)o.id.kind]++;
    }
    unsigned long erases = f.erasePerSector[0] + f.erasePerSector[1];
    unsigned long progs = f.programCalls - progBefore;
    printf("[T-E-23] falha silenciosa: apagamentos A/B=%lu programacoes=%lu J_DED=%ld P=%ld\n",
           erases, progs, kinds[1], kinds[2]);
    TEST_ASSERT_EQUAL_UINT32(0, erases);
    TEST_ASSERT_EQUAL_INT(0, (int)kinds[1]);
    // Cada tentativa gasta no máximo MAX_BIT_TRIES programações de 1 byte (nunca apagamentos).
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(10000UL * 2UL * MAX_BIT_TRIES, progs);
}

// ═════════════════════════════════════════════════════════════════════════════
// Correção I1 — a reposição do orçamento fica limitada no tempo
// ═════════════════════════════════════════════════════════════════════════════

static void spendShortBudget(SimFlash& f) {
    for (uint32_t i = 0; i < SHORT_BOOT_BUDGET + 5; ++i) simulateBoot(f, false, 1000, -1);
    uint32_t a = 0;
    TEST_ASSERT_TRUE(tallyRead(f, &a));
    TEST_ASSERT_EQUAL_UINT32(SHORT_BOOT_BUDGET, a);
}

// T-E-24: o padrão da auditoria — 1 arranque longo com rede e 100 curtos, em ciclos de 12 min
// de servidor, durante 30 dias. Antes: uma reposição por ciclo (~120 por dia).
void test_TE24_reset_bounded_by_server_time() {
    SimFlash f(SEC, 4, 41);
    freshDevice(f);
    const uint64_t T0 = 1800000000ULL, CYCLE = 12 * 60, DAYS = 30;
    const uint64_t cycles = DAYS * 24 * 3600 / CYCLE;
    unsigned long resets = 0, maxAbPerDay = 0, abDayStart = 0;
    uint64_t day = 0, lastResetAt = 0;
    long hellos = 0;
    for (uint64_t c = 0; c < cycles; ++c) {
        const uint64_t now = T0 + c * CYCLE;
        if ((now - T0) / 86400 != day) {
            const unsigned long ab = f.erasePerSector[0] + f.erasePerSector[1];
            if (ab - abDayStart > maxAbPerDay) maxAbPerDay = ab - abDayStart;
            abDayStart = ab;
            day = (now - T0) / 86400;
        }
        BootOut lb = simulateBoot(f, true, 11 * 60 * 1000, -1, now);
        if (lb.helloOk) ++hellos;
        if (g_lastMaint == ResetResult::RESET) {
            if (resets > 0) TEST_ASSERT_TRUE_MESSAGE(now - lastResetAt >= RESET_INTERVAL_SEC, "reposições a menos de 24 h");
            lastResetAt = now;
            ++resets;
        }
        for (int s = 0; s < 100; ++s) simulateBoot(f, false, 1000, -1);
    }
    const unsigned long ab = f.erasePerSector[0] + f.erasePerSector[1];
    printf("[T-E-24] dias=%llu ciclos=%llu HELLO=%ld reposicoes=%lu apagamentos A/B=%lu "
           "max A/B num dia=%lu apagamentos contagem=%lu\n",
           (unsigned long long)DAYS, (unsigned long long)cycles, hellos, resets, ab, maxAbPerDay,
           f.erasePerSector[SLOT_TALLY]);
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(DAYS, resets);
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(DAYS, f.erasePerSector[SLOT_TALLY]);
    TEST_ASSERT_LESS_OR_EQUAL_UINT32((DAYS + 1) * ATTEMPT_BUDGET, ab);
    TEST_ASSERT_LESS_OR_EQUAL_UINT32(2 * ATTEMPT_BUDGET, maxAbPerDay);
    TEST_ASSERT_TRUE(resets >= DAYS - 2);   // e continua a repor (não fica bloqueado)
}

// T-E-25: sem hora do servidor, só 24 h seguidas de funcionamento repõem o orçamento.
void test_TE25_offline_reset_needs_24h_uptime() {
    SimFlash f(SEC, 4, 43);
    freshDevice(f);
    spendShortBudget(f);
    const unsigned long t0 = f.erasePerSector[SLOT_TALLY];
    bool done = false;
    TEST_ASSERT_EQUAL_INT((int)ResetResult::NONE, (int)tallyMaintain(f, OFFLINE_RESET_UPTIME_MS - 1, 0, &done));
    TEST_ASSERT_EQUAL_UINT32(t0, f.erasePerSector[SLOT_TALLY]);
    TEST_ASSERT_EQUAL_INT((int)ResetResult::RESET, (int)tallyMaintain(f, OFFLINE_RESET_UPTIME_MS, 0, &done));
    TEST_ASSERT_EQUAL_UINT32(t0 + 1, f.erasePerSector[SLOT_TALLY]);
    // Só uma por arranque, mesmo com muito mais tempo ligado.
    for (int i = 0; i < 60; ++i) simulateBoot(f, false, 1000, -1);   // gasta outra vez mais de metade
    TEST_ASSERT_EQUAL_INT((int)ResetResult::NONE, (int)tallyMaintain(f, 10 * OFFLINE_RESET_UPTIME_MS, 0, &done));
    TEST_ASSERT_EQUAL_UINT32(t0 + 1, f.erasePerSector[SLOT_TALLY]);
    printf("[T-E-25] 24 h - 1 ms: sem reposicao; 24 h: 1 reposicao; 2.a no mesmo arranque: recusada\n");
}

// T-E-26: carimbo estragado, hora do servidor a andar para trás, e menos de metade gasta.
void test_TE26_stamp_rules() {
    const uint64_t T = 1800000000ULL;
    {   // relógio do servidor para trás: recusa até passarem 24 h depois do carimbo
        SimFlash f(SEC, 4, 45);
        freshDevice(f);
        bool d = false;
        TEST_ASSERT_EQUAL_INT((int)ResetResult::STAMPED, (int)tallyMaintain(f, STABLE_UPTIME_MS, T, &d));
        spendShortBudget(f);
        const uint64_t probes[] = {T - 1, T - 86400 * 10, T + RESET_INTERVAL_SEC - 1};
        for (uint64_t p : probes) {
            bool dd = false;
            TEST_ASSERT_EQUAL_INT((int)ResetResult::NONE, (int)tallyMaintain(f, STABLE_UPTIME_MS, p, &dd));
        }
        bool d2 = false;
        TEST_ASSERT_EQUAL_INT((int)ResetResult::RESET, (int)tallyMaintain(f, STABLE_UPTIME_MS, T + RESET_INTERVAL_SEC, &d2));
    }
    {   // carimbo estragado: o caminho do servidor nunca repõe; o de 24 h contínuas sim
        SimFlash f(SEC, 4, 47);
        freshDevice(f);
        bool d = false;
        TEST_ASSERT_EQUAL_INT((int)ResetResult::STAMPED, (int)tallyMaintain(f, STABLE_UPTIME_MS, T, &d));
        f.raw(SLOT_TALLY)[6] &= 0x0F;   // estraga o valor do carimbo (o CRC deixa de conferir)
        TallyStamp k; uint64_t v;
        TEST_ASSERT_TRUE(tallyStamp(f, &k, &v));
        TEST_ASSERT_EQUAL_INT((int)TallyStamp::CORRUPT, (int)k);
        spendShortBudget(f);
        bool d1 = false;
        TEST_ASSERT_EQUAL_INT((int)ResetResult::NONE, (int)tallyMaintain(f, STABLE_UPTIME_MS, T + 100 * 86400ULL, &d1));
        bool d2 = false;
        TEST_ASSERT_EQUAL_INT((int)ResetResult::RESET, (int)tallyMaintain(f, OFFLINE_RESET_UPTIME_MS, 0, &d2));
        TEST_ASSERT_TRUE(tallyStamp(f, &k, &v));
        TEST_ASSERT_EQUAL_INT((int)TallyStamp::BLANK, (int)k);
    }
    {   // menos de metade gasta: não apaga a contagem, mesmo com as duas condições de tempo
        SimFlash f(SEC, 4, 49);
        freshDevice(f);
        bool d = false;
        tallyMaintain(f, STABLE_UPTIME_MS, T, &d);
        for (uint32_t i = 0; i < RESET_MIN_ATTEMPTS - 1; ++i) simulateBoot(f, false, 1000, -1);
        const unsigned long e0 = f.erasePerSector[SLOT_TALLY];
        bool d1 = false;
        TEST_ASSERT_EQUAL_INT((int)ResetResult::NONE,
                              (int)tallyMaintain(f, OFFLINE_RESET_UPTIME_MS, T + 10 * RESET_INTERVAL_SEC, &d1));
        TEST_ASSERT_EQUAL_UINT32(e0, f.erasePerSector[SLOT_TALLY]);
    }
    {   // arranque curto: nada, nem carimbo
        SimFlash f(SEC, 4, 51);
        freshDevice(f);
        bool d = false;
        const unsigned long p0 = f.programCalls;
        TEST_ASSERT_EQUAL_INT((int)ResetResult::NONE, (int)tallyMaintain(f, STABLE_UPTIME_MS - 1, T, &d));
        TEST_ASSERT_EQUAL_UINT32(p0, f.programCalls);
    }
    printf("[T-E-26] relogio para tras, carimbo estragado, metade nao gasta, arranque curto: OK\n");
}

// T-E-27 (I2): o J dedicado gasta sempre uma tentativa da contagem.
void test_TE27_dedicated_session_is_counted() {
    SimFlash f(SEC, 4, 53);
    freshDevice(f);
    for (int i = 0; i < 5; ++i) {
        uint32_t before = 0, after = 0;
        TEST_ASSERT_TRUE(tallyRead(f, &before));
        BootOut o = simulateBoot(f, false, 1000, -1);
        TEST_ASSERT_EQUAL_INT((int)IdKind::J_DEDICATED, (int)o.id.kind);
        TEST_ASSERT_TRUE(tallyRead(f, &after));
        TEST_ASSERT_EQUAL_UINT32(before + 1, after);
    }
}

// ═════════════════════════════════════════════════════════════════════════════
// Correção I3 — concessão de recuperação com floors
// ═════════════════════════════════════════════════════════════════════════════

struct SeenIds { std::set<uint64_t> epochs, dedicated; uint64_t maxEpoch = 0, maxDed = 0; };

static void recordId(SeenIds& s, const BootOut& o) {
    if (o.id.kind == IdKind::J_EPOCH) {
        TEST_ASSERT_TRUE_MESSAGE(s.epochs.insert(o.id.value).second, "J_EPOCH repetido");
        if (o.id.value > s.maxEpoch) s.maxEpoch = o.id.value;
    } else if (o.id.kind == IdKind::J_DEDICATED) {
        TEST_ASSERT_TRUE_MESSAGE(s.dedicated.insert(o.id.value).second, "J_DEDICATED repetido");
        if (o.id.value > s.maxDed) s.maxDed = o.id.value;
    }
}

static void loseJournal(SimFlash& f) {
    TEST_ASSERT_TRUE(f.eraseSector(SLOT_A));
    TEST_ASSERT_TRUE(f.eraseSector(SLOT_B));
    TEST_ASSERT_EQUAL_STRING("RECOVERY", modeName(select(f, PT).mode));
}

static RecoveryResult grantNow(SimFlash& f, const RecoveryGrant& g, const JournalState* hint = nullptr) {
    Selection cur = select(f, PT);
    JournalState st;
    return applyRecoveryGrant(f, PT, cur, st, g, hint);
}

// T-R-01 (T-E-15 da V6.4): depois de perder o diário, a concessão com os maiores valores vistos
// pelo servidor impede que se repita qualquer J. Sem floors, repete-se (prova que o teste mede).
void test_TR01_recovery_floors_prevent_reuse() {
    for (int withFloors = 1; withFloors >= 0; --withFloors) {
        SimFlash f(SEC, 4, 61);
        freshDevice(f);
        SeenIds seen;
        for (int i = 0; i < 30; ++i) recordId(seen, simulateBoot(f, i % 3 != 0, 1000, -1, 0));
        TEST_ASSERT_TRUE(seen.maxEpoch > 0 && seen.maxDed > 0);
        loseJournal(f);
        RecoveryGrant g{7, withFloors ? seen.maxEpoch : 0, withFloors ? seen.maxDed : 0, 1};
        TEST_ASSERT_EQUAL_INT((int)RecoveryResult::OK, (int)grantNow(f, g));
        TEST_ASSERT_EQUAL_STRING("NORMAL", modeName(select(f, PT).mode));
        long repeats = 0;
        for (int i = 0; i < 30; ++i) {
            BootOut o = simulateBoot(f, i % 3 != 0, 1000, -1, 0);
            const bool rep = (o.id.kind == IdKind::J_EPOCH && seen.epochs.count(o.id.value)) ||
                             (o.id.kind == IdKind::J_DEDICATED && seen.dedicated.count(o.id.value));
            if (rep) { ++repeats; continue; }
            if (withFloors) recordId(seen, o);
        }
        printf("[T-R-01] floors=%s maxEpoch=%llu maxDed=%llu J repetidos depois da perda=%ld\n",
               withFloors ? "sim" : "nao", (unsigned long long)seen.maxEpoch,
               (unsigned long long)seen.maxDed, repeats);
        if (withFloors) TEST_ASSERT_EQUAL_INT(0, (int)repeats);
        else TEST_ASSERT_TRUE(repeats > 0);
    }
    // Floor 900 (T-E-15): o primeiro J dedicado é 901.
    SimFlash f(SEC, 4, 63);
    loseJournal(f);
    RecoveryGrant g{9, 500, 900, 1};
    TEST_ASSERT_EQUAL_INT((int)RecoveryResult::OK, (int)grantNow(f, g));
    BootOut o = simulateBoot(f, false, 1000, -1);
    TEST_ASSERT_EQUAL_INT((int)IdKind::J_DEDICATED, (int)o.id.kind);
    TEST_ASSERT_EQUAL_UINT64(901, o.id.value);
    BootOut e = simulateBoot(f, true, 1000, -1);
    TEST_ASSERT_EQUAL_UINT64(501, e.epoch);
    // O estado local ainda legível nunca faz descer os valores.
    SimFlash h(SEC, 4, 65);
    loseJournal(h);
    JournalState hint; hint.epoch = 2000; hint.bbSession = 3;
    RecoveryGrant gh{10, 1000, 50, 1};
    TEST_ASSERT_EQUAL_INT((int)RecoveryResult::OK, (int)grantNow(h, gh, &hint));
    Selection s = select(h, PT);
    JournalState st; TEST_ASSERT_TRUE(decodeState(s.payload.data(), s.payload.size(), &st));
    TEST_ASSERT_EQUAL_UINT64(2000, st.epoch);
    TEST_ASSERT_EQUAL_UINT64(50, st.bbSession);
    TEST_ASSERT_EQUAL_UINT64(10, st.recoveryId);
}

// T-R-02: concessões inválidas ou fora de RECOVERY não escrevem nada.
void test_TR02_bad_or_unexpected_grants() {
    SimFlash n(SEC, 4, 67);
    freshDevice(n);
    const unsigned long w0 = n.programCalls + n.eraseCalls;
    RecoveryGrant ok{1, 10, 10, 1};
    TEST_ASSERT_EQUAL_INT((int)RecoveryResult::NOT_ALLOWED, (int)grantNow(n, ok));   // NORMAL
    TEST_ASSERT_EQUAL_UINT32(w0, n.programCalls + n.eraseCalls);

    SimFlash f(SEC, 4, 69);
    loseJournal(f);
    const unsigned long w1 = f.programCalls + f.eraseCalls;
    const RecoveryGrant bad[] = {
        {0, 10, 10, 1},                    // recoveryId = 0
        {1, FLOOR_MAX + 1, 10, 1},         // época acima do teto
        {1, 10, FLOOR_MAX + 1, 1},         // sessão acima do teto
        {1, 10, 10, 0},                    // gen 0
        {1, 10, 10, GEN_HARD + 1},         // gen acima do domínio
    };
    for (const RecoveryGrant& g : bad) {
        TEST_ASSERT_EQUAL_INT((int)RecoveryResult::BAD_GRANT, (int)grantNow(f, g));
    }
    JournalState hugeHint; hugeHint.epoch = FLOOR_MAX + 1;
    TEST_ASSERT_EQUAL_INT((int)RecoveryResult::BAD_GRANT, (int)grantNow(f, ok, &hugeHint));
    TEST_ASSERT_EQUAL_UINT32(w1, f.programCalls + f.eraseCalls);
    TEST_ASSERT_EQUAL_STRING("RECOVERY", modeName(select(f, PT).mode));
}

// T-R-03: corte em cada passo da escrita da concessão. Depois do corte, ou continua em RECOVERY
// (e a concessão repetida resolve), ou está NORMAL já com os floors. Nunca outro conteúdo.
void test_TR03_cuts_during_grant() {
    SimFlash base(SEC, 4, 71);
    loseJournal(base);
    RecoveryGrant g{5, 777, 333, 1};
    const long STEPS = 1 + 2L * (long)SEC + (long)(HDR_SIZE + STATE_SIZE + 4 + COMMIT_SIZE) + 8;
    long stillRecovery = 0, normal = 0;
    for (long k = 0; k <= STEPS; ++k) {
        SimFlash f = base;
        f.reseed((uint64_t)k * 13 + 1);
        f.cutAfter(k);
        (void)grantNow(f, g);
        f.powerCycle();
        Selection s = select(f, PT);
        char msg[64]; snprintf(msg, sizeof(msg), "k=%ld modo=%s", k, modeName(s.mode));
        if (s.mode == Mode::RECOVERY) {
            ++stillRecovery;
            TEST_ASSERT_EQUAL_INT_MESSAGE((int)RecoveryResult::OK, (int)grantNow(f, g), msg);
            s = select(f, PT);
        } else {
            ++normal;
        }
        TEST_ASSERT_TRUE_MESSAGE(s.mode == Mode::NORMAL, msg);
        JournalState st; TEST_ASSERT_TRUE_MESSAGE(decodeState(s.payload.data(), s.payload.size(), &st), msg);
        TEST_ASSERT_EQUAL_UINT64_MESSAGE(777, st.epoch, msg);
        TEST_ASSERT_EQUAL_UINT64_MESSAGE(333, st.bbSession, msg);
        TEST_ASSERT_EQUAL_UINT64_MESSAGE(5, st.recoveryId, msg);
    }
    printf("[T-R-03] cortes=%ld ainda em RECOVERY=%ld ja NORMAL=%ld\n", STEPS + 1, stillRecovery, normal);
}

// ═════════════════════════════════════════════════════════════════════════════
// Hora do servidor assinada (pedido independente do HELLO; necessária para I1)
// ═════════════════════════════════════════════════════════════════════════════

// Vetor partilhado com o backend (device-session.test.ts, T-TM-01): deviceId 0x01020304,
// nonce 00..0f, hora 1 800 000 000 s.
static const uint8_t TIME_VECTOR[32] = {
    'S', 'X', 'C', '1', 0x01, 0x02, 0x03, 0x04,
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    0x00, 0x00, 0x00, 0x00, 0x6B, 0x49, 0xD2, 0x00};
static const uint8_t TIME_NONCE[16] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15};

struct FakeVerifier { bool answer; int calls; size_t lastLen; uint8_t last[32]; };
static bool fakeVerify(const uint8_t* m, size_t len, const uint8_t*, size_t, void* ctx) {
    FakeVerifier* v = (FakeVerifier*)ctx;
    v->calls++; v->lastLen = len;
    if (len <= sizeof(v->last)) memcpy(v->last, m, len);
    return v->answer;
}

void test_TT01_signed_server_time() {
    const uint8_t sig[8] = {1, 2, 3, 4, 5, 6, 7, 8};
    FakeVerifier ok{true, 0, 0, {0}};
    uint64_t t = 0;
    TEST_ASSERT_EQUAL_INT((int)TimeResult::OK,
        (int)acceptServerTime(TIME_VECTOR, 32, sig, 8, 0x01020304u, TIME_NONCE, fakeVerify, &ok, &t));
    TEST_ASSERT_EQUAL_UINT64(1800000000ULL, t);
    TEST_ASSERT_EQUAL_INT(1, ok.calls);
    TEST_ASSERT_EQUAL_UINT32(32, (uint32_t)ok.lastLen);
    TEST_ASSERT_EQUAL_MEMORY(TIME_VECTOR, ok.last, 32);   // a assinatura cobre os 32 bytes exatos

    struct Case { int byteToFlip; TimeResult expect; };
    const Case cases[] = {{0, TimeResult::MALFORMED}, {5, TimeResult::WRONG_DEVICE},
                          {12, TimeResult::WRONG_NONCE}};
    for (const Case& c : cases) {
        uint8_t m[32]; memcpy(m, TIME_VECTOR, 32); m[c.byteToFlip] ^= 0x40;
        uint64_t keep = 77;
        TEST_ASSERT_EQUAL_INT((int)c.expect, (int)acceptServerTime(m, 32, sig, 8, 0x01020304u, TIME_NONCE, fakeVerify, &ok, &keep));
        TEST_ASSERT_EQUAL_UINT64(77, keep);
    }
    uint64_t keep = 77;
    TEST_ASSERT_EQUAL_INT((int)TimeResult::MALFORMED, (int)acceptServerTime(TIME_VECTOR, 31, sig, 8, 0x01020304u, TIME_NONCE, fakeVerify, &ok, &keep));
    FakeVerifier bad{false, 0, 0, {0}};
    TEST_ASSERT_EQUAL_INT((int)TimeResult::BAD_SIGNATURE, (int)acceptServerTime(TIME_VECTOR, 32, sig, 8, 0x01020304u, TIME_NONCE, fakeVerify, &bad, &keep));
    TEST_ASSERT_EQUAL_INT((int)TimeResult::BAD_SIGNATURE, (int)acceptServerTime(TIME_VECTOR, 32, sig, 0, 0x01020304u, TIME_NONCE, fakeVerify, &ok, &keep));
    TEST_ASSERT_EQUAL_INT((int)TimeResult::BAD_SIGNATURE, (int)acceptServerTime(TIME_VECTOR, 32, sig, 8, 0x01020304u, TIME_NONCE, nullptr, nullptr, &keep));
    // Horas implausíveis com assinatura válida (servidor com o relógio errado): recusadas.
    const uint64_t implausible[] = {0, TIME_MIN_PLAUSIBLE_SEC - 1, TIME_MAX_PLAUSIBLE_SEC + 1};
    for (uint64_t v : implausible) {
        uint8_t m[32]; memcpy(m, TIME_VECTOR, 32);
        for (int i = 0; i < 8; ++i) m[24 + i] = (uint8_t)(v >> (8 * (7 - i)));
        TEST_ASSERT_EQUAL_INT((int)TimeResult::IMPLAUSIBLE, (int)acceptServerTime(m, 32, sig, 8, 0x01020304u, TIME_NONCE, fakeVerify, &ok, &keep));
    }
    TEST_ASSERT_EQUAL_UINT64(77, keep);
    printf("[T-TM-01] vetor partilhado aceite (t=1800000000); 9 variantes recusadas sem escrever a hora\n");
}

// Chamado pelo main() de test_blackbox.cpp: o PlatformIO compila todos os ficheiros
// da raiz de test/ no mesmo programa, por isso só pode haver um main().
void run_journal_tests() {
    RUN_TEST(test_TJ01_exhaustive_with_valid);
    RUN_TEST(test_TJ08_no_valid_record);
    RUN_TEST(test_TJ02_cut_at_every_step);
    RUN_TEST(test_TJ04_degraded_commit_of_actuating);
    RUN_TEST(test_TJ07_quarantine_never_writes);
    RUN_TEST(test_TJ09_unstable_reads);
    RUN_TEST(test_TJ12_version_and_layout);
    RUN_TEST(test_TJ_gen_hard_limit);
    RUN_TEST(test_TM_maintenance_marker_table);
    RUN_TEST(test_TE08_boot_session_reservation);
    // V6.5
    RUN_TEST(test_TJ01b_exhaustive_with_gen_limits);
    RUN_TEST(test_TE17_power_loop_without_network);
    RUN_TEST(test_TE17b_budget_reached_exactly);
    RUN_TEST(test_TE17c_every_write_interrupted);
    RUN_TEST(test_TE18_TE19_power_loop_with_network_then_stable);
    RUN_TEST(test_TE20_cuts_never_reuse_ids);
    RUN_TEST(test_TE21_epoch_session_costs_no_extra_write);
    // Correção C1
    RUN_TEST(test_TE22_stuck_bit_is_skipped);
    RUN_TEST(test_TE23_silent_program_failure_fails_closed);
    // Correções I1, I2, I3
    RUN_TEST(test_TE24_reset_bounded_by_server_time);
    RUN_TEST(test_TE25_offline_reset_needs_24h_uptime);
    RUN_TEST(test_TE26_stamp_rules);
    RUN_TEST(test_TE27_dedicated_session_is_counted);
    RUN_TEST(test_TR01_recovery_floors_prevent_reuse);
    RUN_TEST(test_TR02_bad_or_unexpected_grants);
    RUN_TEST(test_TR03_cuts_during_grant);
    RUN_TEST(test_TT01_signed_server_time);
}

#endif  // NATIVE_TEST
