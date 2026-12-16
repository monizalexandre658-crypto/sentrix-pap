#pragma once
#include <stdint.h>
#include "config.h"

// ── Event types (must match backend VALID_VEHICLE_EVENT_TYPES) ────────────────
// Novos tipos só no fim (antes de UNKNOWN) e o último tem de ser EVENT_TYPE_LAST (leitura dos ficheiros).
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
    JAMMING_SUSPECTED,      // bloqueio de sinal suspeito/provável (metadata.level)
    JAMMING_CLEARED,        // fim do episódio (metadata.maxLevel, durationSec)
    ACCESS_SUSPECTED,       // porta aberta suspeita (queda de tensão com a ignição desligada)
    OBD_SESSION_DETECTED,   // sessão de diagnóstico sensível pela ficha OBD (CAN só de escuta)
    // Telemóvel do dono como chave (lib/sxkey, phonekey_service)
    IGNITION_WITHOUT_KEY,   // ignição ligada sem a prova de desbloqueio do telemóvel do dono
    PHONE_FORGOTTEN,        // o telemóvel do dono ficou no carro estacionado
    PHONE_LEFT_MOVING,      // o telemóvel do dono deixou de responder com o carro em andamento
    RELAY_SUSPECTED,        // o sinal do telemóvel parece retransmitido de longe (posição ou movimento)
    MOVING_WITHOUT_KEY,     // o carro andou sem a chave (sem sensor de ignição)
    // "Ninguém fica para trás" (lib/sxsense/sxs_occupant): metadata {tempC, trigger, presenceSec, repeat} / {reason}
    OCCUPANT_LEFT_BEHIND,   // alguém ficou dentro do carro depois de o dono sair
    OCCUPANT_CLEARED,       // fim: o dono voltou, deixou de haver presença ou a proteção foi desligada
    // Imobilizador, só o arranque (lib/sxsense/sxs_immob): metadata {source: RULES|SERVER|PHONE_KEY, door}
    IMMOBILIZER_LOCKED,     // o relé bloqueou o arranque (carro parado e desligado)
    IMMOBILIZER_UNLOCKED,   // o relé libertou o arranque (servidor ou chave do telemóvel)
    UNKNOWN = 255
};

static const EventType EVENT_TYPE_LAST = EventType::IMMOBILIZER_UNLOCKED;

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
        case EventType::JAMMING_SUSPECTED:      return "JAMMING_SUSPECTED";
        case EventType::JAMMING_CLEARED:        return "JAMMING_CLEARED";
        case EventType::ACCESS_SUSPECTED:       return "ACCESS_SUSPECTED";
        case EventType::OBD_SESSION_DETECTED:   return "OBD_SESSION_DETECTED";
        case EventType::IGNITION_WITHOUT_KEY:   return "IGNITION_WITHOUT_KEY";
        case EventType::PHONE_FORGOTTEN:        return "PHONE_FORGOTTEN";
        case EventType::PHONE_LEFT_MOVING:      return "PHONE_LEFT_MOVING";
        case EventType::RELAY_SUSPECTED:        return "RELAY_SUSPECTED";
        case EventType::MOVING_WITHOUT_KEY:     return "MOVING_WITHOUT_KEY";
        case EventType::OCCUPANT_LEFT_BEHIND:   return "OCCUPANT_LEFT_BEHIND";
        case EventType::OCCUPANT_CLEARED:       return "OCCUPANT_CLEARED";
        case EventType::IMMOBILIZER_LOCKED:     return "IMMOBILIZER_LOCKED";
        case EventType::IMMOBILIZER_UNLOCKED:   return "IMMOBILIZER_UNLOCKED";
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
        case EventType::JAMMING_SUSPECTED:
        case EventType::ACCESS_SUSPECTED:
        case EventType::OBD_SESSION_DETECTED:
        case EventType::IGNITION_WITHOUT_KEY:
        case EventType::PHONE_LEFT_MOVING:
        case EventType::RELAY_SUSPECTED:
        case EventType::MOVING_WITHOUT_KEY:
            return true;
        default:
            return false;
    }
}
