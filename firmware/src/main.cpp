#include <Arduino.h>
#include "blackbox/config.h"
#include "blackbox/persistence.h"
#include "blackbox/identity.h"
#include "blackbox/storage.h"
#include "blackbox/event_store.h"
#include "blackbox/overflow.h"
#include "blackbox/sync.h"

static DeviceIdentity g_identity;
static uint32_t g_lastSyncMs   = 0;
static bool g_storageDegraded  = false;
static bool g_identityDegraded = false;  // P0-1: set when identity_init fails

// NVS persistence providers (production implementation)
static NvsPersistence g_nvsSys(NVS_NS_SYS);
static NvsPersistence g_nvsCfg(NVS_NS_CFG);

// Heartbeat to NVS when storage is degraded (no LittleFS available)
static void heartbeat_degraded() {
#ifndef NATIVE_TEST
    Preferences prefs;
    prefs.begin(NVS_NS_SYS, false);
    uint32_t bootCnt = prefs.getUInt(NVS_KEY_BOOT_CNT, 0);
    prefs.end();
    Serial.printf("[DEGRADED] storage_degraded=true boot_cnt=%u\n", bootCnt);
#endif
}

// Determine sync interval based on storage usage
static uint32_t sync_interval_ms() {
    StorageInfo info = storage_info();
    if (info.usedPercent >= OVERFLOW_WARN_PCT) {
        return SYNC_WARN_INTERVAL_MS;
    }
    return SYNC_INTERVAL_MS;
}

void setup() {
#ifndef NATIVE_TEST
    Serial.begin(115200);
    delay(500);
    Serial.println("SentriX Black Box — starting up");
#endif

    // Module B: Identity init (boot counter + global sequence — ONE atomic NVS write)
    // P0-1 fix: register persistence providers before init; check result.
    identity_set_sys_persistence(&g_nvsSys);
    identity_set_cfg_persistence(&g_nvsCfg);

    if (!identity_init(&g_identity)) {
        // IDENTITY_DEGRADED: NVS write failed — cannot guarantee event ID uniqueness.
        // New events MUST NOT be created (seqBlock=0 would collide with boot 1 events).
        // Existing events on LittleFS can still be synced.
        g_identityDegraded = true;
#ifndef NATIVE_TEST
        Serial.println("[CRITICAL] identity_init failed — IDENTITY_DEGRADED mode active. No new events will be created.");
#endif
    }

    // Module A: Storage init
    StorageStatus storStatus = storage_init();
    g_storageDegraded = (storStatus != StorageStatus::OK);

    if (g_storageDegraded) {
        heartbeat_degraded();
    }

    // Module C+D: Event store init + recover interrupted syncs
    if (!g_storageDegraded) {
        event_store_init(&g_identity);
        size_t recovered = event_store_recover_syncing();
        if (recovered > 0) {
#ifndef NATIVE_TEST
            Serial.printf("[BOOT] Recovered %zu SYNCING→PENDING events\n", recovered);
#endif
        }
    }

    // Module F: Sync init (load device token)
    sync_init();

#ifndef NATIVE_TEST
    // WiFi setup (PoC only — production uses SIM7600G-H modem)
    Preferences prefs;
    prefs.begin(NVS_NS_CFG, true);
    String ssid = prefs.getString(NVS_KEY_WIFI_SSID, WIFI_SSID);
    String pass = prefs.getString(NVS_KEY_WIFI_PASS, WIFI_PASSWORD);
    prefs.end();

    if (ssid.length() > 0) {
        WiFi.begin(ssid.c_str(), pass.c_str());
        uint32_t wifiStart = millis();
        while (WiFi.status() != WL_CONNECTED
               && millis() - wifiStart < WIFI_CONNECT_TIMEOUT_MS) {
            delay(500);
        }
        if (WiFi.status() == WL_CONNECTED) {
            Serial.printf("[WIFI] Connected: %s\n", WiFi.localIP().toString().c_str());
        } else {
            Serial.println("[WIFI] Not connected — sync will wait for connectivity");
        }
    }

    Serial.printf("[BOOT] serial=%s boot=%u globalSeq=%u identityDegraded=%d\n",
                  g_identity.serial, g_identity.bootCounter,
                  g_identity.globalSeq, (int)g_identityDegraded);
#endif
}

void loop() {
#ifndef NATIVE_TEST
    if (g_storageDegraded) {
        heartbeat_degraded();
        delay(10000);
        return;
    }

    uint32_t now = millis();
    uint32_t interval = sync_interval_ms();

    if (now - g_lastSyncMs >= interval) {
        g_lastSyncMs = now;

        // Module E: Overflow check and cleanup before sync
        StorageInfo info = storage_info();
        OverflowLevel level = overflow_check_level(info);

        if (level == OverflowLevel::CRITICAL) {
            bool hasSynced = false;
            if (sync_has_connectivity()) {
                SyncStats stats;
                SyncResult r = sync_run(&stats);
                hasSynced = (r == SyncResult::OK || r == SyncResult::PARTIAL);
            }
            overflow_handle_critical(hasSynced);
            // P0-B: after critical cleanup, check if still full.
            // If only PENDING/critical-QUARANTINE remain, log discard via NVS.
            if (overflow_is_full()) {
                overflow_discard_new_event_nvslog();
            }
        } else if (level != OverflowLevel::NORMAL && level != OverflowLevel::WARN) {
            // CLEAN_CONFIRMED / CLEAN_QUARANTINE
            overflow_run(level);
        }

        // Module F: Sync
        if (sync_has_connectivity() && !sync_is_rate_limited()) {
            SyncStats stats;
            SyncResult result = sync_run(&stats);
            Serial.printf("[SYNC] result=%d sent=%zu confirmed=%zu quarantined=%zu requeued=%zu\n",
                          (int)result, stats.sent, stats.confirmed, stats.quarantined, stats.requeued);
        }
    }

    delay(1000);
#endif
}
