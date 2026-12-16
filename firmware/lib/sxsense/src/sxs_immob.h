#pragma once
// SentriX — imobilizador: bloqueio do ARRANQUE (só o motor de arranque). Lógica sem hardware, testada em nativo
// (test/test_immob.cpp).
//
// O relé (biestável: mantém o estado sem energia) interrompe só o circuito do motor de arranque. Com o motor a
// trabalhar não faz nada: nunca desliga um carro em andamento, nem por engano nem por avaria. Sem aviso ao condutor.
//
// Regras (ImmobController::update, chamado ~1 vez por segundo):
//   BLOQUEIA (LOCK) só quando TUDO isto se verifica:
//     - o servidor pede o bloqueio (dono com o PIN, ou declaração de roubo) e esse pedido não foi anulado
//       localmente pela chave do telemóvel;
//     - não está em modo Oficina;
//     - ignição conhecida e desligada há >= 1 min (sem sensor de ignição nunca bloqueia);
//     - sem movimento no acelerómetro há >= 1 min e, com GNSS válido, velocidade < 3 km/h;
//     - e uma porta aberta (queda de tensão) DEPOIS de desligar (o condutor saiu), ou 5 min parado e desligado.
//       Carros com start-stop: o motor desliga-se no semáforo, mas ninguém abre a porta, e um semáforo não dura
//       5 min; por isso nunca fica bloqueado no meio do trânsito.
//   DESBLOQUEIA (UNLOCK) sempre que pedido, em qualquer situação (desbloquear é sempre seguro):
//     - o servidor deixou de pedir o bloqueio (reason SERVER); ou
//     - chegou uma prova de dono pela chave do telemóvel (reason PHONE_KEY), mesmo sem rede. Esse pedido do
//       servidor fica anulado (não volta a bloquear) até chegar uma versão nova.
//       Também com o relé ainda livre: o dono está no carro, por isso o pedido em vigor é anulado e sai um UNLOCK
//       para o servidor o retirar.

#include <stdint.h>
#include <stddef.h>

namespace sxs {

struct ImmobPolicy {
    uint32_t ignitionOffMs   = 60000;    // 1 min desligado
    uint32_t stillMs         = 60000;    // 1 min sem movimento
    float    maxSpeedKmh     = 3.0f;
    uint32_t noDoorFallbackMs = 300000;  // 5 min sem porta aberta
};

struct ImmobInputs {
    uint32_t nowMs = 0;
    bool     requested = false;      // o servidor pede o bloqueio
    uint32_t requestVersion = 0;     // versão do pedido (cresce a cada mudança no servidor)
    bool     workshop = false;       // modo Oficina em vigor
    int      ignition = -1;          // 1 ligada, 0 desligada, -1 desconhecida
    uint32_t lastMotionMs = 0;       // último movimento do acelerómetro (0 = nenhum)
    bool     hasSpeed = false;       // GNSS válido e recente
    float    speedKmh = 0.0f;
    bool     ownerAuth = false;      // chegou agora uma prova de dono (chave do telemóvel)
};

enum class ImmobAction : uint8_t { NONE, LOCK, UNLOCK };
enum class ImmobReason : uint8_t { NONE, RULES, SERVER, PHONE_KEY };
const char* immobReasonStr(ImmobReason r);

struct ImmobOutput {
    ImmobAction action = ImmobAction::NONE;
    ImmobReason reason = ImmobReason::NONE;
    bool doorOpened = false;     // LOCK: houve porta aberta depois de desligar
    bool arming = false;         // à espera de poder bloquear (pede ao gestor de energia para não dormir)
};

// Guardado na NVS: estado do relé e anulação local.
struct ImmobRecord {
    uint8_t  locked = 0;
    uint32_t cancelledVersion = 0;   // versão anulada pela chave do telemóvel (0 = nenhuma)
    uint32_t seenVersion = 0;        // última versão do pedido recebida (vai ao servidor como "aplicada")
};

class ImmobController {
public:
    ImmobController() = default;
    explicit ImmobController(const ImmobPolicy& p) : p_(p) {}

    // Porta aberta (ACCESS_SUSPECTED do sensor de tensão).
    void noteAccess(uint32_t nowMs);
    ImmobOutput update(const ImmobInputs& in);

    bool locked() const { return locked_; }
    uint32_t seenVersion() const { return seenVersion_; }
    ImmobRecord toRecord() const;
    void fromRecord(const ImmobRecord& r);

private:
    ImmobPolicy p_;
    bool locked_ = false;
    uint32_t cancelledVersion_ = 0;
    uint32_t seenVersion_ = 0;
    int lastIgnition_ = -1;
    uint32_t ignOffSinceMs_ = 0;
    bool ignOffKnown_ = false;
    uint32_t lastAccessMs_ = 0;
    bool hasAccess_ = false;
};

// {"immobilizer":{"lock":true,"version":3}} dentro da resposta do pedido de modo. false = campo ausente ou inválido.
bool parseImmobCommand(const char* json, size_t len, bool* lock, uint32_t* version);
// Acrescenta "immobAppliedVersion" e "immobLocked" a um objeto JSON já escrito ("{...}"). false = sem espaço.
bool appendImmobReport(char* body, size_t cap, uint32_t appliedVersion, bool locked);

}  // namespace sxs
