#pragma once
#include "event_store.h"
#include "storage.h"
#include <stdint.h>
#include <stddef.h>

// Module E — Overflow management
//
// Thresholds (on actual LittleFS usedPercent from storage_info()):
//   <70%  → normal; no action
//   ≥70%  → warning + increase sync frequency (handled by caller)
//   ≥80%  → eliminate CONFIRMED (FIFO, oldest first)
//   ≥90%  → eliminate non-critical QUARANTINE + CONFIRMED
//   =100% → critical protocol (see overflow_handle_critical)
//
// INVARIANTS (Missão 1.3.3.9 P0-3 fix):
//   1. PENDING and SYNCING are NEVER eliminated at any level.
//   2. Critical QUARANTINE events are NEVER auto-deleted at ANY level, including 100%.
//      Critical types: TAMPER_DETECTED, THEFT_BUTTON, GEOFENCE_EXIT,
//      OWNER_NOT_AUTHORIZED, POWER_LOST, COMMUNICATION_LOST, TRUST_STATE_CHANGED,
//      JAMMING_SUSPECTED, ACCESS_SUSPECTED, OBD_SESSION_DETECTED.
//   3. If storage reaches 100% with only PENDING + critical QUARANTINE remaining,
//      new events are discarded and the discard counter is incremented in NVS.
//
// The former CLEAN_CRITICAL_QUARANTINE level (≥95%, deleting critical QUARANTINE)
// has been REMOVED. Security evidence must be preserved at all costs.

enum class OverflowLevel {
    NORMAL,            // <70%
    WARN,              // ≥70%: faster sync, no deletion yet
    CLEAN_CONFIRMED,   // ≥80%: delete CONFIRMED (FIFO)
    CLEAN_QUARANTINE,  // ≥90%: delete non-critical QUARANTINE + CONFIRMED
    CRITICAL           // =100%: critical protocol (never deletes critical QUARANTINE)
};

// Check current overflow level based on storage usage.
OverflowLevel overflow_check_level(const StorageInfo& info);

// Run the appropriate cleanup for the given level.
// Returns number of events deleted.
size_t overflow_run(OverflowLevel level);

// Critical protocol (100% full):
//   1. If connectivity, trigger immediate sync (caller must do this; pass hasSynced=true when done)
//   2. Delete all CORRUPT
//   3. Delete all non-critical QUARANTINE (critical QUARANTINE is NEVER deleted)
//   4. Delete all CONFIRMED
//   5. If still full: caller must discard new event, increment NVS discard_cnt
// Returns number of events deleted.
size_t overflow_handle_critical(bool hasSynced);

// Returns true if the partition is at 100%.
bool overflow_is_full();

// Increment NVS discard counter and log.
void overflow_discard_new_event_nvslog();
