#include "sync.h"
#include "config.h"
#include "event_store.h"
#include "storage.h"
#include <string.h>
#include <stdio.h>
#include <stdlib.h>

#ifndef NATIVE_TEST
#include <WiFi.h>
#include <HTTPClient.h>
#include "position_uplink.h"
#include <Preferences.h>
#include <ArduinoJson.h>
#include <esp_log.h>
static const char* TAG = "sync";
#define LOG_E(fmt, ...) ESP_LOGE(TAG, fmt, ##__VA_ARGS__)
#define LOG_W(fmt, ...) ESP_LOGW(TAG, fmt, ##__VA_ARGS__)
#define LOG_I(fmt, ...) ESP_LOGI(TAG, fmt, ##__VA_ARGS__)
#else
#include <ArduinoJson.h>
#define LOG_E(fmt, ...) fprintf(stderr, "[E/sy] " fmt "\n", ##__VA_ARGS__)
#define LOG_W(fmt, ...) fprintf(stderr, "[W/sy] " fmt "\n", ##__VA_ARGS__)
#define LOG_I(fmt, ...) fprintf(stdout, "[I/sy] " fmt "\n", ##__VA_ARGS__)
#endif

static char s_deviceToken[256] = {0};
static bool s_rateLimited = false;
// Guarda o início da pausa e não o fim: a diferença sem sinal (agora - início)
// continua correta quando millis() dá a volta (~49,7 dias). Comparar com um
// instante absoluto de fim podia deixar a sincronização parada até 49 dias.
static uint32_t s_rateLimitStartMs = 0;

#ifdef NATIVE_TEST
static bool     s_fakeNowEnabled = false;
static uint32_t s_fakeNowMs      = 0;
void sync_test_set_now_ms(uint32_t ms) { s_fakeNowEnabled = true; s_fakeNowMs = ms; }
void sync_test_clear_now_ms()          { s_fakeNowEnabled = false; }
#endif

// Returns current ms (Arduino millis() or POSIX clock_gettime)
static uint32_t now_ms() {
#ifndef NATIVE_TEST
    return (uint32_t)millis();
#else
    if (s_fakeNowEnabled) return s_fakeNowMs;
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint32_t)((ts.tv_sec * 1000ULL) + (ts.tv_nsec / 1000000ULL));
#endif
}

bool sync_init() {
    memset(s_deviceToken, 0, sizeof(s_deviceToken));
#ifndef NATIVE_TEST
    Preferences prefs;
    prefs.begin(NVS_NS_CFG, true);
    String tok = prefs.getString(NVS_KEY_TOKEN, "");
    prefs.end();
    if (tok.length() > 0) {
        strncpy(s_deviceToken, tok.c_str(), sizeof(s_deviceToken) - 1);
        LOG_I("Device token loaded from NVS (%zu chars)", strlen(s_deviceToken));
    } else {
        // Fallback to compile-time token (dev only)
        strncpy(s_deviceToken, DEV_DEVICE_TOKEN, sizeof(s_deviceToken) - 1);
        if (strlen(s_deviceToken) == 0) {
            LOG_E("No device token configured — sync will fail with 401");
        }
    }
#else
    strncpy(s_deviceToken, "test-device-token-for-native", sizeof(s_deviceToken) - 1);
#endif
    return true;
}

const char* sync_device_token() { return s_deviceToken; }

bool sync_has_connectivity() {
#ifndef NATIVE_TEST
    // Wi-Fi (prova de conceito) ou dados móveis pelo modem (produção).
    return WiFi.status() == WL_CONNECTED || position_uplink_net_available();
#else
    return false;  // native tests don't have network
#endif
}

void sync_enter_rate_limit() {
    s_rateLimited = true;
    s_rateLimitStartMs = now_ms();
}

bool sync_is_rate_limited() {
    if (!s_rateLimited) return false;
    if ((uint32_t)(now_ms() - s_rateLimitStartMs) >= SYNC_429_BACKOFF_MS) {
        s_rateLimited = false;
        return false;
    }
    return true;
}

