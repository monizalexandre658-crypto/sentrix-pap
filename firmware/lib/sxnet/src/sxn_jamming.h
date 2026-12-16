#pragma once
// SentriX — deteção de bloqueio de sinal (jamming) no próprio dispositivo: lógica sem hardware, testada em nativo.
//
// O que o SIM7600 deixa medir (sem acesso ao ruído do recetor GNSS nem ao AGC do rádio):
//   - rede móvel (AT+CPSI?, AT+CSQ, AT+CEREG?): RSSI (potência total recebida, inclui interferência),
//     RSRP (potência da célula), RSRQ e SINR (qualidade), e se está registado;
//   - GNSS (AT+CGNSSINFO, já lido a cada segundo): se há posição boa e com quantos satélites.
//
// Assinatura física usada: um emissor de bloqueio AUMENTA a potência recebida (RSSI alto) e ESTRAGA a qualidade
// (SINR/RSRQ muito baixos). Uma garagem ou um túnel fazem o contrário: a potência desce. É o único indicador
// que separa bloqueio de simples falta de cobertura; os outros (perdas bruscas) são apenas circunstanciais.
//
// Indicadores:
//   CELL_INTERFERENCE  2 amostras seguidas com RSSI ≥ -75 dBm e (SINR ≤ -3 dB ou RSRQ ≤ -17 dB), ou sem registo
//                      com CSQ ≥ 20 (≥ -73 dBm). Mantém-se se a seguir a rede cair (o bloqueio intensificou-se),
//                      até voltar a haver registo com sinal limpo em 2 amostras.
//   CELL_ABRUPT_LOSS   perdeu o registo (2 amostras) quando a amostra anterior estava registada com bom sinal.
//   GNSS_ABRUPT_LOSS   sem posição boa há ≥ 10 s, e a última tinha ≥ 6 satélites (céu aberto, não um declínio lento).
//   GNSS_LOST_MOVING   GNSS_ABRUPT_LOSS há ≥ 3 min e a última velocidade conhecida era ≥ 20 km/h.
//   GNSS_LOST_PARKED   GNSS_ABRUPT_LOSS há ≥ 60 s com o veículo PARADO desde pelo menos 2 min antes da perda
//                      (ignição desligada e sem movimento contínuo no acelerómetro). Um carro parado não entra
//                      num túnel nem numa garagem: o céu não mudou, por isso é um bloqueador de GPS ou a antena
//                      desligada/estragada. Mantém-se até voltar a haver posição boa. Precisa dos sensores de
//                      tensão e de movimento (VehicleContext.known); sem eles fica como antes.
//   MOVED_WITHOUT_GNSS depois de GNSS_LOST_PARKED, a ignição ligou ou o veículo começou a mexer-se e passaram
//                      ≥ 60 s sem voltar a haver posição: o padrão do roubo (liga o bloqueador, depois leva o carro).
//
// Níveis:
//   LIKELY     CELL_INTERFERENCE e GNSS_ABRUPT_LOSS (os dois sistemas atingidos, com a assinatura física);
//              ou GNSS_LOST_PARKED e MOVED_WITHOUT_GNSS (bloqueador só de GPS e o carro a ser levado).
//   SUSPECTED  CELL_INTERFERENCE sozinho; ou GNSS_ABRUPT_LOSS e CELL_ABRUPT_LOSS a começar com ≤ 60 s de
//              diferença; ou GNSS_LOST_MOVING; ou GNSS_LOST_PARKED sozinho.
//              (Uma garagem subterrânea pode dar SUSPECTED; nunca LIKELY: o carro entra nela já sem ser
//              "parado antes da perda", por isso GNSS_LOST_PARKED nunca acontece aí.)
// Episódio: começa ao atingir SUSPECTED (evento JAMMING_SUSPECTED), sobe se passar a LIKELY (novo evento
// JAMMING_SUSPECTED com nível LIKELY) e termina após 2 min seguidos abaixo de SUSPECTED (JAMMING_CLEARED).
//
// Limites (documentados, não escondidos):
//   - Um bloqueador só de GPS (o mais comum) sem efeito na rede móvel, ligado com o carro EM ANDAMENTO, não se
//     distingue de um túnel longo com este hardware: fica SUSPECTED (GNSS_LOST_MOVING). Ligado com o carro
//     parado, é apanhado por GNSS_LOST_PARKED (precisa dos sensores de tensão e movimento ligados).
//   - Sono profundo: antes de dormir o dispositivo guarda na memória RTC se o céu estava limpo e se o carro
//     estava parado (SleepCarry). Ao acordar, se ainda não houve posição nesta sessão, applyWakeCarry() trata
//     o fim da tolerância de arranque do GNSS (90 s) como a "última posição boa": um bloqueador ligado enquanto
//     dormia dá GNSS_LOST_PARKED ~150 s depois de acordar (dentro dos 3 min acordado do arranque).
//     A memória RTC perde-se se a alimentação for cortada: aí a regra só volta a funcionar após uma posição.
//   - Avaria do modem: só conta quando o recetor GNSS responde e diz "sem posição" (receiverOk). Um modem que
//     não responde (erro, tempo esgotado) não é um bloqueio e não faz avançar a regra do carro parado.
//     Uma antena desligada continua a contar (o recetor responde sem posição): também é suspeito.
//   - Os limiares não foram calibrados no terreno. PRESSUPOSTO A VALIDAR NA PLACA: formato e unidades do +CPSI.
//   - Durante o bloqueio nada sai do dispositivo: os eventos ficam na caixa negra e seguem quando houver rede.
//     O aviso em tempo real é o do servidor (silêncio acima do intervalo declarado).

