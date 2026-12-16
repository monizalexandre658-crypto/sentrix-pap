#pragma once
// SentriX — motor de modos no dispositivo. Pergunta o modo ao servidor (POST /api/telemetry/mode) 30 s
// depois do arranque e depois a cada 5 min, guarda-o na NVS (sobrevive a reinícios sem rede) e aplica-o:
//   - relatório de saúde a cada 30 min nos modos sensíveis (ausência longa, roubo declarado);
//   - regras de alerta por modo (movimento/ignição), para os sensores da etapa 4 (mode_service_policy).
// No fim do prazo volta sozinho a PROTECTED, mesmo sem rede (hora do GNSS ou da rede móvel).
// Regras e leitura da resposta: lib/sxnet/sxn_modes (testadas em nativo). AINDA NÃO TESTADO na placa.

#include <stdint.h>
#include <sxn_modes.h>

void mode_service_begin(uint32_t nowMs);
void mode_service_tick(uint32_t nowMs);
// Regras em vigor agora (para os sensores).
sxn::ModePolicy mode_service_policy(uint32_t nowMs);
sxn::Mode mode_service_mode(uint32_t nowMs);
bool mode_service_theft_active();
