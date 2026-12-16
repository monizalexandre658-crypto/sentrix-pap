#pragma once
// SentriX — gestão de energia: a cada 5 s junta o estado do dispositivo e decide (lib/sxsense/sxs_power,
// testada em nativo) se pode entrar em sono profundo e por quanto tempo.
//
// Antes de dormir: arma o acelerómetro para acordar com movimento, para o CAN, desliga o modem e guarda o
// necessário. Acorda pelo relógio (antes do próximo relatório de saúde), pelo acelerómetro ou pela caixa.
// Acordar do sono profundo reinicia o programa (como um arranque).
//
// O SONO PROFUNDO ESTÁ DESLIGADO POR DEFEITO (config.h: POWER_SLEEP_ENABLED). Sem ele, só regista no monitor
// série o que faria. Ligar só depois de medir o consumo e testar os despertares na placa.

#include <stdint.h>

void power_service_begin(uint32_t nowMs);
void power_service_tick(uint32_t nowMs);
