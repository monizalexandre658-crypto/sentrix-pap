#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "persistence.h"

// Module B — Device identity and event sequence management
//
// Event ID format: "{serial}-{bootCounter:08X}-{globalSeq:08X}"
// Examples: "SX001234-0000001A-00000042"
//
// Boot counter: monotonically increasing, never reset.
// Global sequence: monotonically increasing across ALL boots — replaces seqBlock+seqCurrent.
//
// P0-2 fix: identity_init now performs ONE atomic NVS write (boot_cnt++).
//   The old design required 3 writes (boot_cnt, seq_block, seq_current), which were
//   individually atomic but not transactional. A power cut between any two writes could
//   produce a seq_block collision with the previous boot. The new design avoids this
//   by deriving seq_block from boot_cnt (not persisted separately) and loading
//   global_seq from NVS without resetting it.
//
// P0-1 fix: if identity_init() returns false, the caller MUST enter IDENTITY_DEGRADED
//   mode. setup() must NOT continue to event creation — doing so with id.globalSeq=0
//   would produce colliding event IDs.
//
// After NVS full erase: uniqueness not guaranteed if serial is reused.
//   (Documented in Missão 1.3.3.4 — acceptable, requires serial rotation.)

struct DeviceIdentity {
    char     serial[64];    // null-terminated device serial
    uint32_t bootCounter;   // NVS "sys/boot_cnt"    — ONE write per boot
    uint32_t globalSeq;     // NVS "sys/global_seq"  — ONE write per event ID
};

// Set persistence providers — must be called before identity_init() on ESP32.
// In NATIVE_TEST mode, defaults to an internal MockPersistence.
void identity_set_sys_persistence(IPersistence* sys);
void identity_set_cfg_persistence(IPersistence* cfg);

#ifdef NATIVE_TEST
// Reset to fresh default MockPersistence (call between tests for isolation).
void identity_reset_persistence();
#endif

// Initialize identity: read serial, increment boot counter (ONE atomic NVS write).
// Returns false if the NVS write fails → caller MUST enter IDENTITY_DEGRADED mode
// and must NOT attempt to create new events.
bool identity_init(DeviceIdentity* identity);

// Generate next event ID into buf (must be EVENT_ID_MAX_LEN+1 bytes).
// Persists globalSeq+1 to NVS BEFORE using globalSeq (write-before-use invariant).
// Returns false if NVS write fails — caller should discard the event.
bool identity_next_event_id(DeviceIdentity* identity, char* buf, size_t bufLen);

// Returns the current global sequence number.
uint32_t identity_current_sequence(const DeviceIdentity* identity);
