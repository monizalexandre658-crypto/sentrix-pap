#include "sxn_uplink.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

namespace sxn {

// Buffers do envio (~26 KB no total). Reservados no heap na primeira utilização e mantidos: no ESP32 com
// PSRAM os blocos grandes vão para a PSRAM, poupando a RAM interna (DRAM).
static const size_t BODY_CAP = MAX_BATCH * 320 + 64;   // ~300 B por posição no pior caso
static const size_t RESP_CAP = MAX_BATCH * 160 + 512;  // resultados por posição (~110 B cada)
static PositionRecord* g_batch = nullptr;
static char* g_body = nullptr;
static char* g_resp = nullptr;

static bool ensureBuffers() {
    if (!g_batch) g_batch = (PositionRecord*)malloc(sizeof(PositionRecord) * MAX_BATCH);
    if (!g_body) g_body = (char*)malloc(BODY_CAP);
    if (!g_resp) g_resp = (char*)malloc(RESP_CAP);
    return g_batch && g_body && g_resp;
}

UplinkReport runPositionUplink(PositionQueue& q, ModemHttps& net, const char* baseUrl, const char* token, uint32_t maxBatches) {
    UplinkReport rep;
    char url[220];
    if (!baseUrl || snprintf(url, sizeof(url), "%s/api/telemetry/sync", baseUrl) >= (int)sizeof(url)) {
        rep.net = NetResult::BAD_URL; rep.outcome = SyncOutcome::TRANSPORT_ERROR;
        return rep;
    }
    if (!ensureBuffers()) { rep.net = NetResult::OVERFLOW; rep.outcome = SyncOutcome::TRANSPORT_ERROR; return rep; }
    for (uint32_t b = 0; b < maxBatches; ++b) {
        const size_t n = q.peek(g_batch, MAX_BATCH);
        if (n == 0) { if (b == 0) rep.outcome = SyncOutcome::NOTHING_ACKED; break; }
        const size_t len = buildSyncBody(g_batch, n, g_body, BODY_CAP);
        if (len == 0) { rep.outcome = SyncOutcome::BAD_RESPONSE; break; }
        int status = 0;
        rep.net = net.postJson(url, token, g_body, len, &status, g_resp, RESP_CAP);
        rep.httpStatus = status;
        rep.batches++;
        rep.sent += (uint32_t)n;
        if (rep.net != NetResult::OK) { rep.outcome = SyncOutcome::TRANSPORT_ERROR; break; }
        uint32_t upto = 0;
        rep.outcome = interpretSyncResponse(status, g_resp, g_batch, n, &upto);
        if (rep.outcome != SyncOutcome::ACKED) break;
        const uint32_t before = q.ackedSeq();
        if (!q.ack(upto)) { rep.outcome = SyncOutcome::BAD_RESPONSE; break; }   // disco: volta a tentar depois
        uint32_t ackedNow = 0;
        for (size_t i = 0; i < n; ++i) if (g_batch[i].seq > before && g_batch[i].seq <= upto) ++ackedNow;
        rep.acked += ackedNow;
        if (upto < g_batch[n - 1].seq) break;   // lote só em parte: o resto vai no ciclo seguinte
    }
    return rep;
}

}  // namespace sxn