uint32_t sync_rate_limit_remaining_ms() {
    if (!sync_is_rate_limited()) return 0;
    uint32_t elapsed = (uint32_t)(now_ms() - s_rateLimitStartMs);
    return (elapsed < SYNC_429_BACKOFF_MS) ? (SYNC_429_BACKOFF_MS - elapsed) : 0;
}

// Build ISO 8601 timestamp from epoch ms
static void ms_to_iso8601(int64_t epochMs, char* buf, size_t bufLen) {
    time_t secs = (time_t)(epochMs / 1000);
    struct tm t;
#ifdef _WIN32
    gmtime_s(&t, &secs);
#else
    gmtime_r(&secs, &t);
#endif
    snprintf(buf, bufLen, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ",
             t.tm_year + 1900, t.tm_mon + 1, t.tm_mday,
             t.tm_hour, t.tm_min, t.tm_sec,
             (int)(epochMs % 1000));
}

SyncResult sync_run(SyncStats* stats) {
    if (stats) memset(stats, 0, sizeof(SyncStats));

    if (sync_is_rate_limited()) {
        LOG_W("Sync skipped: rate limited (%u ms remaining)", sync_rate_limit_remaining_ms());
        return SyncResult::RATE_LIMITED;
    }

#ifndef NATIVE_TEST
    if (!sync_has_connectivity()) {
        LOG_W("Sync skipped: no connectivity");
        return SyncResult::NO_CONNECTIVITY;
    }
#endif

    // Collect PENDING events
    uint32_t fileSeqs[SYNC_BATCH_SIZE];
    size_t count = event_store_collect_by_state(EventState::PENDING, fileSeqs, SYNC_BATCH_SIZE);
    if (count == 0) {
        LOG_I("Sync: no PENDING events");
        return SyncResult::NO_EVENTS;
    }

    // Transition events to SYNCING
    for (size_t i = 0; i < count; ++i) {
        event_store_set_state(fileSeqs[i], EventState::SYNCING);
    }

    // Build request JSON
    JsonDocument reqDoc;
    reqDoc["protocolVersion"] = PROTOCOL_VERSION;
    JsonArray evArr = reqDoc["events"].to<JsonArray>();

    for (size_t i = 0; i < count; ++i) {
        EventRecord rec;
        char jsonBuf[EVENT_MAX_JSON_SIZE];
        if (event_store_read(fileSeqs[i], &rec, jsonBuf, sizeof(jsonBuf)) != StoreResult::OK) {
            // Unreadable — revert to PENDING
            event_store_set_state(fileSeqs[i], EventState::PENDING);
            continue;
        }
        if (rec.state == EventState::CORRUPT) {
            // Diagnose and log before deletion (Missão 1.3.3.7 Fase 3 invariant)
            LOG_W("CORRUPT event found during sync build: fileSeq=%u — logging and deleting", fileSeqs[i]);
#ifndef NATIVE_TEST
            Preferences prefs;
            prefs.begin(NVS_NS_SYS, false);
            uint32_t cnt = prefs.getUInt(NVS_KEY_CORRUPT_CNT, 0) + 1;
            prefs.putUInt(NVS_KEY_CORRUPT_CNT, cnt);
            prefs.end();
#endif
            storage_delete_event(fileSeqs[i]);
            continue;
        }

        // Parse stored JSON to extract fields the backend needs
        JsonDocument evDoc;
        if (deserializeJson(evDoc, jsonBuf)) {
            event_store_set_state(fileSeqs[i], EventState::PENDING);
            continue;
        }

        JsonObject ev = evArr.add<JsonObject>();
        ev["eventId"] = rec.eventId;
        ev["type"]    = eventTypeStr(rec.type);

        char isoTs[32];
        ms_to_iso8601(rec.deviceTimestampMs, isoTs, sizeof(isoTs));
        ev["deviceTimestamp"]  = isoTs;
        ev["sequenceNumber"]   = rec.sequenceNumber;

        if (evDoc["metadata"].is<JsonObject>()) {
            ev["metadata"] = evDoc["metadata"];
        }
    }

    if (evArr.size() == 0) {
        // All events in the batch were unreadable after being marked SYNCING.
        // Revert each one back to PENDING so they are retried next cycle.
        // Skip events already in CONFIRMED/QUARANTINE (safe — their state won't be SYNCING).
        for (size_t i = 0; i < count; ++i) {
            EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
            StoreResult r = event_store_read(fileSeqs[i], &rec, jb, sizeof(jb));
            if (r == StoreResult::OK && rec.state == EventState::SYNCING) {
                if (event_store_set_state(fileSeqs[i], EventState::PENDING) != StoreResult::OK) {
                    LOG_E("G3: failed to revert SYNCING→PENDING for fileSeq=%u", fileSeqs[i]);
                } else {
                    LOG_W("G3: reverted SYNCING→PENDING for unreadable event fileSeq=%u", fileSeqs[i]);
                }
            }
        }
        return SyncResult::NO_EVENTS;
    }

    // Fixed-size buffer: SYNC_BATCH_SIZE events × max JSON + envelope.
    // VLAs are not standard C++17 and cause stack overflow on ESP32 (8 KB stack).
    // Reservado no heap na primeira utilização e mantido (no ESP32 com PSRAM vai para a PSRAM: ~41 KB a
    // menos na RAM interna). Sem memória: os eventos voltam a PENDING pelo mesmo caminho de um erro de transporte.
    static const size_t REQ_BODY_CAP = SYNC_BATCH_SIZE * EVENT_MAX_JSON_SIZE + 512;
    static char* reqBody = nullptr;
    if (!reqBody) reqBody = (char*)malloc(REQ_BODY_CAP);
    size_t reqLen = reqBody ? serializeJson(reqDoc, reqBody, REQ_BODY_CAP) : 0;

#ifndef NATIVE_TEST
    int httpCode = -1;
    String respBody;
    if (!reqBody) {
        LOG_E("Sync: sem memoria para o pedido — classified as TIMEOUT");   // httpCode < 0
    } else if (WiFi.status() == WL_CONNECTED) {
        HTTPClient http;
        String url = String(BACKEND_BASE_URL) + SYNC_EVENTS_PATH;
        http.begin(url);
        http.addHeader("Content-Type", "application/json");
        http.addHeader("Authorization", String("Bearer ") + s_deviceToken);
        http.setTimeout(BACKEND_TIMEOUT_MS);
        httpCode = http.POST((uint8_t*)reqBody, reqLen);
        respBody = http.getString();
        http.end();
    } else {
        // Dados móveis: HTTPS pelo modem (TLS verificado). Falha de transporte → httpCode < 0 (TIMEOUT abaixo).
        static const size_t MODEM_RESP_CAP = 8192;
        static char* modemResp = nullptr;
        if (!modemResp) modemResp = (char*)malloc(MODEM_RESP_CAP);
        int st = 0;
        if (reqBody && modemResp
            && position_uplink_post(SYNC_EVENTS_PATH, reqBody, reqLen, &st, modemResp, MODEM_RESP_CAP)) {
            httpCode = st;
            respBody = modemResp;
        }
    }

    // httpCode < 0 means a transport-level error (connection refused, timeout, DNS fail, etc.)
    // These are distinct from server errors (non-2xx) and must be classified as TIMEOUT.
    if (httpCode < 0) {
        LOG_W("Sync: transport error (httpCode=%d) — classified as TIMEOUT", httpCode);
        for (size_t i = 0; i < count; ++i) {
            EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
            if (event_store_read(fileSeqs[i], &rec, jb, sizeof(jb)) == StoreResult::OK
                && rec.state == EventState::SYNCING) {
                event_store_set_state(fileSeqs[i], EventState::PENDING);
            }
        }
        return SyncResult::TIMEOUT;
    }

    if (httpCode == 429) {
        sync_enter_rate_limit();
        LOG_W("Sync: HTTP 429 — rate limited for %u ms", SYNC_429_BACKOFF_MS);
        // Revert all SYNCING back to PENDING
        for (size_t i = 0; i < count; ++i) {
            EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
            if (event_store_read(fileSeqs[i], &rec, jb, sizeof(jb)) == StoreResult::OK
                && rec.state == EventState::SYNCING) {
                event_store_set_state(fileSeqs[i], EventState::PENDING);
            }
        }
        return SyncResult::RATE_LIMITED;
    }

    if (httpCode == 401) {
        LOG_E("Sync: HTTP 401 — auth failed (check device token)");
        for (size_t i = 0; i < count; ++i) {
            EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
            if (event_store_read(fileSeqs[i], &rec, jb, sizeof(jb)) == StoreResult::OK
                && rec.state == EventState::SYNCING) {
                event_store_set_state(fileSeqs[i], EventState::PENDING);
            }
        }
        return SyncResult::AUTH_ERROR;
    }

    if (httpCode < 200 || httpCode >= 300) {
        LOG_E("Sync: HTTP %d — server error", httpCode);
        for (size_t i = 0; i < count; ++i) {
            EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
            if (event_store_read(fileSeqs[i], &rec, jb, sizeof(jb)) == StoreResult::OK
                && rec.state == EventState::SYNCING) {
                event_store_set_state(fileSeqs[i], EventState::PENDING);
            }
        }
        return SyncResult::SERVER_ERROR;
    }

    // Parse 207 response
    JsonDocument respDoc;
    if (deserializeJson(respDoc, respBody)) {
        LOG_E("Sync: response JSON parse error");
        for (size_t i = 0; i < count; ++i) {
            EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
            if (event_store_read(fileSeqs[i], &rec, jb, sizeof(jb)) == StoreResult::OK
                && rec.state == EventState::SYNCING) {
                event_store_set_state(fileSeqs[i], EventState::PENDING);
            }
        }
        return SyncResult::PARSE_ERROR;
    }

    JsonArray results = respDoc["results"].as<JsonArray>();
    if (stats) stats->lastConfirmedSequence = respDoc["lastConfirmedSequence"] | 0u;

    // Map eventId → fileSeq for fast lookup
    size_t matched = 0;
    for (JsonObject r : results) {
        const char* eventId = r["eventId"] | "";
        const char* status  = r["status"]  | "error";

        // Find matching fileSeq
        for (size_t i = 0; i < count; ++i) {
            EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
            if (event_store_read(fileSeqs[i], &rec, jb, sizeof(jb)) != StoreResult::OK) continue;
            if (strcmp(rec.eventId, eventId) != 0) continue;

            if (strcmp(status, "inserted") == 0 || strcmp(status, "duplicate") == 0) {
                event_store_set_state(fileSeqs[i], EventState::CONFIRMED);
                if (stats) stats->confirmed++;
            } else if (strcmp(status, "too_old") == 0 || strcmp(status, "invalid") == 0) {
                event_store_set_state(fileSeqs[i], EventState::QUARANTINE);
                if (stats) stats->quarantined++;
            } else {
                // error or unprocessed → back to PENDING
                event_store_set_state(fileSeqs[i], EventState::PENDING);
                if (stats) stats->requeued++;
            }
            matched++;
            break;
        }
    }

    // Any remaining SYNCING events (unmatched in response) → back to PENDING
    for (size_t i = 0; i < count; ++i) {
        EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
        if (event_store_read(fileSeqs[i], &rec, jb, sizeof(jb)) == StoreResult::OK
            && rec.state == EventState::SYNCING) {
            event_store_set_state(fileSeqs[i], EventState::PENDING);
            if (stats) stats->requeued++;
        }
    }

    if (stats) stats->sent = count;
    LOG_I("Sync complete: sent=%zu confirmed=%zu quarantined=%zu requeued=%zu",
          stats ? stats->sent : 0,
          stats ? stats->confirmed : 0,
          stats ? stats->quarantined : 0,
          stats ? stats->requeued : 0);

    // B6 fix: PARTIAL when any event remains requeued, regardless of confirmed count
    if (!stats || stats->requeued == 0) return SyncResult::OK;
    return SyncResult::PARTIAL;
#else
    // Native test: no network — revert SYNCING to PENDING
    for (size_t i = 0; i < count; ++i) {
        EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
        if (event_store_read(fileSeqs[i], &rec, jb, sizeof(jb)) == StoreResult::OK
            && rec.state == EventState::SYNCING) {
            event_store_set_state(fileSeqs[i], EventState::PENDING);
        }
    }
    LOG_I("Sync: native test — no network, %zu events reverted to PENDING", count);
    (void)reqLen;
    return SyncResult::NO_CONNECTIVITY;
#endif
}