#include <stdint.h>
#include <stddef.h>

namespace sxn {

static const int16_t SIG_UNKNOWN = -32768;

// Uma amostra da rede móvel. Valores em décimas (dBm ×10, dB ×10); SIG_UNKNOWN = não medido.
struct CellSample {
    int8_t  registered = -1;        // 1 registado, 0 não, -1 não se sabe (o modem não respondeu)
    int16_t rssiDbm10 = SIG_UNKNOWN;
    int16_t rsrpDbm10 = SIG_UNKNOWN;
    int16_t rsrqDb10 = SIG_UNKNOWN;
    int16_t sinrDb10 = SIG_UNKNOWN;
    int16_t csq = -1;               // 0–31; -1/99 = desconhecido
};

// "+CPSI: LTE,Online,268-01,0x1A2B,12345678,123,EUTRAN-BAND3,1300,5,5,-94,-850,-545,15"
//   campos 11–14: RSRQ (dB×10), RSRP (dBm×10), RSSI (dBm×10), SINR (dB). Preenche rsrq/rsrp/rssi/sinr.
// Devolve 1 = LTE com medidas; 0 = linha +CPSI válida sem medidas LTE ("NO SERVICE", GSM, WCDMA…); -1 = inválida.
int parseCpsi(const char* line, CellSample* out);

// CSQ (0–31) → dBm×10 (-113 + 2·csq). SIG_UNKNOWN para 99 ou fora do intervalo.
int16_t csqToDbm10(int csq);

struct GnssStatus {
    bool     everGood = false;      // já houve alguma posição boa desde o arranque
    uint32_t lastGoodAgeMs = 0;     // há quanto tempo foi a última posição boa
    uint16_t lastGoodSatellites = 0;
    bool     hasSpeed = false;
    float    lastGoodSpeedKmh = 0;
    bool     receiverOk = true;     // o recetor respondeu há pouco (com ou sem posição); false = modem sem resposta
};

enum JamIndicator : uint8_t {
    JAM_CELL_INTERFERENCE = 1,
    JAM_CELL_ABRUPT_LOSS  = 2,
    JAM_GNSS_ABRUPT_LOSS  = 4,
    JAM_GNSS_LOST_MOVING  = 8,
    JAM_GNSS_LOST_PARKED  = 16,
    JAM_MOVED_WITHOUT_GNSS = 32,
};

enum class JamLevel : uint8_t { NONE = 0, SUSPECTED = 1, LIKELY = 2 };
enum class JamEvent : uint8_t { NONE, STARTED, ESCALATED, CLEARED };

const char* jamLevelStr(JamLevel l);

struct JamPolicy {
    int16_t  interfMinRssiDbm10 = -750;
    int16_t  interfMaxSinrDb10 = -30;
    int16_t  interfMaxRsrqDb10 = -170;
    int16_t  unregMinCsq = 20;
    int16_t  goodRsrpDbm10 = -1050;   // "bom sinal" antes de uma perda de registo
    int16_t  goodCsq = 10;            // sem RSRP: CSQ ≥ 10 (≥ -93 dBm)
    uint8_t  confirmSamples = 2;
    uint16_t gnssMinSatellites = 6;
    uint32_t gnssConfirmMs = 10000;
    uint32_t gnssMovingMs = 180000;
    float    movingMinKmh = 20.0f;
    uint32_t coincidenceMs = 60000;
    uint32_t clearAfterMs = 120000;
    uint32_t parkedConfirmMs = 60000;   // perda de GNSS com o carro parado: confirmada ao fim de 60 s
    uint32_t parkedLeadMs = 120000;     // parado desde ≥ 2 min antes da perda
    uint32_t movedConfirmMs = 60000;    // ignição/movimento sem GNSS durante ≥ 60 s
    uint32_t wakeAcqGraceMs = 90000;    // ao acordar: tempo dado ao GNSS para voltar a ter posição
};

// Estado do veículo pelos sensores (tensão e acelerómetro). known = os dois sensores ligados e com leitura.
struct VehicleContext {
    bool     known = false;
    bool     ignitionOn = false;
    bool     moving = false;            // movimento contínuo no acelerómetro (empurrar, rebocar, conduzir)
    uint32_t parkedForMs = 0;           // há quanto tempo está parado (ignição desligada e sem movimento contínuo)
};

struct JamOutput {
    JamEvent event = JamEvent::NONE;
    JamLevel level = JamLevel::NONE;      // nível atual
    JamLevel maxLevel = JamLevel::NONE;   // CLEARED: maior nível do episódio
    uint8_t  indicators = 0;              // indicadores ativos agora (STARTED/ESCALATED) ou vistos (CLEARED)
    uint32_t durationMs = 0;              // CLEARED: duração do episódio
};

class JamDetector {
public:
    explicit JamDetector(const JamPolicy& p = JamPolicy()) : p_(p) {}
    // Chamar a cada amostra da rede (≈10 s). nowMs = millis(), tolera a volta dos 32 bits.
    JamOutput update(uint32_t nowMs, const CellSample& cell, const GnssStatus& gnss,
                     const VehicleContext& vehicle = VehicleContext());
    JamLevel level() const { return level_; }
    bool inEpisode() const { return inEpisode_; }
    uint8_t indicators() const { return active_; }
private:
    bool isInterference(const CellSample& c) const;
    bool isGoodRegistered(const CellSample& c) const;
    JamPolicy p_;
    // rede
    uint8_t interfStreak_ = 0, cleanStreak_ = 0, lossStreak_ = 0;
    bool interfConfirmed_ = false;
    bool prevGood_ = false;
    bool lossAbrupt_ = false;
    uint32_t lossStartMs_ = 0;
    // GNSS perdido com o carro parado
    bool lostParked_ = false;
    uint32_t lostGoodAtMs_ = 0;         // hora (millis) da última posição boa antes da perda
    bool movedRun_ = false;
    uint32_t movedSinceMs_ = 0;
    // episódio
    uint8_t active_ = 0;
    JamLevel level_ = JamLevel::NONE;
    bool inEpisode_ = false;
    JamLevel episodeLevel_ = JamLevel::NONE;
    uint8_t episodeSeen_ = 0;
    uint32_t episodeStartMs_ = 0;
    bool quiet_ = false;
    uint32_t quietSinceMs_ = 0;
};

// Estado guardado antes do sono profundo (memória RTC: sobrevive ao sono, não a um corte de alimentação).
static const uint32_t SLEEP_CARRY_MAGIC = 0x5358434Bu;   // "SXCK"
struct SleepCarry {
    uint32_t magic = 0;
    bool     skyGood = false;       // havia posição boa (céu limpo) ao adormecer
    uint16_t satellites = 0;
    bool     parked = false;        // parado ao adormecer
    uint32_t parkedForMs = 0;       // há quanto tempo estava parado ao adormecer
};

// O que guardar antes de dormir. gnssGoodAgeMs < 0 = sem posição nesta sessão. sessionParkedWhole = parado
// durante toda a sessão acordada (então o céu de antes continua válido mesmo sem posição nova).
SleepCarry makeSleepCarry(const SleepCarry& previous, int32_t gnssGoodAgeMs, uint16_t satellites,
                          const VehicleContext& v, uint32_t sessionMs, const JamPolicy& p = JamPolicy());

// Ao acordar, sem posição ainda nesta sessão: usa o céu de antes de dormir. Devolve true se aplicou.
bool applyWakeCarry(const SleepCarry& c, uint32_t sinceWakeMs, GnssStatus* g, VehicleContext* v,
                    const JamPolicy& p = JamPolicy());

// Metadados JSON dos eventos. STARTED/ESCALATED:
//   {"level":"LIKELY","indicators":["CELL_INTERFERENCE",…],"rssiDbm":-54.5,"rsrpDbm":-85,"rsrqDb":-19.5,
//    "sinrDb":-8,"csq":25,"registered":true,"gnssLastSats":9,"gnssLostSec":42}
// CLEARED: {"maxLevel":"LIKELY","indicators":[…],"durationSec":310}
// Campos desconhecidos ficam de fora. Devolve o tamanho escrito, ou 0 se não couber.
size_t buildJamMetadata(const JamOutput& o, const CellSample& cell, const GnssStatus& gnss, char* out, size_t cap);

}  // namespace sxn
