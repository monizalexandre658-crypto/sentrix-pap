#pragma once
// SentriX V6.3 — diário persistente: interface da flash.
//
// A implementação real (ESP32) usará esp_partition_read/write/erase_range sobre a
// partição "sxjournal" (subtipo próprio, sem encriptação). Na Fase 1 só existe a
// flash simulada (sxj_sim_flash.h), usada nos testes nativos.
//
// Regras de NOR assumidas (documentação ESP-IDF, SPI Flash): apagar põe os bits a 1
// por setores inteiros; programar só muda bits de 1 para 0.

#include <stdint.h>
#include <stddef.h>

namespace sxj {

class IFlash {
public:
    virtual ~IFlash() {}
    virtual size_t sectorSize() const = 0;
    virtual size_t sectorCount() const = 0;
    // Lê bytes. Devolve false se a leitura falhar.
    virtual bool read(size_t offset, uint8_t* out, size_t len) = 0;
    // Programa bytes (só 1→0). Devolve false se falhar ou houver corte de energia.
    virtual bool program(size_t offset, const uint8_t* data, size_t len) = 0;
    // Apaga um setor inteiro (tudo a 0xFF). Devolve false se falhar ou houver corte.
    virtual bool eraseSector(size_t sector) = 0;
};

}  // namespace sxj
