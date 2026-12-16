#pragma once
// SentriX — relatório de saúde (heartbeat) enviado ao servidor: lógica sem hardware, testada em nativo.
//
//  - Intervalo: 1 h no modo normal, 30 min nos modos sensíveis. O intervalo vai no próprio relatório
//    (reportIntervalSec): o servidor só avisa o dono depois de 2 × intervalo + 5 min sem contacto.
//  - Regra que mantém essa promessa: cada relatório declara o intervalo que o dispositivo vai cumprir até
//    ao seguinte. Passar a sensível encurta já a espera; voltar ao normal só vale depois do próximo relatório
//    (enviado ainda no intervalo curto, que foi o último declarado).
//  - Falha no envio: nova tentativa ao fim de 5 min (e não ao fim de 1 h), para o servidor não dar o
//    dispositivo como calado só por um pedido perdido. 401/403: para até ao próximo arranque.
//  - Hora: o servidor só aceita relatórios com hora a menos de 15 min da sua. Fontes: GNSS (como as posições)
//    ou o relógio da rede móvel (AT+CCLK, NITZ). Sem hora válida o relatório não é enviado.

#include <stdint.h>
#include <stddef.h>

namespace sxn {

static const uint32_t HEALTH_INTERVAL_NORMAL_SEC = 3600;
static const uint32_t HEALTH_INTERVAL_SENSITIVE_SEC = 1800;
static const uint32_t HEALTH_RETRY_MS = 5UL * 60UL * 1000UL;
static const uint32_t HEALTH_FIRST_DELAY_MS = 60UL * 1000UL;   // primeiro relatório 1 min depois do arranque

// Campos com valor negativo (ou nullptr) ficam de fora do relatório: "não sei" nunca é enviado como 0.
struct HealthSnapshot {
    int32_t supplyMv = -1;          // tensão da alimentação do veículo
    int32_t batteryMv = -1;         // bateria de reserva
    int32_t csq = -1;               // 0–31, 99 = desconhecida
    int8_t registered = -1;         // 1/0
    int8_t gnssFix = -1;            // 1/0
    int32_t gnssSatellites = -1;
    int64_t pendingEvents = -1;
    int64_t pendingPositions = -1;
    int32_t storageUsedPct = -1;
    int64_t uptimeSec = -1;
    int64_t bootCount = -1;
    const char* firmwareVersion = nullptr;
    const char* mode = nullptr;
};

// Texto aceite pelo servidor para firmwareVersion/mode: [A-Za-z0-9._+-]{1,32}.
bool isSafeHealthText(const char* s);

// Corpo JSON do POST /api/telemetry/heartbeat. 0 = não coube ou intervalo inválido.
size_t buildHeartbeatBody(const char* isoTimestamp, uint32_t reportIntervalSec, const HealthSnapshot& h,
                          char* out, size_t cap);

// "+CSQ: 18,99" → 18 (0–31 ou 99). -1 = linha inválida.
int parseCsq(const char* line);
// "+CEREG: 0,1" / "+CGREG: 2,5,..." → 1 registado (1 ou 5), 0 não registado, -1 inválida.
int parseRegistration(const char* line);
// "+CCLK: \"26/11/17,10:23:45+04\"" (hora local + fuso em quartos de hora) → ms UTC desde 1970.
// 0 = inválida, ou ano < 2025 (relógio por acertar: o modem arranca em 1980/2000/2004).
int64_t parseCclkUtcMs(const char* line);

enum class HealthSendResult : uint8_t { OK, TRANSPORT_ERROR, RATE_LIMITED, AUTH_ERROR, REJECTED, SERVER_ERROR };
HealthSendResult classifyHeartbeatStatus(bool transportOk, int httpStatus);

class HealthScheduler {
public:
    void begin(uint32_t nowMs);
    // Modo sensível (motor de modos). Encurta já a espera se o novo intervalo for menor.
    void setSensitive(bool sensitive, uint32_t nowMs);
    bool sensitive() const { return sensitive_; }
    // Intervalo a declarar no relatório que vai ser enviado agora.
    uint32_t intervalToDeclareSec() const;
    bool due(uint32_t nowMs) const;
    // Resultado do envio (o intervalo é o que foi declarado nesse relatório).
    void onResult(uint32_t nowMs, HealthSendResult r, uint32_t declaredSec);
    // Sem hora válida: tentar outra vez mais tarde (não conta como relatório enviado).
    void onNoTime(uint32_t nowMs);
    bool blocked() const { return blocked_; }
    uint32_t nextDueMs() const { return nextDueMs_; }
    uint32_t declaredSec() const { return declaredSec_; }
private:
    bool sensitive_ = false;
    bool blocked_ = false;
    bool hasSent_ = false;
    uint32_t lastOkMs_ = 0;
    uint32_t declaredSec_ = 0;      // intervalo declarado no último relatório aceite
    uint32_t nextDueMs_ = 0;
};

}  // namespace sxn
