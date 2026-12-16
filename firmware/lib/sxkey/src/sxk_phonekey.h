#pragma once
// SentriX — telemóvel do dono como chave (lógica sem hardware, testada em nativo).
//
// Desafio-resposta por Bluetooth: o dispositivo envia um desafio novo (contador + 16 bytes aleatórios); a app
// responde com HMAC-SHA256 sobre "SXK2" | tipo | id do dispositivo | desafio | contador | contexto do telemóvel
// (posição, precisão, velocidade, se está em movimento), com uma de duas chaves:
//   PRESENCE  chave sem exigência de desbloqueio: prova só que o telemóvel do dono está perto;
//   AUTH      chave guardada no cofre do telemóvel (Android Keystore) que só pode ser usada com o ecrã
//             desbloqueado (setUnlockedDeviceRequired) e até 2 min depois de o dono se autenticar (impressão
//             digital, rosto ou código). Um telemóvel roubado e bloqueado não consegue produzir esta resposta.
// O contexto vai dentro da parte assinada: quem retransmite o sinal (relay) não o consegue alterar.
// Cada desafio vale 5 s e cada tipo só é aceite uma vez por desafio (gravar e repetir não serve).
//
// Regras (KeyMonitor), só com pelo menos um telemóvel registado. As três primeiras precisam da ignição (sensor de
// tensão); sem ela fica MOVING_WITHOUT_KEY (e PHONE_LEFT_MOVING / RELAY_SUSPECTED dentro do episódio):
//   IGNITION_WITHOUT_KEY  a ignição ligou e, até 30 s depois, não houve resposta AUTH (vale uma AUTH recebida
//                         até 60 s antes de ligar). Uma vez por ciclo de ignição. Diz se o telemóvel do dono
//                         estava presente mas bloqueado (ownerPresent).
//   PHONE_FORGOTTEN       carro parado (ignição desligada, sem movimento) há 5 min e o telemóvel do dono
//                         presente o tempo todo desde que estacionou. Uma vez por estacionamento.
//   PHONE_LEFT_MOVING     num ciclo autorizado, o carro anda e o telemóvel do dono deixou de responder há 20 s:
//                         possível roubo com violência, relay que perdeu o alcance (ou telemóvel sem bateria).
//                         Uma vez por ciclo.
//   RELAY_SUSPECTED       durante o uso do carro, o contexto assinado do telemóvel não bate com o do carro: em 2
//                         respostas seguidas a mais de max(300 m, precisões + 100 m), ou em 3 respostas seguidas o
//                         carro anda a 20 km/h ou mais (GNSS) e o telemóvel diz estar parado. O sinal está a ser
//                         retransmitido de longe. Anula a autorização do ciclo. Uma vez por ciclo.
//   MOVING_WITHOUT_KEY    sem sensor de tensão (ignição desconhecida): o carro anda (acelerómetro ou GNSS a 10 km/h
//                         ou mais) há 60 s sem prova AUTH (conta uma AUTH até 60 s antes de começar a andar). O
//                         episódio só termina após 5 min parado (semáforos não o reiniciam). Uma vez por episódio.
// O que cada evento faz (email, só histórico) decide o motor de modos: em Oficina não há alerta.
// A regra "sair e voltar" deixou de contar para a chave: com a exigência de desbloqueio já não é precisa e daria
// falsos alarmes (dono que desliga e volta a ligar o motor sem sair do carro). Fica só PHONE_FORGOTTEN.
//
// Limites (documentados):
//   - Ladrão com o telemóvel DESBLOQUEADO na mão tem a janela da chave AUTH (minutos): sobra a revogação à
//     distância, o PIN de coação e os avisos do servidor.
//   - Retransmissão do Bluetooth (relay): não é impedida, é detetada quando o carro arranca (PHONE_LEFT_MOVING se
//     o relay perde o alcance; RELAY_SUSPECTED se continua pela internet). Nos segundos antes de o carro andar,
//     com o telemóvel a poucos metros (em casa), não se distingue.
//   - Os segredos ficam também no ESP32 (sem elemento seguro): quem tiver a placa e ferramentas pode lê-los.

#include <stdint.h>
#include <stddef.h>
#include "sxk_crypto.h"

