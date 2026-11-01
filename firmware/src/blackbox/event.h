#pragma once
#include <stdint.h>
#include "config.h"

// ── Event types (must match backend VALID_VEHICLE_EVENT_TYPES) ────────────────
// Source: backend/src/services/telemetry/telemetry-validation.ts
enum class EventType : uint8_t {
    GNSS_LOST = 0,
    GNSS_RECOVERED,
    MOVEMENT_DETECTED,
    IGNITION_ON,
    IGNITION_OFF,
    GEOFENCE_EXIT,
    GEOFENCE_ENTRY,
    OWNER_AUTHORIZED,
    OWNER_NOT_AUTHORIZED,
    TAMPER_DETECTED,
    POWER_LOST,
    POWER_RECOVERED,
    COMMUNICATION_LOST,
    COMMUNICATION_RECOVERED,
    BACKUP_ACTIVE,
    THEFT_BUTTON,
    TRUST_STATE_CHANGED,
    UNKNOWN = 255
};

inline const char* eventTypeStr(EventType t) {
    switch (t) {
        case EventType::GNSS_LOST:              return "GNSS_LOST";
        case EventType::GNSS_RECOVERED:         return "GNSS_RECOVERED";
        case EventType::MOVEMENT_DETECTED:      return "MOVEMENT_DETECTED";
        case EventType::IGNITION_ON:            return "IGNITION_ON";
        case EventType::IGNITION_OFF:           return "IGNITION_OFF";
        case EventType::GEOFENCE_EXIT:          return "GEOFENCE_EXIT";
        case EventType::GEOFENCE_ENTRY:         return "GEOFENCE_ENTRY";
        case EventType::OWNER_AUTHORIZED:       return "OWNER_AUTHORIZED";
        case EventType::OWNER_NOT_AUTHORIZED:   return "OWNER_NOT_AUTHORIZED";
        case EventType::TAMPER_DETECTED:        return "TAMPER_DETECTED";
        case EventType::POWER_LOST:             return "POWER_LOST";
        case EventType::POWER_RECOVERED:        return "POWER_RECOVERED";
        case EventType::COMMUNICATION_LOST:     return "COMMUNICATION_LOST";
        case EventType::COMMUNICATION_RECOVERED: return "COMMUNICATION_RECOVERED";
        case EventType::BACKUP_ACTIVE:          return "BACKUP_ACTIVE";
        case EventType::THEFT_BUTTON:           return "THEFT_BUTTON";
        case EventType::TRUST_STATE_CHANGED:    return "TRUST_STATE_CHANGED";
        default:                                return "UNKNOWN";
    }
}

// ── Event state machine ───────────────────────────────────────────────────────
enum class EventState : uint8_t {
    PENDING    = 0,  // created locally, not yet confirmed by server
    SYNCING    = 1,  // currently being sent (in-flight)
    CONFIRMED  = 2,  // server returned status: inserted or duplicate
    QUARANTINE = 3,  // server returned status: too_old or invalid (permanent rejection)
    CORRUPT    = 4   // CRC check failed on read — record integrity compromised
};

inline const char* eventStateStr(EventState s) {
    switch (s) {
        case EventState::PENDING:    return "PENDING";
        case EventState::SYNCING:    return "SYNCING";
        case EventState::CONFIRMED:  return "CONFIRMED";
        case EventState::QUARANTINE: return "QUARANTINE";
        case EventState::CORRUPT:    return "CORRUPT";
        default:                     return "UNKNOWN";
    }
}

// ── Event record ──────────────────────────────────────────────────────────────
struct EventRecord {
    char      eventId[EVENT_ID_MAX_LEN + 1];  // null-terminated
    EventType type;
    EventState state;
    uint32_t  sequenceNumber;   // global monotonic sequence
    int64_t   deviceTimestampMs;  // epoch ms (UTC)
    int64_t   createdAtMs;        // epoch ms when record was written
    uint32_t  fileSeq;            // filename index in /lfs/ev/{fileSeq:08X}.bin
    // metadata is stored in the JSON file only (not in this in-memory struct for simplicity)
};

// Maximum number of events tracked per scan pass.
// With 400 B average event size, 4096 events = ~1.6 MB of a 9 MB partition (18%).
// Arrays of this size must be declared static (16 KB in BSS, not stack) to avoid
// overflowing the ESP32's 8 KB default task stack.
#define EVENT_SCAN_MAX  4096

// ── Critical event classification ────────────────────────────────────────────
// Critical events are vehicle-security relevant. They receive extended protection
// in the overflow policy (not eliminated until OVERFLOW_PROTECT_CRITICAL_PCT).
// Non-critical events (telemetry/status) are eligible from OVERFLOW_CLEAN_QUARANTINE_PCT.
inline bool isCriticalEventType(EventType t) {
    switch (t) {
        case EventType::TAMPER_DETECTED:
        case EventType::THEFT_BUTTON:
        case EventType::GEOFENCE_EXIT:
        case EventType::OWNER_NOT_AUTHORIZED:
        case EventType::POWER_LOST:
        case EventType::COMMUNICATION_LOST:
        case EventType::TRUST_STATE_CHANGED:
            return true;
        default:
            return false;
    }
}
