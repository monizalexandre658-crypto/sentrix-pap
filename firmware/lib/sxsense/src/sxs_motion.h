#pragma once
// SentriX — acelerómetro (LIS3DH): o que o carro está a sofrer. Lógica sem hardware, testada em nativo.
//
// Entrada: aceleração em mg (1 g = 1000 mg) nos três eixos, a ~25 Hz enquanto o dispositivo está acordado.
// Parado, o vetor mede só a gravidade (≈1000 mg); a direção dele dá a inclinação do carro.
//
// Classificação (evento MOVEMENT_DETECTED, com metadata.kind):
//   IMPACT  uma amostra com |a − g| ≥ 600 mg: pancada, porta a bater com força, vidro partido, embate.
//   TILT    a direção da gravidade mudou ≥ 4° face à referência de estacionado, durante 5 s seguidos:
//           macaco (roubo das rodas) ou o carro a ser levantado por um reboque.
//   MOTION  vibração/movimento contínuo (desvio-padrão de |a| ≥ 40 mg em janelas de 1 s, em ≥ 5 de 8 janelas
//           seguidas) com a ignição desligada: o carro a ser empurrado, rebocado ou transportado.
//   TOW     MOTION com a inclinação já fora da referência: o perfil de um reboque.
// Com a ignição ligada, movimento contínuo é "em andamento" (driving), não um evento.
//
// Cada tipo tem 2 min de espera entre eventos. A referência de estacionado é tirada depois de 30 s parado
// (e de novo ao desligar a ignição), e acompanha devagar quando o carro está quieto noutra posição. Só aceita
// uma posição que não rodou mais de 1° nesses 30 s, e nunca uma inclinação que ainda está por avisar.
//
// LIMITES: os limiares não foram medidos num carro (camiões a passar, vento forte e chuva de granizo também
// abanam o carro). Uma subida mais lenta do que ~1° em 30 s passa por assentamento e não dá aviso.
// Por isso cada tipo só gera aviso ao dono conforme o modo (motor de modos).

#include <stdint.h>
#include <stddef.h>

namespace sxs {

struct Accel { int16_t x = 0, y = 0, z = 0; };   // mg

struct MotionPolicy {
    int32_t  impactMg = 600;
    float    tiltDeg = 4.0f;
    uint32_t tiltHoldMs = 5000;
    int32_t  motionStdMg = 40;
    uint8_t  motionWindows = 8;         // janelas de 1 s observadas
    uint8_t  motionMinActive = 5;       // destas, quantas com movimento
    uint32_t settleMs = 30000;          // parado este tempo → nova referência
    float    settleDriftDeg = 1.0f;     // rodou mais do que isto enquanto "quieto" → ainda não assentou
    uint32_t cooldownMs = 120000;
    int32_t  stillStdMg = 15;           // abaixo disto a janela conta como "quieto"
};

enum class MotionKind : uint8_t { NONE, IMPACT, TILT, MOTION, TOW };
const char* motionKindStr(MotionKind k);

struct MotionOutput {
    MotionKind event = MotionKind::NONE;
    float tiltDeg = 0;          // inclinação atual face à referência (−1 se ainda não há referência)
    int32_t peakMg = 0;         // IMPACT: |a − g| da amostra
    bool driving = false;       // em andamento (ignição ligada e movimento contínuo)
    bool moving = false;        // movimento contínuo agora (com ou sem ignição)
};

class MotionMonitor {
public:
    explicit MotionMonitor(const MotionPolicy& p = MotionPolicy()) : p_(p) {}
    // Uma amostra. ignitionState: 1 ligada, 0 desligada, −1 desconhecida (tratada como desligada).
    MotionOutput update(uint32_t nowMs, const Accel& a, int ignitionState);
    bool hasReference() const { return hasRef_; }
    // Ao desligar a ignição: a próxima referência é tirada logo que estabilizar.
    // Esquece também a inclinação da viagem: parar numa rampa não é um aviso.
    void resetReference() {
        hasRef_ = false; stillSince_ = 0; stillRun_ = false;
        tiltRun_ = tiltOut_ = tiltTold_ = false;
    }
    // Último movimento (ms do relógio do dispositivo), para a gestão de energia. 0 = nunca.
    uint32_t lastActivityMs() const { return lastActivityMs_; }
private:
    bool cooled(MotionKind k, uint32_t now) const;
    void mark(MotionKind k, uint32_t now);
    MotionPolicy p_;
    // referência de estacionado (vetor unitário da gravidade)
    bool hasRef_ = false;
    float rx_ = 0, ry_ = 0, rz_ = 1;
    // janela de 1 s
    uint32_t winStart_ = 0; bool winOpen_ = false;
    double sum_ = 0, sumSq_ = 0; uint32_t n_ = 0;
    double sx_ = 0, sy_ = 0, sz_ = 0;
    uint8_t hist_ = 0;          // últimos 8 resultados (bit 1 = janela com movimento)
    uint8_t histLen_ = 0;
    bool moving_ = false;
    // quieto
    bool stillRun_ = false; uint32_t stillSince_ = 0;
    float cx_ = 0, cy_ = 0, cz_ = 1;   // direção no início do período quieto
    // inclinação
    bool tiltRun_ = false; uint32_t tiltSince_ = 0; float lastTilt_ = -1;
    // espera entre eventos
    uint32_t lastEvent_[5] = {0, 0, 0, 0, 0};
    bool fired_[5] = {false, false, false, false, false};
    uint32_t lastActivityMs_ = 0;
    bool tiltOut_ = false;      // inclinação fora da referência (já confirmada)
    bool tiltTold_ = false;     // esta inclinação já deu aviso (TILT ou TOW)
};

// ── Interruptor da caixa (abertura/arranque do dispositivo) ──
// Nível do pino: true = caixa ABERTA (interruptor normalmente fechado à massa, com pull-up). 200 ms de filtro.
enum class TamperEvent : uint8_t { NONE, OPENED, CLOSED };

class TamperMonitor {
public:
    static const uint32_t DEBOUNCE_MS = 200;
    TamperEvent update(uint32_t nowMs, bool openLevel);
    bool open() const { return state_; }
private:
    bool known_ = false, state_ = false, pending_ = false;
    uint32_t pendingSince_ = 0;
};

}  // namespace sxs
