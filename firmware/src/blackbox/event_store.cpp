#include "event_store.h"
#include "config.h"
#include "crc32.h"
#include <string.h>
#include <stdio.h>

#ifndef NATIVE_TEST
#include <Preferences.h>
#include <ArduinoJson.h>
#include <esp_log.h>
static const char* TAG = "event_store";
#define LOG_E(fmt, ...) ESP_LOGE(TAG, fmt, ##__VA_ARGS__)
#define LOG_W(fmt, ...) ESP_LOGW(TAG, fmt, ##__VA_ARGS__)
#define LOG_I(fmt, ...) ESP_LOGI(TAG, fmt, ##__VA_ARGS__)
#else
#include <ArduinoJson.h>
#define LOG_E(fmt, ...) fprintf(stderr, "[E/es] " fmt "\n", ##__VA_ARGS__)
#define LOG_W(fmt, ...) fprintf(stderr, "[W/es] " fmt "\n", ##__VA_ARGS__)
#define LOG_I(fmt, ...) fprintf(stdout, "[I/es] " fmt "\n", ##__VA_ARGS__)
#endif

// NVS key for next file sequence number
#define NVS_KEY_FILE_SEQ  "file_seq"

static uint32_t s_nextFileSeq = 0;

static uint32_t load_next_file_seq() {
#ifndef NATIVE_TEST
    Preferences prefs;
    prefs.begin(NVS_NS_SYS, true);
    uint32_t seq = prefs.getUInt(NVS_KEY_FILE_SEQ, 1);
    prefs.end();
    return seq;
#else
    return s_nextFileSeq > 0 ? s_nextFileSeq : 1;
#endif
}

static bool save_next_file_seq(uint32_t seq) {
#ifndef NATIVE_TEST
    Preferences prefs;
    prefs.begin(NVS_NS_SYS, false);
    bool ok = prefs.putUInt(NVS_KEY_FILE_SEQ, seq);
    prefs.end();
    return ok;
#else
    s_nextFileSeq = seq;
    return true;
#endif
}

StoreResult event_store_init(DeviceIdentity* identity) {
    (void)identity;
    s_nextFileSeq = load_next_file_seq();
    if (s_nextFileSeq == 0) s_nextFileSeq = 1;
    LOG_I("event_store_init: next file seq = %u", s_nextFileSeq);
    return StoreResult::OK;
}

uint32_t event_store_next_file_seq() {
    return s_nextFileSeq;
}

StoreResult event_store_create(DeviceIdentity* identity,
                               const EventCreateParams* params,
                               uint32_t* fileSeqOut) {
    if (!identity || !params || !fileSeqOut) return StoreResult::INVALID_PARAM;

    // Generate event ID
    char eventId[EVENT_ID_MAX_LEN + 1];
    if (!identity_next_event_id(identity, eventId, sizeof(eventId))) {
        LOG_E("Failed to generate event ID");
        return StoreResult::NVS_ERROR;
    }

    uint32_t fileSeq = s_nextFileSeq;
    uint32_t globalSeq = identity_current_sequence(identity);

    // Build JSON
    JsonDocument doc;
    doc["eventId"]         = eventId;
    doc["type"]            = eventTypeStr(params->type);
    doc["state"]           = eventStateStr(EventState::PENDING);
    doc["sequenceNumber"]  = globalSeq;
    doc["deviceTimestamp"] = "";  // caller sets ISO string; we store ms internally
    doc["deviceTimestampMs"] = params->deviceTimestampMs;
    doc["createdAtMs"]     = params->deviceTimestampMs;  // use same as device ts for PoC
    doc["fileSeq"]         = fileSeq;

    if (params->metadataJson && strlen(params->metadataJson) > 0) {
        // Parse metadata JSON and embed it
        JsonDocument meta;
        DeserializationError err = deserializeJson(meta, params->metadataJson);
        if (!err) {
            doc["metadata"] = meta.as<JsonObject>();
        }
    }

    char jsonBuf[EVENT_MAX_JSON_SIZE];
    size_t jsonLen = serializeJson(doc, jsonBuf, sizeof(jsonBuf));
    if (jsonLen == 0 || jsonLen >= sizeof(jsonBuf)) {
        LOG_E("JSON serialisation failed for event %s", eventId);
        return StoreResult::STORAGE_ERROR;
    }

    // Reserve the seq number in NVS BEFORE writing the file.
    // If NVS fails: no file is written, seq is not consumed — caller can retry.
    // If NVS succeeds but file write fails: seq is wasted (gap in numbering) but
    // the slot can never be overwritten on next boot, eliminating silent data loss.
    s_nextFileSeq = fileSeq + 1;
    if (!save_next_file_seq(s_nextFileSeq)) {
        s_nextFileSeq = fileSeq;  // rollback in-memory so caller may retry
        LOG_E("NVS save of file_seq failed for seq %u — aborting event creation", fileSeq);
        return StoreResult::NVS_ERROR;
    }

    if (!storage_write_event(fileSeq, jsonBuf, jsonLen)) {
        // seq is already committed in NVS; the slot is intentionally left empty
        // rather than risk overwriting a future event that claims the same seq.
        LOG_E("storage_write_event failed for seq %u (seq wasted, will not be reused)", fileSeq);
        return StoreResult::STORAGE_ERROR;
    }

    *fileSeqOut = fileSeq;
    LOG_I("Event created: %s → seq %u", eventId, fileSeq);
    return StoreResult::OK;
}

