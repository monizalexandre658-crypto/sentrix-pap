#pragma once
// SentriX — deteção de bloqueio de sinal no dispositivo. A cada 10 s lê a rede móvel do SIM7600
// (AT+CPSI?, AT+CSQ, AT+CEREG?/AT+CGREG?) e o estado do GNSS, e passa tudo ao detetor (lib/sxnet/sxn_jamming,
// testado em nativo, onde estão as regras e os limites).
//
// Eventos na caixa negra (seguem para o servidor quando houver rede, como os outros):
//   JAMMING_SUSPECTED  início do episódio (metadata.level = SUSPECTED ou LIKELY) e nova subida para LIKELY;
//   JAMMING_CLEARED    fim do episódio (2 min sem indicadores), com o nível máximo e a duração.
// Sem hora válida (sem GNSS nem relógio da rede) o evento não é criado: o servidor recusa eventos sem data.
// AINDA NÃO TESTADO na placa.

#include <stdint.h>
#include <stdbool.h>
#include "identity.h"

void jamming_service_begin(uint32_t nowMs);
// Chamar em cada volta do loop(); só faz algo a cada 10 s. allowEvents=false (identidade degradada): só deteta.
void jamming_service_tick(DeviceIdentity* identity, bool allowEvents, uint32_t nowMs);
// Episódio de bloqueio em curso (a gestão de energia não deixa dormir).
bool jamming_service_episode_active();
// Antes do sono profundo: guarda na memória RTC se o céu estava limpo e se o carro estava parado.
void jamming_service_prepare_sleep(uint32_t nowMs);
