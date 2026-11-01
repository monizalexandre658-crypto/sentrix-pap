#pragma once

// ── Backend ───────────────────────────────────────────────────────────────────
// Endpoint: POST {BACKEND_BASE_URL}/api/telemetry/sync-events
// Auth:     Authorization: Bearer {DEVICE_TOKEN}
#define BACKEND_BASE_URL        "http://192.168.1.100:3000"   // TODO: update to production URL
#define SYNC_EVENTS_PATH        "/api/telemetry/sync-events"
#define BACKEND_TIMEOUT_MS      15000
#define PROTOCOL_VERSION        "1.0"

// ── Device token — provisioned at manufacturing ───────────────────────────────
// Store in NVS key "cfg/token" at provisioning time.
// This define is a fallback for development only.
#define DEV_DEVICE_TOKEN        ""  // empty = read from NVS

// ── WiFi (PoC only — production uses SIM7600G-H modem) ───────────────────────
#define WIFI_SSID               ""  // set via NVS "cfg/wifi_ssid"
#define WIFI_PASSWORD           ""  // set via NVS "cfg/wifi_pass"
#define WIFI_CONNECT_TIMEOUT_MS 20000

// ── LittleFS ──────────────────────────────────────────────────────────────────
#define LFS_MOUNT_POINT         "/lfs"
#define LFS_PARTITION_LABEL     "events"
#define LFS_EVENTS_DIR          "/lfs/ev"
#define LFS_MAX_OPEN_FILES      5
// format_if_mount_failed is ALWAYS false — see Missão 1.3.3.5 prohibition
#define LFS_FORMAT_ON_FAIL      false

// ── Event file format ─────────────────────────────────────────────────────────
// File: /lfs/ev/{seqNum:08X}.bin
// Layout: MAGIC(4) + LENGTH(4) + CRC32(4) + JSON(N) + MAGIC_END(4)
#define EVENT_MAGIC             0x534E5458u  // 'SNTX'
#define EVENT_MAGIC_END         0x454E4420u  // 'END '
#define EVENT_HEADER_SIZE       12           // MAGIC(4) + LENGTH(4) + CRC32(4)
#define EVENT_FOOTER_SIZE       4            // MAGIC_END(4)
#define EVENT_MAX_JSON_SIZE     2048         // max JSON content per event

// ── NVS namespaces and keys ───────────────────────────────────────────────────
#define NVS_NS_SYS              "sys"
#define NVS_KEY_BOOT_CNT        "boot_cnt"      // uint32: monotonic boot counter (1 write/boot)
#define NVS_KEY_GLOBAL_SEQ      "global_seq"    // uint32: monotonic event sequence (1 write/event)
// NVS_KEY_SEQ_BLOCK and NVS_KEY_SEQ_CURRENT removed in Missão 1.3.3.9 (P0-2 fix):
//   seqBlock is now derived from bootCounter (not persisted); seqCurrent is replaced
//   by global_seq which is never reset between boots, eliminating the 3-write problem.
#define NVS_KEY_MOUNT_FAILS     "mount_fails"   // uint32: LittleFS mount failures
#define NVS_KEY_DISCARD_CNT     "discard_cnt"   // uint32: events discarded by overflow
#define NVS_KEY_CORRUPT_CNT     "corrupt_cnt"   // uint32: corrupt events detected

#define NVS_NS_CFG              "cfg"
#define NVS_KEY_SERIAL          "serial"        // string: device serial number
#define NVS_KEY_TOKEN           "token"         // string: Bearer token for backend
#define NVS_KEY_WIFI_SSID       "wifi_ssid"     // string: WiFi SSID (PoC)
#define NVS_KEY_WIFI_PASS       "wifi_pass"     // string: WiFi password (PoC)

#define NVS_NS_STORAGE          "storage"
#define NVS_KEY_STORAGE_DEGRADED "degraded"     // uint8: 1 if in degraded mode

// ── Sync ──────────────────────────────────────────────────────────────────────
#define SYNC_BATCH_SIZE         20              // events per sync request (max 100)
#define SYNC_INTERVAL_MS        30000           // normal sync interval
#define SYNC_WARN_INTERVAL_MS   10000           // sync interval when storage > 70%
#define SYNC_RETRY_DELAY_MS     5000            // delay between retries
#define SYNC_MAX_RETRIES        3
#define SYNC_429_BACKOFF_MS     61000           // wait after HTTP 429 (rate limit window = 60s)

// ── Overflow thresholds ───────────────────────────────────────────────────────
// Percentages of used space triggering overflow actions.
// PENDING and SYNCING are NEVER eliminated at any level.
// Critical QUARANTINE events are NEVER auto-deleted at ANY level (P0-3 fix, Missão 1.3.3.9).
#define OVERFLOW_WARN_PCT                    70   // warning + faster sync
#define OVERFLOW_CLEAN_CONFIRMED_PCT         80   // eliminate CONFIRMED (FIFO)
#define OVERFLOW_CLEAN_QUARANTINE_PCT        90   // eliminate non-critical QUARANTINE + CONFIRMED
// OVERFLOW_CLEAN_CRITICAL_QUARANTINE_PCT (95%) removed in Missão 1.3.3.9:
//   Critical security events (TAMPER, THEFT_BUTTON, etc.) in QUARANTINE state must
//   never be automatically deleted. At 95%+ storage is handled by CLEAN_QUARANTINE
//   (non-critical only) + faster sync; at 100% by overflow_handle_critical (still
//   protects critical QUARANTINE — only CORRUPT + non-critical QUARANTINE + CONFIRMED deleted).
#define OVERFLOW_CRITICAL_PCT               100   // critical protocol

// ── Event ID ──────────────────────────────────────────────────────────────────
// Format: "{serial}-{bootCounter:08X}-{seqCurrent:08X}"
// Regex accepted by backend: /^[^\s]{1,128}$/
#define EVENT_ID_MAX_LEN        128

// ── Sequence numbering ────────────────────────────────────────────────────────
// Global sequence (NVS_KEY_GLOBAL_SEQ) is monotonically increasing across all boots.
// It replaced the seqBlock+seqCurrent+SEQ_BLOCK_SIZE scheme (Missão 1.3.3.9 P0-2 fix).
// No per-boot counter reset; no overflow block allocation needed.
