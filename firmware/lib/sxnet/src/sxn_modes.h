#pragma once
// SentriX — motor de modos no dispositivo: regras por modo, leitura da resposta do servidor e regresso
// sozinho a PROTECTED quando o prazo acaba (mesmo sem rede). Lógica sem hardware, testada em nativo.
//
// Modos (escolhidos pelo dono na aplicação; o servidor é a referência):
//   PROTECTED     estacionado e vigiado: alerta a movimento e a ignição; relatório de saúde de hora a hora.
//   WORKSHOP      oficina: sem alertas de movimento, ignição, portas, corte de bateria nem diagnóstico OBD (é o
//                 trabalho normal de uma oficina). A zona é verificada no servidor, com as posições.
//   LONG_ABSENCE  ausência longa: como PROTECTED, mas relatório de saúde a cada 30 min.
//   Roubo declarado: sensível (30 min) em qualquer modo.
//   "Em andamento" não é um modo: é detetado pelo próprio dispositivo (etapa 4: ignição/acelerómetro).
//
// Pedido: POST /api/telemetry/mode {"appliedVersion":N} (a versão já aplicada; omitida no primeiro arranque).
// Resposta: {"mode":"WORKSHOP","version":3,"expiresAt":"2026-11-17T12:00:00.000Z"|null,"theftActive":false,...}

#include <stdint.h>
#include <stddef.h>

namespace sxn {

enum class Mode : uint8_t { PROTECTED = 0, WORKSHOP = 1, LONG_ABSENCE = 2 };
const char* modeStr(Mode m);

struct ModePolicy {
    uint32_t healthIntervalSec;   // 3600 ou 1800
    bool sensitive;               // relatório de saúde a cada 30 min
    bool alertOnMovement;         // movimento sem ignição (acelerómetro, etapa 4)
    bool alertOnIgnition;         // ignição ligada (etapa 4)
    bool alertOnAccess;           // porta aberta suspeita, pela tensão (etapa 4)
    bool alertOnPower;            // corte da alimentação do veículo (etapa 4)
    bool alertOnObd;              // sessão de diagnóstico sensível pela ficha OBD (etapa 4)
};
ModePolicy policyFor(Mode m, bool theftActive);

struct ModeCommand {
    Mode     mode = Mode::PROTECTED;
    uint32_t version = 0;
    int64_t  expiresAtMs = 0;     // 0 = sem prazo
    bool     theftActive = false;
};

// "2026-11-17T12:00:00.000Z" (ou sem milissegundos) → ms UTC. 0 = inválida.
int64_t parseIsoUtcMs(const char* s);

// Resposta do servidor. false = JSON inválido, modo desconhecido, versão inválida ou expiresAt inválido.
bool parseModeResponse(const char* body, size_t len, ModeCommand* out);

// Corpo do pedido. hasApplied=false → "{}". Devolve o tamanho, ou 0 se não couber.
size_t buildModeRequestBody(bool hasApplied, uint32_t appliedVersion, char* out, size_t cap);

// Estado guardado na NVS (para o modo sobreviver a um reinício sem rede). CRC simples contra lixo.
struct ModeRecord {
    uint8_t  magic;      // 0x5D
    uint8_t  mode;
    uint8_t  theft;
    uint8_t  reserved;
    uint32_t version;
    int64_t  expiresAtMs;
    uint32_t check;
};

class ModeState {
public:
    // Aplica o que veio do servidor. Devolve true se mudou alguma coisa.
    bool apply(const ModeCommand& c);
    // Modo em vigor agora: um prazo vencido volta a PROTECTED. Sem hora válida (utcNowMs <= 0) mantém o modo.
    Mode effective(int64_t utcNowMs) const;
    ModePolicy policy(int64_t utcNowMs) const { return policyFor(effective(utcNowMs), theft_); }
    bool hasVersion() const { return hasVersion_; }
    uint32_t version() const { return version_; }
    Mode serverMode() const { return mode_; }
    int64_t expiresAtMs() const { return expiresAtMs_; }
    bool theftActive() const { return theft_; }

    ModeRecord toRecord() const;
    bool fromRecord(const ModeRecord& r);   // false = registo inválido (fica PROTECTED, sem versão)
private:
    bool hasVersion_ = false;
    Mode mode_ = Mode::PROTECTED;
    uint32_t version_ = 0;
    int64_t expiresAtMs_ = 0;
    bool theft_ = false;
};

// Quando perguntar o modo: 30 s depois do arranque, depois a cada 5 min; falha → 1 min.
static const uint32_t MODE_POLL_FIRST_MS = 30UL * 1000UL;
static const uint32_t MODE_POLL_INTERVAL_MS = 5UL * 60UL * 1000UL;
static const uint32_t MODE_POLL_RETRY_MS = 60UL * 1000UL;

class ModePoller {
public:
    void begin(uint32_t nowMs) { nextMs_ = nowMs + MODE_POLL_FIRST_MS; blocked_ = false; }
    bool due(uint32_t nowMs) const { return !blocked_ && (int32_t)(nowMs - nextMs_) >= 0; }
    // httpStatus: 0 = falha de transporte.
    void onResult(uint32_t nowMs, bool transportOk, int httpStatus, bool parsedOk);
    bool blocked() const { return blocked_; }
    uint32_t nextMs() const { return nextMs_; }
private:
    uint32_t nextMs_ = 0;
    bool blocked_ = false;
};

}  // namespace sxn
