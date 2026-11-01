#include "overflow.h"
#include "config.h"
#include "storage.h"
#include <string.h>
#include <stdio.h>
#include <algorithm>

#ifndef NATIVE_TEST
#include <Preferences.h>
#include <esp_log.h>
static const char* TAG = "overflow";
#define LOG_E(fmt, ...) ESP_LOGE(TAG, fmt, ##__VA_ARGS__)
#define LOG_W(fmt, ...) ESP_LOGW(TAG, fmt, ##__VA_ARGS__)
#define LOG_I(fmt, ...) ESP_LOGI(TAG, fmt, ##__VA_ARGS__)
#else
#define LOG_E(fmt, ...) fprintf(stderr, "[E/ov] " fmt "\n", ##__VA_ARGS__)
#define LOG_W(fmt, ...) fprintf(stderr, "[W/ov] " fmt "\n", ##__VA_ARGS__)
#define LOG_I(fmt, ...) fprintf(stdout, "[I/ov] " fmt "\n", ##__VA_ARGS__)
#endif

OverflowLevel overflow_check_level(const StorageInfo& info) {
    if (info.usedPercent >= OVERFLOW_CRITICAL_PCT)        return OverflowLevel::CRITICAL;
    if (info.usedPercent >= OVERFLOW_CLEAN_QUARANTINE_PCT) return OverflowLevel::CLEAN_QUARANTINE;
    if (info.usedPercent >= OVERFLOW_CLEAN_CONFIRMED_PCT)  return OverflowLevel::CLEAN_CONFIRMED;
    if (info.usedPercent >= OVERFLOW_WARN_PCT)             return OverflowLevel::WARN;
    return OverflowLevel::NORMAL;
}

// Delete events of a given state (oldest = lowest fileSeq first).
// ignoreCritical=true → skip events whose type is isCriticalEventType() (P0-3 invariant).
// seqs array is static to avoid 16KB stack allocation with EVENT_SCAN_MAX=4096.
static size_t delete_by_state(EventState state, size_t maxDelete, bool ignoreCritical = false) {
    static uint32_t seqs[EVENT_SCAN_MAX];
    size_t count = event_store_collect_by_state(state, seqs, EVENT_SCAN_MAX);
    // Sort ascending (lowest fileSeq first) to guarantee FIFO deletion order.
    std::sort(seqs, seqs + count);
    size_t deleted = 0;
    for (size_t i = 0; i < count && deleted < maxDelete; ++i) {
        if (ignoreCritical) {
            EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
            if (event_store_read(seqs[i], &rec, jb, sizeof(jb)) == StoreResult::OK
                && isCriticalEventType(rec.type)) {
                LOG_I("P0-3: protecting critical %s QUARANTINE event fileSeq=%u",
                      eventTypeStr(rec.type), seqs[i]);
                continue;
            }
        }
        if (storage_delete_event(seqs[i])) {
            LOG_I("Deleted %s event fileSeq=%u", eventStateStr(state), seqs[i]);
            deleted++;
        }
    }
    return deleted;
}

size_t overflow_run(OverflowLevel level) {
    size_t deleted = 0;
    switch (level) {
        case OverflowLevel::CLEAN_QUARANTINE:
            // ≥90%: delete only non-critical QUARANTINE (critical is NEVER deleted)
            deleted += delete_by_state(EventState::QUARANTINE, SIZE_MAX, true);
            [[fallthrough]];
        case OverflowLevel::CLEAN_CONFIRMED:
            deleted += delete_by_state(EventState::CONFIRMED, SIZE_MAX);
            break;
        default:
            break;
    }
    if (deleted > 0) {
        LOG_W("Overflow cleanup: %zu events deleted (level=%d)", deleted, (int)level);
    }
    return deleted;
}

size_t overflow_handle_critical(bool hasSynced) {
    (void)hasSynced;
    size_t deleted = 0;

    // Step 1: delete CORRUPT (P1-B: CRC failure = content unreadable; deletion is correct,
    // but log explicitly so the loss is traceable even for critical event types)
    LOG_W("Critical overflow: deleting ALL CORRUPT events (CRC-failed files, content unreadable)");
    deleted += delete_by_state(EventState::CORRUPT, SIZE_MAX);
    // Step 2: delete non-critical QUARANTINE only (P0-3: critical QUARANTINE NEVER deleted)
    deleted += delete_by_state(EventState::QUARANTINE, SIZE_MAX, true);
    // Step 3: delete CONFIRMED
    deleted += delete_by_state(EventState::CONFIRMED, SIZE_MAX);

    LOG_W("Critical overflow: %zu events deleted (critical QUARANTINE preserved)", deleted);

    // If still full, only PENDING and/or critical QUARANTINE remain.
    // Caller checks overflow_is_full() and calls overflow_discard_new_event_nvslog().
    return deleted;
}

bool overflow_is_full() {
    StorageInfo info = storage_info();
    return info.usedPercent >= OVERFLOW_CRITICAL_PCT;
}

void overflow_discard_new_event_nvslog() {
#ifndef NATIVE_TEST
    Preferences prefs;
    prefs.begin(NVS_NS_SYS, false);
    uint32_t cnt = prefs.getUInt(NVS_KEY_DISCARD_CNT, 0) + 1;
    prefs.putUInt(NVS_KEY_DISCARD_CNT, cnt);
    prefs.end();
    LOG_W("Event discarded (storage full, only PENDING/critical-QUARANTINE remain); discards=%u", cnt);
#else
    LOG_W("Event discarded (storage full, only PENDING/critical-QUARANTINE remain)");
#endif
}
