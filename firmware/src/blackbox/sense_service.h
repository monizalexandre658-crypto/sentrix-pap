#pragma once
// SentriX — sensores do veículo (etapa 4): tensão da alimentação (ignição, corte, porta aberta suspeita)
// e CAN só de escuta (sessão de diagnóstico sensível pela ficha OBD).
//
// Também: acelerómetro LIS3DH (MOVEMENT_DETECTED com metadata.kind = IMPACT/TILT/MOTION/TOW) e interruptor da
// caixa (TAMPER_DETECTED, sempre com alerta).
//
// Lógica em lib/sxsense (testada em nativo). Aqui: leitura do ADC, do TWAI e do I2C, eventos na caixa
// negra com o modo em vigor e se gera alerta ao dono (metadata.alert, conforme o motor de modos).
// DESLIGADO POR DEFEITO (config.h: SENSE_VOLTAGE_ENABLED / SENSE_CAN_ENABLED). AINDA NÃO TESTADO na placa.

#include <stdint.h>
#include <stdbool.h>
#include "identity.h"

void sense_service_begin(uint32_t nowMs);
void sense_service_tick(DeviceIdentity* identity, bool allowEvents, uint32_t nowMs);
// Tensão da alimentação do veículo em mV (relatório de saúde). -1 = sensor desligado ou ainda sem leitura.
int32_t sense_supply_mv();
// Ignição pela tensão: 1 ligada, 0 desligada, -1 desconhecida (sensor desligado ou sem alimentação).
int sense_ignition_state();

// ── Para a gestão de energia ──
// Último movimento sentido pelo acelerómetro (millis), 0 = nenhum.
uint32_t sense_last_activity_ms();
bool sense_tamper_open();
// Para a deteção de bloqueio: ignição, movimento contínuo e há quanto tempo o veículo está parado (ignição
// desligada e sem movimento contínuo). false = sem os dois sensores (tensão e acelerómetro) com leitura recente.
bool sense_vehicle_context(uint32_t nowMs, bool* ignitionOn, bool* moving, uint32_t* parkedForMs);
// Sessão de diagnóstico OBD em curso.
bool sense_obd_session_active();
// Antes do sono profundo: põe o acelerómetro a acordar o ESP32 quando houver movimento. Devolve a máscara de
// pinos RTC que devem acordar o ESP32 (INT1 do acelerómetro e o interruptor da caixa), 0 se nenhum.
uint64_t sense_prepare_sleep();
