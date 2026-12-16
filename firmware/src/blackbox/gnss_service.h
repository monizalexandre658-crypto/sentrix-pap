#pragma once
// SentriX — serviço GNSS do dispositivo: liga o GNSS do SIM7600 em modo standalone, lê a posição a cada
// segundo, valida-a (lib/sxgnss) e regista na caixa negra os eventos GNSS_LOST / GNSS_RECOVERED.
//
// As posições a gravar vão para o histórico na caixa negra (position_uplink), enviado por HTTPS pelo modem.
// Ainda NÃO faz: acertar a hora do dispositivo pela hora assinada do servidor quando não há satélites.
//
// A parte que fala com a UART (modem_io) só existe na compilação para o ESP32 e AINDA NÃO FOI
// COMPILADA (a plataforma espressif32 não está instalada) nem testada na placa.

#include <stdint.h>
#include <stdbool.h>
#include "identity.h"
#include <sxg_gnss.h>

// Liga o módulo e o GNSS. Devolve false se o módulo não responder ou recusar o modo standalone.
bool gnss_service_begin();

// Chamar a cada ~1 s no loop(). allowEvents=false (identidade degradada) lê o GNSS mas não cria eventos.
void gnss_service_tick(DeviceIdentity* identity, bool allowEvents);

// Última posição aceite (nullptr se ainda não houve nenhuma).
const sxg::GnssFix* gnss_service_last_fix();

// Hora UTC estimada (ms desde 1970) a partir da última posição boa e do relógio monotónico, ou 0 sem referência.
int64_t gnss_service_utc_now_ms(uint32_t nowMs);

// Há quanto tempo foi aceite a última posição boa (ms). false se ainda não houve nenhuma desde o arranque.
bool gnss_service_last_good_age_ms(uint32_t nowMs, uint32_t* ageMs);
// O recetor respondeu (com ou sem posição) nos últimos 5 s. false = modem sem resposta ou com erro.
bool gnss_service_receiver_responding(uint32_t nowMs);
