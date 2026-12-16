#pragma once
// SentriX — CAN do veículo em modo SÓ DE ESCUTA: lógica sem hardware, testada em nativo.
//
// O dispositivo nunca escreve na rede do carro (o controlador fica em "listen only": nem confirma tramas).
// Objetivo: reconhecer uma sessão de diagnóstico SENSÍVEL feita pela ficha OBD — o método de muitos roubos
// modernos (programar uma chave nova). Pedidos de diagnóstico conhecidos:
//   - 11 bits: 0x7DF (pedido funcional, a todas as centralinas) e 0x7E0–0x7E7 (pedido a uma centralina);
//   - 29 bits: 0x18DB33F1 (funcional) e 0x18DAxxF1 (a uma centralina), com o testador no endereço 0xF1.
// A trama é ISO-TP: trama única (1.º byte 0x0L, serviço no 2.º byte) ou primeira trama (0x1L, serviço no 3.º).
//
// Só contam serviços SENSÍVEIS (UDS, ISO 14229): 0x10 sessão diferente da normal (0x01), 0x11 reinício da
// centralina, 0x14 apagar avarias, 0x27 acesso de segurança, 0x28 controlo de comunicação, 0x2E escrita,
// 0x2F controlo de entradas/saídas, 0x31 rotinas, 0x34–0x37 reprogramação, 0x3D escrita em memória,
// 0x85 controlo de avarias. As leituras OBD-II (serviços 0x01–0x0A), que aparelhos de seguradoras e
// aplicações fazem a toda a hora, são ignoradas: senão haveria alarmes falsos permanentes.
//
// Sessão: começa no primeiro serviço sensível (OBD_SESSION_DETECTED, nível SENSITIVE ou, com 0x27/0x2E/0x31/
// 0x34–0x37/0x3D, HIGH_RISK); sobe para HIGH_RISK se aparecer depois um desses (novo evento); termina ao fim
// de 30 s sem pedidos sensíveis.
//
// LIMITES: muitos carros recentes têm um "gateway" que isola a ficha OBD da rede interna — nesses, o
// dispositivo só vê os pedidos se estiver ligado do lado da ficha. Carros com protocolos de diagnóstico
// próprios (não UDS) podem não ser reconhecidos. Não testado num carro.

#include <stdint.h>
#include <stddef.h>

namespace sxs {

struct CanFrame {
    uint32_t id = 0;
    bool     extended = false;
    uint8_t  dlc = 0;
    uint8_t  data[8] = {0, 0, 0, 0, 0, 0, 0, 0};
};

// Serviço do pedido de diagnóstico na trama, ou -1 se não for um pedido de diagnóstico (ou for continuação).
int diagRequestService(const CanFrame& f);
// Subfunção (2.º byte de dados do serviço), ou -1 se não houver.
int diagRequestSubfunction(const CanFrame& f);
bool isSensitiveService(int service, int subfunction);
bool isHighRiskService(int service);

enum class ObdLevel : uint8_t { NONE = 0, SENSITIVE = 1, HIGH_RISK = 2 };
enum class ObdEvent : uint8_t { NONE, STARTED, ESCALATED, ENDED };
const char* obdLevelStr(ObdLevel l);

struct ObdOutput {
    ObdEvent event = ObdEvent::NONE;
    ObdLevel level = ObdLevel::NONE;
    uint8_t  services[16] = {0};   // serviços sensíveis vistos na sessão (sem repetir)
    uint8_t  serviceCount = 0;
    uint32_t frames = 0;           // pedidos sensíveis na sessão
    uint32_t durationMs = 0;       // ENDED
};

class ObdSessionDetector {
public:
    // Uma trama recebida. Pode começar ou subir uma sessão.
    ObdOutput onFrame(uint32_t nowMs, const CanFrame& f);
    // Chamar periodicamente (≈1 s): termina a sessão ao fim de 30 s sem pedidos sensíveis.
    ObdOutput tick(uint32_t nowMs);
    bool inSession() const { return active_; }
    uint32_t ignoredReadRequests() const { return reads_; }
private:
    void addService(uint8_t s);
    ObdOutput snapshot(ObdEvent e) const;
    bool active_ = false;
    ObdLevel level_ = ObdLevel::NONE;
    uint8_t services_[16] = {0};
    uint8_t count_ = 0;
    uint32_t frames_ = 0, startMs_ = 0, lastMs_ = 0, reads_ = 0;
};

// Velocidade do barramento desconhecida: em escuta pura, experimentar outra velocidade não perturba o carro.
// Tenta 500, 250, 125 e 1000 kbit/s, 3 s cada, até receber tramas sem erros.
class BitrateProbe {
public:
    static const uint32_t WINDOW_MS = 3000;
    void begin(uint32_t nowMs) { idx_ = 0; locked_ = false; since_ = nowMs; frames_ = errors_ = 0; }
    uint32_t bitrate() const;
    bool locked() const { return locked_; }
    void onFrame() { ++frames_; }
    void onBusError() { ++errors_; }
    // true = mudar para bitrate() agora (reconfigurar o controlador).
    bool tick(uint32_t nowMs);
private:
    uint8_t idx_ = 0;
    bool locked_ = false;
    uint32_t since_ = 0, frames_ = 0, errors_ = 0;
};

// Metadados JSON do evento. {"level":"HIGH_RISK","services":["0x27","0x2E"],"frames":12,"ignition":false}
// (durationSec só no fim). Devolve o tamanho, ou 0 se não couber.
size_t buildObdMetadata(const ObdOutput& o, int ignitionState, char* out, size_t cap);

// Acrescenta ,"mode":"<mode>","alert":true|false antes do '}' final de um objeto JSON em buf.
// mode tem de ser texto seguro ([A-Z_]). false (buf intacto) se buf não acabar em '}' ou não couber.
bool appendModeAlert(char* buf, size_t cap, const char* mode, bool alert);

}  // namespace sxs
