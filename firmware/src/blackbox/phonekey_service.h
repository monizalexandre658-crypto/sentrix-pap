#pragma once
// SentriX — telemóvel do dono como chave (fase 2: Bluetooth no ESP32).
//
// Serviço GATT (UUID em sxk_wire.h): o dispositivo publica um desafio novo a cada 5 s (ler + notificar) e o
// telemóvel escreve a prova (HMAC-SHA256 sobre o desafio, com a posição e o movimento do telemóvel). O Bluetooth
// não tem emparelhamento: a segurança vem da prova (segredos de 32 bytes que só o servidor e a app conhecem).
//
// A cada segundo junta ignição, movimento e GNSS (CarState) e passa-os ao KeyMonitor (lib/sxkey, testado em
// nativo). Eventos na caixa negra: IGNITION_WITHOUT_KEY, PHONE_FORGOTTEN, PHONE_LEFT_MOVING, RELAY_SUSPECTED,
// MOVING_WITHOUT_KEY, com metadata {source, ownerPresent, ignition, speedKmh, mode, alert}.
//
// Lista de telemóveis: vem na resposta do motor de modos ("phoneKeys") e fica na NVS (sobrevive sem rede).
// DESLIGADO POR DEFEITO (config.h: PHONEKEY_ENABLED). Compilado, AINDA NÃO TESTADO na placa.

#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>
#include "identity.h"

void phonekey_service_begin(const DeviceIdentity* identity, uint32_t nowMs);
void phonekey_service_tick(DeviceIdentity* identity, bool allowEvents, uint32_t nowMs);
// Resposta de POST /api/telemetry/mode (chamado pelo motor de modos). Campo ausente: mantém a lista.
// Entrada inválida: nada muda. Grava na NVS só quando a lista muda.
void phonekey_service_apply_server(const char* json, size_t len);
// Número de telemóveis autorizados (0 = sem chave: o monitor não gera eventos).
uint8_t phonekey_service_phone_count();