StoreResult event_store_read(uint32_t fileSeq, EventRecord* record, char* jsonBuf, size_t jsonBufLen) {
    if (!record || !jsonBuf) return StoreResult::INVALID_PARAM;

    bool corrupt = false;
    if (!storage_read_event(fileSeq, jsonBuf, jsonBufLen, &corrupt)) {
        if (corrupt) {
            LOG_W("Corrupt event detected: fileSeq %u", fileSeq);
            // Record corruption in NVS
#ifndef NATIVE_TEST
            Preferences prefs;
            prefs.begin(NVS_NS_SYS, false);
            uint32_t cnt = prefs.getUInt(NVS_KEY_CORRUPT_CNT, 0) + 1;
            prefs.putUInt(NVS_KEY_CORRUPT_CNT, cnt);
            prefs.end();
#endif
            memset(record, 0, sizeof(EventRecord));
            record->fileSeq = fileSeq;
            record->state   = EventState::CORRUPT;
            return StoreResult::OK;  // "read succeeded" with CORRUPT state
        }
        return StoreResult::NOT_FOUND;
    }

    // Parse JSON
    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, jsonBuf);
    if (err) {
        LOG_E("JSON parse error for fileSeq %u: %s", fileSeq, err.c_str());
        record->state = EventState::CORRUPT;
        return StoreResult::OK;
    }

    strncpy(record->eventId, doc["eventId"] | "", sizeof(record->eventId) - 1);
    record->sequenceNumber     = doc["sequenceNumber"] | 0u;
    record->deviceTimestampMs  = doc["deviceTimestampMs"] | (int64_t)0;
    record->createdAtMs        = doc["createdAtMs"] | (int64_t)0;
    record->fileSeq            = fileSeq;

    const char* typeStr = doc["type"] | "UNKNOWN";
    record->type = EventType::UNKNOWN;
    for (uint8_t i = 0; i <= (uint8_t)EVENT_TYPE_LAST; ++i) {
        if (strcmp(typeStr, eventTypeStr((EventType)i)) == 0) {
            record->type = (EventType)i;
            break;
        }
    }

    const char* stateStr = doc["state"] | "PENDING";
    record->state = EventState::PENDING;
    if      (strcmp(stateStr, "SYNCING")    == 0) record->state = EventState::SYNCING;
    else if (strcmp(stateStr, "CONFIRMED")  == 0) record->state = EventState::CONFIRMED;
    else if (strcmp(stateStr, "QUARANTINE") == 0) record->state = EventState::QUARANTINE;
    else if (strcmp(stateStr, "CORRUPT")    == 0) record->state = EventState::CORRUPT;

    return StoreResult::OK;
}

