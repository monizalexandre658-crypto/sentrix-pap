#pragma once
#include "event.h"
#include "identity.h"
#include "storage.h"
#include <stdint.h>
#include <stdbool.h>

// Module C+D — Event store: create, read, state management
//
// State machine:
//   PENDING → SYNCING  (when picked for send)
//   SYNCING → CONFIRMED (server: inserted or duplicate)
//   SYNCING → QUARANTINE (server: too_old or invalid)
//   SYNCING → PENDING  (server: error, unprocessed, timeout, network error)
//   Any    → CORRUPT   (CRC fail on read)
//
// Invariant: an event is only CONFIRMED when server returns status inserted or duplicate.
// CORRUPT events are logged to NVS before deletion.

enum class StoreResult {
    OK,
    NVS_ERROR,          // NVS write failed
    STORAGE_ERROR,      // LittleFS write failed
    INVALID_PARAM,
    NOT_FOUND
};

struct EventCreateParams {
    EventType type;
    int64_t   deviceTimestampMs;    // epoch ms (UTC)
    const char* metadataJson;       // optional JSON object string, or nullptr
};

// Initialise event store (requires storage_init() to have been called first).
StoreResult event_store_init(DeviceIdentity* identity);

// Create and persist a new PENDING event.
// On success, fileSeq is set to the file sequence number.
StoreResult event_store_create(DeviceIdentity* identity,
                               const EventCreateParams* params,
                               uint32_t* fileSeqOut);

// Read event record from storage into record.
// Sets record.state = CORRUPT if CRC fails and logs to NVS.
StoreResult event_store_read(uint32_t fileSeq, EventRecord* record, char* jsonBuf, size_t jsonBufLen);

// Transition state for an event.
// SYNCING→PENDING is the recovery path after power loss during sync.
StoreResult event_store_set_state(uint32_t fileSeq, EventState newState);

// Recover interrupted SYNCING events to PENDING (call on boot before first sync).
// Returns number of events recovered.
size_t event_store_recover_syncing();

// Get count of events by state. Pass nullptr for states you don't need.
void event_store_count_by_state(size_t* pending, size_t* syncing,
                                 size_t* confirmed, size_t* quarantine,
                                 size_t* corrupt);

// Collect fileSeqs of events in a given state (oldest first, up to maxCount).
size_t event_store_collect_by_state(EventState state, uint32_t* fileSeqs, size_t maxCount);

// Next file sequence number for new events (persisted in NVS).
uint32_t event_store_next_file_seq();
