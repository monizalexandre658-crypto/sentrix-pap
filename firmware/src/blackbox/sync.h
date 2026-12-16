#pragma once
#include "event_store.h"
#include <stdint.h>
#include <stdbool.h>

// Module F — Sync with backend
//
// Backend contract (fully confirmed):
//   POST /api/telemetry/sync-events
//   Auth: Authorization: Bearer <device_token>
//   Body: { protocolVersion, events: [{eventId, type, deviceTimestamp, sequenceNumber, metadata}] }
//   Response: HTTP 207 Multi-Status
//   Result statuses:
//     inserted   → CONFIRMED
//     duplicate  → CONFIRMED
//     too_old    → QUARANTINE
//     invalid    → QUARANTINE
//     error      → PENDING
//     unprocessed → PENDING
//
// PoC: uses WiFi. Production: SIM7600G-H modem (same HTTP interface).

enum class SyncResult {
    OK,             // all events processed (some may be QUARANTINE)
    PARTIAL,        // some events processed, others errored
    NO_EVENTS,      // nothing to sync
    NO_CONNECTIVITY,
    AUTH_ERROR,     // 401
    RATE_LIMITED,   // 429
    SERVER_ERROR,   // 5xx
    PARSE_ERROR,    // response JSON malformed
    TIMEOUT
};

struct SyncStats {
    size_t sent;
    size_t confirmed;
    size_t quarantined;
    size_t requeued;    // kept as PENDING
    uint32_t lastConfirmedSequence;
};

// Initialise sync module (reads device token from NVS).
bool sync_init();

// Perform one sync cycle: collect up to SYNC_BATCH_SIZE PENDING events,
// send to backend, update states based on per-event results.
// On return, stats is filled with the cycle's outcome.
SyncResult sync_run(SyncStats* stats);

// Token do dispositivo (lido do NVS em sync_init). Nunca escrever em registos.
const char* sync_device_token();

// Returns true if we currently have connectivity (WiFi or modem).
bool sync_has_connectivity();

// Returns true if sync is rate-limited (429 received, back-off active).
bool sync_is_rate_limited();

// How many ms remain before the rate-limit backoff expires (0 if not rate-limited).
uint32_t sync_rate_limit_remaining_ms();

// Start the 429 back-off (SYNC_429_BACKOFF_MS from now). Safe across millis() wrap.
void sync_enter_rate_limit();

#ifdef NATIVE_TEST
// Test hooks: fix the clock used by the rate-limit logic.
void sync_test_set_now_ms(uint32_t ms);
void sync_test_clear_now_ms();
#endif