StoreResult event_store_set_state(uint32_t fileSeq, EventState newState) {
    char jsonBuf[EVENT_MAX_JSON_SIZE];
    bool corrupt = false;

    if (!storage_read_event(fileSeq, jsonBuf, sizeof(jsonBuf), &corrupt)) {
        return corrupt ? StoreResult::STORAGE_ERROR : StoreResult::NOT_FOUND;
    }

    JsonDocument doc;
    if (deserializeJson(doc, jsonBuf)) return StoreResult::STORAGE_ERROR;

    doc["state"] = eventStateStr(newState);

    char newJson[EVENT_MAX_JSON_SIZE];
    size_t len = serializeJson(doc, newJson, sizeof(newJson));
    if (len == 0) return StoreResult::STORAGE_ERROR;

    // Atomic write: write to .tmp then rename over .bin.
    // Prevents a half-written event file if power cuts during the rewrite.
    if (!storage_write_event_atomic(fileSeq, newJson, len)) return StoreResult::STORAGE_ERROR;
    return StoreResult::OK;
}

size_t event_store_recover_syncing() {
    // static: EVENT_SCAN_MAX=4096 × 4 bytes = 16 KB; must not be on the 8 KB ESP32 stack
    static uint32_t fileSeqs[EVENT_SCAN_MAX];
    size_t count = storage_scan_events(fileSeqs, EVENT_SCAN_MAX);
    // P0-A: if scan hit the cap, events above it are invisible — log a critical warning.
    if (count == EVENT_SCAN_MAX) {
        size_t total = storage_count_events();
        if (total > EVENT_SCAN_MAX) {
            LOG_E("P0-A: recover_syncing scanned only %zu of %zu events — %zu events invisible!",
                  count, total, total - count);
        }
    }
    size_t recovered = 0;

    for (size_t i = 0; i < count; ++i) {
        EventRecord record;
        char jsonBuf[EVENT_MAX_JSON_SIZE];
        StoreResult r = event_store_read(fileSeqs[i], &record, jsonBuf, sizeof(jsonBuf));
        if (r == StoreResult::OK && record.state == EventState::SYNCING) {
            if (event_store_set_state(fileSeqs[i], EventState::PENDING) == StoreResult::OK) {
                LOG_W("Recovered SYNCING→PENDING: fileSeq %u", fileSeqs[i]);
                recovered++;
            }
        }
    }
    return recovered;
}

void event_store_count_by_state(size_t* pending, size_t* syncing,
                                 size_t* confirmed, size_t* quarantine, size_t* corrupt) {
    if (pending)    *pending    = 0;
    if (syncing)    *syncing    = 0;
    if (confirmed)  *confirmed  = 0;
    if (quarantine) *quarantine = 0;
    if (corrupt)    *corrupt    = 0;

    static uint32_t fileSeqs[EVENT_SCAN_MAX];
    size_t count = storage_scan_events(fileSeqs, EVENT_SCAN_MAX);

    for (size_t i = 0; i < count; ++i) {
        EventRecord record;
        char jsonBuf[EVENT_MAX_JSON_SIZE];
        if (event_store_read(fileSeqs[i], &record, jsonBuf, sizeof(jsonBuf)) != StoreResult::OK) continue;
        switch (record.state) {
            case EventState::PENDING:    if (pending)    (*pending)++;    break;
            case EventState::SYNCING:    if (syncing)    (*syncing)++;    break;
            case EventState::CONFIRMED:  if (confirmed)  (*confirmed)++;  break;
            case EventState::QUARANTINE: if (quarantine) (*quarantine)++; break;
            case EventState::CORRUPT:    if (corrupt)    (*corrupt)++;    break;
        }
    }
}

size_t event_store_collect_by_state(EventState state, uint32_t* fileSeqs, size_t maxCount) {
    static uint32_t allSeqs[EVENT_SCAN_MAX];
    size_t total = storage_scan_events(allSeqs, EVENT_SCAN_MAX);
    size_t found = 0;

    for (size_t i = 0; i < total && found < maxCount; ++i) {
        EventRecord record;
        char jsonBuf[EVENT_MAX_JSON_SIZE];
        if (event_store_read(allSeqs[i], &record, jsonBuf, sizeof(jsonBuf)) != StoreResult::OK) continue;
        if (record.state == state) {
            fileSeqs[found++] = allSeqs[i];
        }
    }
    return found;
}
