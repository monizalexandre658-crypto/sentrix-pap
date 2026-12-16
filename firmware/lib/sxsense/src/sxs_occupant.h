#pragma once
// SentriX — "Ninguém fica para trás": alguém (criança, idoso, animal) ficou dentro do carro depois de o dono sair.
// Lógica sem hardware, testada em nativo (test/test_occupant.cpp).
//
// Sensor: radar de presença de 24 GHz (tipo HLK-LD2410) no tejadilho ou junto ao retrovisor, ligado por UART.
// Sente a respiração de quem está parado: não é câmara nem microfone. Temperatura do habitáculo por I2C.
// POR CONFIRMAR na bancada: modelo exato do radar, montagem, sensibilidade e o formato das tramas (ver Ld2410Parser).
//
// Regra (OccupantMonitor::update, chamado ~1 vez por segundo):
//   DETETA (evento OCCUPANT_LEFT_BEHIND) quando, com a proteção ligada e o radar a responder:
//     - ignição desligada há >= 30 s (quem conduzia teve tempo de sair), e
//     - presença contínua há >= 15 s (falhas de até 5 s não contam: quem dorme quase não se mexe), e
//     - o dono foi-se embora: telemóvel-chave fora de alcance há >= 20 s (trigger "PHONE_AWAY");
//       sem chave do telemóvel (estado desconhecido), carro parado há >= 3 min (trigger "PARKED_TIMEOUT").
//     Com o telemóvel do dono ao pé do carro não há alerta (o dono ainda está ali).
//   REPETE (OCCUPANT_LEFT_BEHIND com repeat=true) a cada 60 s, ou logo que a temperatura suba 2 °C, para o servidor
//     acompanhar o calor. O servidor nunca abre um alerta novo com uma repetição.
//   TERMINA (OCCUPANT_CLEARED) quando o dono volta (telemóvel ao pé ou ignição ligada: reason OWNER_RETURNED),
//     quando deixa de haver presença durante 60 s (NO_PRESENCE) ou quando a proteção é desligada (DISABLED).
//     Radar sem resposta NÃO termina o episódio: perder o sensor não é prova de que o carro ficou vazio.
// Enquanto há um episódio ou uma presença a confirmar, stayAwake pede ao gestor de energia para não dormir.

#include <stdint.h>

namespace sxs {

struct OccupantPolicy {
    uint32_t armAfterIgnitionOffMs = 30000;
    uint32_t presenceConfirmMs     = 15000;
    uint32_t presenceGapMs         = 5000;
    uint32_t phoneAwayConfirmMs    = 20000;
    uint32_t noKeyFallbackMs       = 180000;
    uint32_t clearAfterNoPresenceMs = 60000;
    uint32_t repeatEveryMs         = 60000;
    float    repeatTempDeltaC      = 2.0f;
};

struct OccupantInputs {
    uint32_t nowMs = 0;
    bool     enabled = true;        // proteção ligada (vem do servidor; por omissão ligada)
    int      ignition = -1;         // 1 ligada, 0 desligada, -1 desconhecida (conta como desligada)
    int      phoneNear = -1;        // 1 telemóvel-chave ao pé, 0 fora de alcance, -1 sem chave/desconhecido
    bool     radarOk = false;       // o radar respondeu há pouco
    bool     presence = false;      // o radar sente alguém (parado ou a mexer-se)
    bool     tempValid = false;
    float    tempC = 0.0f;          // temperatura do habitáculo
};

enum class OccupantAction : uint8_t { NONE, LEFT_BEHIND, REPEAT, CLEARED };
enum class OccupantClear : uint8_t { NONE, OWNER_RETURNED, NO_PRESENCE, DISABLED };
enum class OccupantTrigger : uint8_t { NONE, PHONE_AWAY, PARKED_TIMEOUT };

const char* occupantClearStr(OccupantClear c);
const char* occupantTriggerStr(OccupantTrigger t);

struct OccupantOutput {
    OccupantAction action = OccupantAction::NONE;
    OccupantClear clear = OccupantClear::NONE;
    OccupantTrigger trigger = OccupantTrigger::NONE;
    bool tempValid = false;
    float tempC = 0.0f;
    uint32_t presenceForMs = 0;     // há quanto tempo a presença é contínua (para a metadata)
    bool stayAwake = false;
};

class OccupantMonitor {
public:
    explicit OccupantMonitor(const OccupantPolicy& p = OccupantPolicy()) : p_(p) {}
    OccupantOutput update(const OccupantInputs& in);
    bool active() const { return active_; }
    void reset();

private:
    OccupantPolicy p_;
    bool offKnown_ = false;     uint32_t offSinceMs_ = 0;
    bool awayKnown_ = false;    uint32_t awaySinceMs_ = 0;
    bool inRun_ = false;        uint32_t runStartMs_ = 0;   uint32_t lastPresenceMs_ = 0;
    bool active_ = false;       OccupantTrigger trigger_ = OccupantTrigger::NONE;
    uint32_t lastSentMs_ = 0;   bool lastTempValid_ = false; float lastTempC_ = 0.0f;
};

// ── Tramas do radar (modo normal do HLK-LD2410, 256000 baud) ──
// Cabeçalho F4 F3 F2 F1, comprimento (2 bytes, little-endian), dados, cauda F8 F7 F6 F5.
// Dados do relatório básico: 0x02 0xAA, estado (0 ninguém, 1 a mexer-se, 2 parado, 3 ambos), distância e energia
// do alvo em movimento (2+1 bytes), distância e energia do alvo parado (2+1), distância de deteção (2), 0x55 0x00.
// Segundo a documentação do fabricante: POR CONFIRMAR com o módulo real antes de ligar OCCUPANT_ENABLED.
struct RadarReport {
    uint8_t  state = 0;
    uint16_t movingCm = 0;      uint8_t movingEnergy = 0;
    uint16_t stillCm = 0;       uint8_t stillEnergy = 0;
    uint16_t detectCm = 0;
    bool presence() const { return state != 0; }
};

class Ld2410Parser {
public:
    // Dá um byte de cada vez; devolve true quando completa uma trama válida (fica em out).
    bool feed(uint8_t b, RadarReport& out);
    uint32_t badFrames() const { return bad_; }
private:
    uint8_t buf_[64];
    uint8_t len_ = 0;
    uint16_t need_ = 0;
    uint32_t bad_ = 0;
};

}  // namespace sxs
