#pragma once
// SentriX — tensão da alimentação do veículo (12 V): lógica sem hardware, testada em nativo.
//
// Uma só medida (divisor de resistências → entrada analógica do ESP32) dá três coisas, sem fios extra:
//   - Ignição: com o motor a trabalhar, o alternador sobe a tensão para 13,6–14,4 V; parado, uma bateria
//     saudável fica em 12,2–12,8 V. IGNITION_ON ao fim de 5 s ≥ 13,3 V; IGNITION_OFF ao fim de 30 s ≤ 13,0 V.
//   - Corte da alimentação: < 6 V durante 2 s → POWER_LOST (o dispositivo continua com a bateria de reserva);
//     ≥ 9 V durante 5 s → POWER_RECOVERED.
//   - Acesso suspeito (porta aberta): com a ignição desligada, abrir uma porta acorda os módulos e acende a luz
//     interior; a tensão desce de repente. Queda ≥ 100 mV face à referência, em ≤ 2 s, mantida 1 s
//     → ACCESS_SUSPECTED. Quedas acima de 1 V (motor de arranque, corte da bateria) não contam e obrigam a esperar
//     que a tensão estabilize. Volta a armar depois de a tensão recuperar (≤ 40 mV da referência durante 30 s).
//     É um indício, não uma prova: o próprio dono a destrancar também o provoca, e alguns carros acordam
//     módulos sozinhos. Por isso o nível de alerta depende do modo (motor de modos).
//
// LIMITES (documentados): os valores não foram calibrados num carro. Sistemas start-stop e baterias de
// lítio ou AGM podem precisar de outros limiares. O ruído do ADC do ESP32 (×6,5 pelo divisor) obriga a
// fazer a média de muitas leituras por amostra (o driver faz 64).

#include <stdint.h>
#include <stddef.h>

namespace sxs {

struct VoltagePolicy {
    int32_t  ignitionOnMv = 13300;
    uint32_t ignitionOnMs = 5000;
    int32_t  ignitionOffMv = 13000;
    uint32_t ignitionOffMs = 30000;
    int32_t  powerLostMv = 6000;
    uint32_t powerLostMs = 2000;
    int32_t  powerOkMv = 9000;
    uint32_t powerOkMs = 5000;
    int32_t  accessDropMv = 100;      // queda face à referência
    int32_t  accessMaxDropMv = 1000;  // mais do que isto não é uma porta: motor de arranque ou corte
    uint32_t accessRiseMs = 2000;     // a queda tem de ser rápida
    uint32_t accessHoldMs = 1000;     // e mantida
    int32_t  accessRearmMv = 40;
    uint32_t accessRearmMs = 30000;
    uint32_t baselineTauMs = 60000;   // referência lenta (≈ 1 min)
    uint32_t fastTauMs = 300;         // valor rápido (≈ 0,3 s), contra o ruído
    int32_t  minValidMv = 0;
    int32_t  maxValidMv = 32000;      // acima disto: leitura impossível (divisor ou ADC avariado)
};

enum class VoltageEvent : uint8_t { NONE, IGNITION_ON, IGNITION_OFF, POWER_LOST, POWER_RECOVERED, ACCESS_SUSPECTED };
const char* voltageEventStr(VoltageEvent e);

struct VoltageOutput {
    VoltageEvent event = VoltageEvent::NONE;
    int32_t fastMv = -1;          // valor filtrado atual (-1 = ainda sem leitura)
    int32_t baselineMv = -1;
    int32_t dropMv = 0;           // ACCESS_SUSPECTED: queda medida
};

class VoltageMonitor {
public:
    explicit VoltageMonitor(const VoltagePolicy& p = VoltagePolicy()) : p_(p) {}
    // Uma amostra (mV na alimentação do veículo, já com o divisor desfeito). Chamar a ~10 Hz.
    // mv fora de [minValidMv, maxValidMv] é ignorada (não muda o estado). Só um evento por chamada.
    VoltageOutput update(uint32_t nowMs, int32_t mv);
    bool hasReading() const { return has_; }
    int32_t supplyMv() const { return has_ ? (int32_t)fast_ : -1; }
    bool ignitionOn() const { return ignition_; }
    bool powered() const { return powered_; }
private:
    VoltagePolicy p_;
    bool has_ = false;
    float fast_ = 0, base_ = 0;
    uint32_t lastMs_ = 0;
    bool powered_ = true;      // até prova em contrário
    bool ignition_ = false;
    // temporizadores de condição (0 = condição não está a decorrer)
    uint32_t lowSince_ = 0, okSince_ = 0, ignOnSince_ = 0, ignOffSince_ = 0;
    bool lowRun_ = false, okRun_ = false, ignOnRun_ = false, ignOffRun_ = false;
    // acesso
    bool armed_ = true;
    bool dipRun_ = false; uint32_t dipStart_ = 0;
    bool rearmRun_ = false; uint32_t rearmSince_ = 0;
    uint32_t nearBaseMs_ = 0;    // última vez que a medida estava perto da referência
    uint32_t disarmedAt_ = 0;
};

}  // namespace sxs