namespace sxk {

static const size_t DEVICE_ID_LEN = 16;
static const size_t NONCE_LEN = 16;
static const size_t TAG_LEN = SHA256_LEN;
static const size_t SECRET_LEN = 32;
static const uint8_t MAX_PHONES = 4;

enum class ProofKind : uint8_t { PRESENCE = 'P', AUTH = 'A' };

struct PhoneKey {
    uint8_t id = 0;                      // 1..255; 0 = vazio
    uint8_t presenceSecret[SECRET_LEN] = {};
    uint8_t authSecret[SECRET_LEN] = {};
};

// Contexto do telemóvel, assinado com a prova. Coordenadas em graus × 1e7.
struct PhoneContext {
    bool     hasLocation = false;
    int32_t  latE7 = 0, lonE7 = 0;
    uint16_t accuracyM = 0;
    uint16_t speedDms = 0;              // décimas de m/s
    bool     moving = false;            // o telemóvel sente-se em movimento (sensores do telemóvel)
};

struct Challenge {
    uint32_t counter = 0;
    uint8_t nonce[NONCE_LEN];
};

// Mensagem assinada (para a app e para os testes): 4 + 1 + 16 + 16 + 4 + 1 + 4 + 4 + 2 + 2 = 54 bytes.
//   "SXK2" | tipo | id do dispositivo | desafio | contador (BE) | flags (bit0 posição, bit1 em movimento) |
//   latE7 (BE) | lonE7 (BE) | precisão m (BE) | velocidade dm/s (BE)
static const size_t PROOF_MSG_LEN = 54;
void buildProofMessage(ProofKind kind, const uint8_t deviceId[DEVICE_ID_LEN], const Challenge& c,
                       const PhoneContext& ctx, uint8_t out[PROOF_MSG_LEN]);
void computeProof(const uint8_t secret[SECRET_LEN], ProofKind kind, const uint8_t deviceId[DEVICE_ID_LEN],
                  const Challenge& c, const PhoneContext& ctx, uint8_t tag[TAG_LEN]);

enum class VerifyResult : uint8_t { OK, NO_CHALLENGE, EXPIRED, UNKNOWN_KEY, BAD_TAG, REPLAY };
const char* verifyResultStr(VerifyResult r);

class KeyVerifier {
public:
    static const uint32_t CHALLENGE_TTL_MS = 5000;
    explicit KeyVerifier(const uint8_t deviceId[DEVICE_ID_LEN]);
    // Lista de telemóveis autorizados (vinda do servidor). Substitui a anterior; revogar = deixar de enviar.
    void setPhones(const PhoneKey* phones, uint8_t count);
    uint8_t phoneCount() const { return count_; }
    // Novo desafio com 16 bytes aleatórios (do gerador do ESP32). Invalida o anterior.
    Challenge issue(uint32_t nowMs, const uint8_t random[NONCE_LEN]);
    VerifyResult verify(uint32_t nowMs, uint8_t phoneId, ProofKind kind, const PhoneContext& ctx,
                        const uint8_t tag[TAG_LEN]);
private:
    const PhoneKey* find(uint8_t id) const;
    uint8_t deviceId_[DEVICE_ID_LEN];
    PhoneKey phones_[MAX_PHONES];
    uint8_t count_ = 0;
    bool open_ = false;
    Challenge current_;
    uint32_t issuedMs_ = 0;
    uint8_t usedKinds_ = 0;               // bit 0 PRESENCE, bit 1 AUTH
};

enum class KeyEvent : uint8_t { NONE, IGNITION_WITHOUT_KEY, PHONE_FORGOTTEN, PHONE_LEFT_MOVING, RELAY_SUSPECTED,
                                MOVING_WITHOUT_KEY };
static const int KEY_EVENT_COUNT = 6;
const char* keyEventStr(KeyEvent e);

struct KeyPolicy {
    uint32_t authBeforeIgnitionMs = 60000;
    uint32_t ignitionGraceMs = 30000;
    uint32_t presenceWindowMs = 30000;
    uint32_t forgottenAfterMs = 300000;
    uint32_t leftMovingMs = 20000;
    uint32_t relayMinDistanceM = 300;
    uint32_t relayMarginM = 100;
    uint8_t  relayDistanceSamples = 2;
    float    relayCarMinKmh = 20.0f;
    uint16_t relayPhoneStillDms = 6;     // menos de 0,6 m/s
    uint8_t  relayMotionSamples = 3;
    float    movingMinKmh = 10.0f;
    uint32_t movingNoKeyMs = 60000;
    uint32_t episodeEndStillMs = 300000;
};

// Estado do carro: ignição (1/0/-1 desconhecida), movimento contínuo (acelerómetro) e posição GNSS.
struct CarState {
    int      ignition = -1;
    bool     moving = false;
    bool     hasFix = false;
    int32_t  latE7 = 0, lonE7 = 0;
    uint16_t accuracyM = 0;
    float    speedKmh = 0;
};

// Distância aproximada (equirretangular) em metros entre duas posições em graus × 1e7.
uint32_t distanceM(int32_t lat1E7, int32_t lon1E7, int32_t lat2E7, int32_t lon2E7);

struct KeyOutput {
    KeyEvent event = KeyEvent::NONE;
    bool ownerPresent = false;            // telemóvel do dono presente (PRESENCE recente) no momento do evento
    bool cycleAuthorized = false;
};

class KeyMonitor {
public:
    explicit KeyMonitor(const KeyPolicy& p = KeyPolicy()) : p_(p) {}
    void onProof(uint32_t nowMs, ProofKind kind, const PhoneContext& ctx = PhoneContext());
    KeyOutput update(uint32_t nowMs, const CarState& car, bool enrolled);
    // Atalho sem GNSS: ignition 1/0/-1, moving do acelerómetro.
    KeyOutput update(uint32_t nowMs, int ignition, bool moving, bool enrolled) {
        CarState c; c.ignition = ignition; c.moving = moving;
        return update(nowMs, c, enrolled);
    }
private:
    bool presentRecent(uint32_t now) const;
    bool relayCheck(const CarState& car);       // avalia o contexto novo (se houver); true = relay confirmado
    void resetAll();
    KeyPolicy p_;
    bool hasPresence_ = false, hasAuth_ = false;
    uint32_t lastPresence_ = 0, lastAuth_ = 0;
    int lastIgn_ = -1;
    // ciclo de ignição
    uint32_t ignOnSince_ = 0;
    bool authorized_ = false, ignAlerted_ = false, leftAlerted_ = false;
    // estacionamento
    uint32_t parkedSince_ = 0;
    bool forgottenCandidate_ = false, forgottenAlerted_ = false;
    // relay
    PhoneContext ctx_;
    bool newCtx_ = false;
    uint8_t distStreak_ = 0, motionStreak_ = 0;
    bool relayAlerted_ = false;
    // sem ignição: episódio de movimento
    bool episode_ = false, episodeAlerted_ = false, stillRun_ = false;
    uint32_t episodeSince_ = 0, stillSince_ = 0;
};

}  // namespace sxk
