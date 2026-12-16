#pragma once
// SentriX — relatório de saúde enviado ao servidor (POST /api/telemetry/heartbeat).
// De hora a hora; de 30 em 30 min nos modos sensíveis (health_report_set_sensitive, para o motor de modos).
// O relatório declara o intervalo até ao próximo: o servidor avisa o dono se passar 2 × intervalo + 5 min
// sem nenhum contacto. A lógica (corpo, horário, hora do modem) está em lib/sxnet/sxn_health e é testada
// em nativo; este ficheiro só junta os dados do dispositivo e envia. AINDA NÃO TESTADO na placa.

#include <stdint.h>
#include <stdbool.h>
#include "identity.h"

void health_report_begin(uint32_t nowMs);
void health_report_tick(const DeviceIdentity* identity, uint32_t nowMs);
void health_report_set_sensitive(bool sensitive, uint32_t nowMs);
// Milissegundos até ao próximo relatório (0 se já é devido). Para a gestão de energia.
uint32_t health_report_ms_until_due(uint32_t nowMs);

// Hora UTC (ms desde 1970): GNSS (última posição boa) ou, sem ela, o relógio da rede móvel (AT+CCLK, NITZ).
// 0 = sem hora válida. Usada também pelos eventos de bloqueio de sinal.
int64_t device_utc_now_ms(uint32_t nowMs);
