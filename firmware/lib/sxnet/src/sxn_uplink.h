#pragma once
// SentriX — envio do histórico de posições: lê da fila, envia em lote por HTTPS e confirma o que o servidor
// resolveu. Sem efeitos fora da fila e do modem: testável em nativo com uma porta AT e um disco simulados.

#include <stddef.h>
#include <stdint.h>
#include "sxn_positions.h"
#include "sxn_https.h"

namespace sxn {

struct UplinkReport {
    SyncOutcome outcome = SyncOutcome::NOTHING_ACKED;
    NetResult net = NetResult::OK;
    int httpStatus = 0;
    uint32_t sent = 0;        // posições enviadas neste ciclo
    uint32_t acked = 0;       // posições confirmadas neste ciclo
    uint32_t batches = 0;
};

// Envia até maxBatches lotes (cada um com até MAX_BATCH posições). Pára no primeiro lote que não avance
// (erro de rede, 401, 429, 5xx ou nada confirmado). baseUrl: "https://api.exemplo.pt" (sem / no fim).
UplinkReport runPositionUplink(PositionQueue& q, ModemHttps& net, const char* baseUrl, const char* token, uint32_t maxBatches);

}  // namespace sxn
