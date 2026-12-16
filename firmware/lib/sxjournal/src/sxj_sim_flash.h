#pragma once
// Flash NOR simulada, com injeção de falhas, para os testes nativos da Fase 1.
//
// Modelo físico usado (inferência a validar em placa — teste T-J-17):
//  - programar: cada byte fica old & data; um corte a meio de um byte limpa só
//    um subconjunto aleatório dos bits que deviam passar a 0;
//  - apagar: os bytes do setor passam a 0xFF numa ordem aleatória; um corte a meio
//    deixa bytes por apagar e um byte com só alguns bits já a 1;
//  - depois de um corte, todas as operações falham até powerCycle().
// Nenhum dos dois cria zeros onde não havia — é essa a hipótese que torna a
// classe de commit "FOR" fisicamente impossível (ver sxj_journal.cpp).

#include "sxj_flash.h"
#include <vector>
#include <stdint.h>
#include <stddef.h>

namespace sxj {

class SimFlash : public IFlash {
public:
    SimFlash(size_t sectorSize = 4096, size_t sectors = 4, uint64_t seed = 1)
        : _sector(sectorSize), _count(sectors), _mem(sectorSize * sectors, 0xFF), _rng(seed ? seed : 1) {}

    size_t sectorSize() const override { return _sector; }
    size_t sectorCount() const override { return _count; }

    bool read(size_t offset, uint8_t* out, size_t len) override {
        ++readCalls;
        if (_dead || offset + len > _mem.size()) return false;
        if (overlaps(offset, len, failReadSector)) return false;
        for (size_t s = 0; s < _count && s < 32; ++s) {
            if ((failReadMask >> s) & 1u) { if (overlaps(offset, len, (long)s)) return false; }
        }
        for (size_t i = 0; i < len; ++i) out[i] = _mem[offset + i];
        if (overlaps(offset, len, flakySector)) {
            // Leitura instável: cada leitura alterna um bit do primeiro byte lido no setor.
            _flakyToggle = !_flakyToggle;
            if (_flakyToggle) out[0] ^= 0x01;
        }
        return true;
    }

    bool program(size_t offset, const uint8_t* data, size_t len) override {
        ++programCalls;
        if (_dead || offset + len > _mem.size()) return false;
        for (size_t i = 0; i < len; ++i) {
            uint8_t& cell = _mem[offset + i];
            if (cutNow()) {
                uint8_t toClear = (uint8_t)(cell & (uint8_t)~data[i]);
                cell = (uint8_t)(cell & (uint8_t)~(toClear & randByte()));
                return false;
            }
            const uint8_t old = cell;
            cell = (uint8_t)(cell & data[i]);
            // Células avariadas: recusam passar a 0, mas a operação "corre bem" (sem erro).
            const size_t pos = offset + i;
            if (silentFailSector >= 0 && pos / _sector == (size_t)silentFailSector) cell = old;
            if (stuckOffset >= 0 && pos == (size_t)stuckOffset) cell = (uint8_t)(cell | (old & stuckMask));
        }
        return true;
    }

    bool eraseSector(size_t sector) override {
        ++eraseCalls;
        if (_dead || sector >= _count) return false;
        if (sector < 8) ++erasePerSector[sector];
        std::vector<size_t> order(_sector);
        for (size_t i = 0; i < _sector; ++i) order[i] = i;
        for (size_t i = _sector - 1; i > 0; --i) {          // Fisher–Yates
            size_t j = (size_t)(next() % (i + 1));
            size_t t = order[i]; order[i] = order[j]; order[j] = t;
        }
        uint8_t* base = &_mem[sector * _sector];
        for (size_t k = 0; k < _sector; ++k) {
            uint8_t& cell = base[order[k]];
            if (cutNow()) {
                cell = (uint8_t)(cell | randByte());         // só alguns bits sobem a 1
                return false;
            }
            cell = 0xFF;
        }
        return true;
    }

    // ── Controlo dos testes ─────────────────────────────────────────────────
    // Corta a energia depois de `steps` passos (um passo = um byte programado ou apagado).
    void cutAfter(long steps) { _cutBudget = steps; }
    void powerCycle() { _dead = false; _cutBudget = -1; }
    bool dead() const { return _dead; }
    uint8_t* raw(size_t sector) { return &_mem[sector * _sector]; }
    void reseed(uint64_t s) { _rng = s ? s : 1; }

    long failReadSector = -1;   // setor cujas leituras falham
    uint32_t failReadMask = 0;  // bit s = 1 → leituras do setor s falham
    long    silentFailSector = -1;  // programar neste setor não muda nada e não dá erro
    long    stuckOffset = -1;       // byte com bits presos a 1 (stuckMask), sem erro
    uint8_t stuckMask = 0;
    unsigned long erasePerSector[8] = {0};
    long flakySector    = -1;   // setor cujas leituras diferem entre si
    unsigned long readCalls = 0, programCalls = 0, eraseCalls = 0;

private:
    bool overlaps(size_t off, size_t len, long sector) const {
        if (sector < 0) return false;
        size_t s0 = (size_t)sector * _sector, s1 = s0 + _sector;
        return off < s1 && off + len > s0;
    }
    bool cutNow() {
        if (_cutBudget < 0) return false;
        if (_cutBudget == 0) { _dead = true; return true; }
        --_cutBudget;
        return false;
    }
    uint64_t next() {                                    // xorshift64*
        _rng ^= _rng >> 12; _rng ^= _rng << 25; _rng ^= _rng >> 27;
        return _rng * 0x2545F4914F6CDD1DULL;
    }
    uint8_t randByte() { return (uint8_t)(next() >> 56); }

    size_t _sector, _count;
    std::vector<uint8_t> _mem;
    uint64_t _rng;
    long _cutBudget = -1;
    bool _dead = false;
    bool _flakyToggle = false;
};

}  // namespace sxj
