#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "event.h"

// Module A+C — LittleFS storage initialisation and file I/O
//
// Proibição absoluta: format_if_mount_failed = false SEMPRE
// Modo degradado: NVS-only quando LittleFS indisponível

enum class StorageStatus {
    OK,
    DEGRADED,           // LittleFS unavailable; NVS-only mode active
    ERROR
};

struct StorageInfo {
    size_t totalBytes;
    size_t usedBytes;
    size_t freeBytes;
    uint8_t usedPercent;  // 0–100
};

// Initialise LittleFS storage. Creates /lfs/ev directory if needed.
// Returns StorageStatus::DEGRADED if mount fails (never formats).
StorageStatus storage_init();

// Returns current storage info (from LittleFS).
// Returns all zeros if in DEGRADED mode.
StorageInfo storage_info();

// Returns current status.
StorageStatus storage_status();

// Write a new event file. fileSeq = filename index (e.g. 0x00000001 → "00000001.bin")
// Returns true on success.
// Writes: MAGIC + LENGTH + CRC32 + JSON + MAGIC_END
// Calls close() after write — this is the only durability guarantee available.
bool storage_write_event(uint32_t fileSeq, const char* json, size_t jsonLen);

// Read event file into json buffer (null-terminated).
// Returns true if file exists and CRC is valid.
// Returns false with corrupt=true if file exists but CRC fails.
bool storage_read_event(uint32_t fileSeq, char* jsonBuf, size_t bufLen, bool* corrupt);

// Delete event file. Returns true if deleted or did not exist.
bool storage_delete_event(uint32_t fileSeq);

// Check if event file exists.
bool storage_event_exists(uint32_t fileSeq);

// Scan all event files in /lfs/ev, populate fileSeqs array.
// Returns number of files found (up to maxCount).
size_t storage_scan_events(uint32_t* fileSeqs, size_t maxCount);

// Callback-based event scan — no large array required.
// Calls cb(fileSeq, ctx) for each event file found. If cb returns false, iteration stops.
// Returns total number of events found (regardless of whether cb stopped early).
typedef bool (*storage_scan_cb_t)(uint32_t fileSeq, void* ctx);
size_t storage_for_each_event(storage_scan_cb_t cb, void* ctx);

// Build the path for a given fileSeq into buf (must be at least 32 bytes).
void storage_event_path(uint32_t fileSeq, char* buf, size_t bufLen);

// Build the .tmp path for a given fileSeq into buf (must be at least 36 bytes).
void storage_event_tmp_path(uint32_t fileSeq, char* buf, size_t bufLen);

// Atomic state update: write new content to a .tmp file, then rename over the .bin file.
// This prevents the event file from being left in a half-written state on power loss.
// LittleFS rename() is journaled — on power cut either old or new content is intact.
// Returns true on success.
bool storage_write_event_atomic(uint32_t fileSeq, const char* json, size_t jsonLen);

// Recover any .tmp files left by interrupted storage_write_event_atomic calls.
// Must be called during storage_init() before any reads or writes.
// Returns number of files recovered or cleaned.
size_t storage_recover_tmp();

// Count ALL event files on the filesystem without a scan-limit cap.
// Uses storage_for_each_event() internally (O(1) memory).
// Returns the total number of .bin event files present.
size_t storage_count_events();
