#pragma once
// SentriX — gestão de energia: quando o dispositivo pode dormir (sono profundo) e por quanto tempo.
// Lógica sem hardware, testada em nativo.
//
// Estacionado, ESP32 + modem sempre ligados gastariam a bateria do carro em poucas semanas. A regra:
//   FICA ACORDADO se: ignição ligada; roubo declarado (exceto com a bateria do carro fraca); episódio em curso
//   (bloqueio de sinal, diagnóstico OBD); caixa aberta; menos de 3 min desde que acordou; movimento há menos
//   de 2 min; ou dados por enviar, com rede, até 10 min depois de acordar (nunca com a bateria do carro fraca).
//   SENÃO DORME até ~90 s antes do próximo relatório de saúde (para o enviar dentro do prazo prometido ao
//   servidor), entre 1 min e 6 h. Acorda antes com o acelerómetro (movimento) ou o interruptor da caixa.
//
// "Bateria do carro fraca": < 11,8 V (PROPOSTA, a calibrar). Abaixo disto o dispositivo só fica acordado o
// mínimo, para não deixar o carro sem conseguir arrancar.
//
// Cada despertar do sono profundo reinicia o programa: conta como um arranque (bootCount do relatório de
// saúde e sessão da caixa negra). É seguro (tudo continua monótono); só torna o contador maior.

#include <stdint.h>

namespace sxs {

struct PowerPolicy {
    uint32_t minAwakeMs = 180000;
    uint32_t activityHoldMs = 120000;
    uint32_t uploadMaxAwakeMs = 600000;
    uint32_t wakeLeadMs = 90000;
    uint32_t minSleepMs = 60000;
    uint32_t maxSleepMs = 6UL * 3600UL * 1000UL;
    int32_t  lowSupplyMv = 11800;
};

struct PowerInputs {
    uint32_t nowMs = 0;
    uint32_t awakeSinceMs = 0;          // quando acordou/arrancou
    int      ignition = -1;             // 1 ligada, 0 desligada, -1 desconhecida
    uint32_t lastActivityMs = 0;        // último movimento (0 = nenhum desde que acordou)
    bool     tamperOpen = false;
    bool     theftActive = false;
    bool     episodeActive = false;     // bloqueio de sinal ou sessão OBD em curso
    uint32_t pendingUploads = 0;        // eventos/posições por enviar
    bool     netAvailable = false;
    uint32_t msUntilNextReport = 3600000;
    int32_t  supplyMv = -1;             // −1 = desconhecida
};

enum class PowerReason : uint8_t {
    SLEEP, IGNITION, THEFT, EPISODE, TAMPER, BOOT_GRACE, ACTIVITY, UPLOADING, REPORT_DUE
};
const char* powerReasonStr(PowerReason r);

struct PowerDecision {
    bool sleep = false;
    uint32_t sleepMs = 0;
    PowerReason reason = PowerReason::BOOT_GRACE;
    bool lowSupply = false;
};

PowerDecision decidePower(const PowerInputs& in, const PowerPolicy& p = PowerPolicy());

}  // namespace sxs
