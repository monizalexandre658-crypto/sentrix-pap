#pragma once
// SentriX — imobilizador: bloqueio do ARRANQUE (só o motor de arranque).
//
// A cada segundo junta o pedido do servidor (resposta do pedido de modo), a ignição, o movimento, o GNSS, o modo e
// as portas abertas, e passa-os ao ImmobController (lib/sxsense/sxs_immob, testado em nativo). Quando a regra
// manda, dá um impulso na bobina do relé biestável e regista IMMOBILIZER_LOCKED / IMMOBILIZER_UNLOCKED na caixa
// negra. O estado (relé bloqueado, pedido anulado pela chave do telemóvel) fica na NVS.
// DESLIGADO POR DEFEITO (config.h: IMMOB_ENABLED). Compilado, AINDA NÃO TESTADO na placa.
#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>
#include "identity.h"

void immob_service_begin(uint32_t nowMs);
void immob_service_tick(DeviceIdentity* identity, bool allowEvents, uint32_t nowMs);
// Resposta de POST /api/telemetry/mode: campo "immobilizer" {lock, version}. Ausente/inválido: nada muda.
void immob_service_apply_server(const char* json, size_t len);
// Acrescenta ao corpo do pedido de modo a versão aplicada e o estado do relé (sem imobilizador: nada).
void immob_service_append_report(char* body, size_t cap);
// Porta aberta (ACCESS_SUSPECTED do sensor de tensão).
void immob_service_note_access(uint32_t nowMs);
// Prova AUTH válida do telemóvel do dono (Bluetooth).
void immob_service_note_owner_auth(uint32_t nowMs);
// À espera de poder bloquear: pede ao gestor de energia para não dormir.
bool immob_service_arming();
