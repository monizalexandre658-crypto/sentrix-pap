#include "storage.h"
#include "config.h"
#include "crc32.h"
#include <string.h>
#include <stdio.h>

#ifndef NATIVE_TEST
#include <LittleFS.h>
#include <Preferences.h>
#include <esp_log.h>
static const char* TAG = "storage";
#define LOG_E(fmt, ...) ESP_LOGE(TAG, fmt, ##__VA_ARGS__)
#define LOG_W(fmt, ...) ESP_LOGW(TAG, fmt, ##__VA_ARGS__)
#define LOG_I(fmt, ...) ESP_LOGI(TAG, fmt, ##__VA_ARGS__)
#else
#include <stdlib.h>
#include <errno.h>
#include <sys/stat.h>
#include <direct.h>
#include <dirent.h>
#include <windows.h>
#undef ERROR
#define LOG_E(fmt, ...) fprintf(stderr, "[E] " fmt "\n", ##__VA_ARGS__)
#define LOG_W(fmt, ...) fprintf(stderr, "[W] " fmt "\n", ##__VA_ARGS__)
#define LOG_I(fmt, ...) fprintf(stdout, "[I] " fmt "\n", ##__VA_ARGS__)
#undef  LFS_EVENTS_DIR
#define LFS_EVENTS_DIR "./test_lfs/ev"
#endif

static StorageStatus s_status = StorageStatus::ERROR;

// Forward declarations for internal helpers
static bool storage_write_to_path(const char* path, const char* json, size_t jsonLen);
static bool storage_read_from_path(const char* path, char* jsonBuf, size_t bufLen, bool* corrupt);

// ── Path builders ─────────────────────────────────────────────────────────────

void storage_event_path(uint32_t fileSeq, char* buf, size_t bufLen) {
    snprintf(buf, bufLen, "%s/%08X.bin", LFS_EVENTS_DIR, fileSeq);
}

void storage_event_tmp_path(uint32_t fileSeq, char* buf, size_t bufLen) {
    snprintf(buf, bufLen, "%s/%08X.tmp", LFS_EVENTS_DIR, fileSeq);
}

// ── Initialisation ────────────────────────────────────────────────────────────

StorageStatus storage_init() {
#ifndef NATIVE_TEST
    if (!LittleFS.begin(LFS_FORMAT_ON_FAIL, LFS_MOUNT_POINT, LFS_MAX_OPEN_FILES, LFS_PARTITION_LABEL)) {
        LOG_E("LittleFS mount failed — entering DEGRADED mode");
        Preferences prefs;
        prefs.begin(NVS_NS_SYS, false);
        uint32_t fails = prefs.getUInt(NVS_KEY_MOUNT_FAILS, 0) + 1;
        prefs.putUInt(NVS_KEY_MOUNT_FAILS, fails);
        prefs.putUChar(NVS_KEY_STORAGE_DEGRADED, 1);
        prefs.end();
        s_status = StorageStatus::DEGRADED;
        return s_status;
    }
    if (!LittleFS.exists(LFS_EVENTS_DIR)) {
        LittleFS.mkdir(LFS_EVENTS_DIR);
    }
    LOG_I("LittleFS mounted OK");
    s_status = StorageStatus::OK;
#else
    _mkdir("./test_lfs");
    _mkdir("./test_lfs/ev");
    s_status = StorageStatus::OK;
#endif
    storage_recover_tmp();
    return s_status;
}

StorageInfo storage_info() {
    StorageInfo info = {};
    if (s_status != StorageStatus::OK) return info;
#ifndef NATIVE_TEST
    info.totalBytes  = LittleFS.totalBytes();
    info.usedBytes   = LittleFS.usedBytes();
    info.freeBytes   = info.totalBytes - info.usedBytes;
    info.usedPercent = (info.totalBytes > 0)
        ? (uint8_t)((info.usedBytes * 100ULL) / info.totalBytes) : 0;
#else
    info.totalBytes  = 1024 * 1024;
    info.usedBytes   = 0;
    info.freeBytes   = info.totalBytes;
    info.usedPercent = 0;
#endif
    return info;
}

StorageStatus storage_status() { return s_status; }

// ── Write ─────────────────────────────────────────────────────────────────────

bool storage_write_event(uint32_t fileSeq, const char* json, size_t jsonLen) {
    if (s_status != StorageStatus::OK) return false;
    char path[72];
    storage_event_path(fileSeq, path, sizeof(path));
    return storage_write_to_path(path, json, jsonLen);
}

bool storage_write_event_atomic(uint32_t fileSeq, const char* json, size_t jsonLen) {
    if (s_status != StorageStatus::OK) return false;

    char tmpPath[72], binPath[72];
    storage_event_tmp_path(fileSeq, tmpPath, sizeof(tmpPath));
    storage_event_path(fileSeq, binPath, sizeof(binPath));

    // Write to .tmp; do not touch .bin yet
    if (!storage_write_to_path(tmpPath, json, jsonLen)) return false;

    // Rename .tmp → .bin atomically (LittleFS journals this operation)
#ifndef NATIVE_TEST
    if (!LittleFS.rename(tmpPath, binPath)) {
        LittleFS.remove(tmpPath);
        return false;
    }
#else
    if (!MoveFileExA(tmpPath, binPath, MOVEFILE_REPLACE_EXISTING)) {
        remove(tmpPath);
        return false;
    }
#endif
    return true;
}

// ── Read ──────────────────────────────────────────────────────────────────────

bool storage_read_event(uint32_t fileSeq, char* jsonBuf, size_t bufLen, bool* corrupt) {
    if (corrupt) *corrupt = false;
    if (s_status != StorageStatus::OK) return false;
    char path[72];
    storage_event_path(fileSeq, path, sizeof(path));
    return storage_read_from_path(path, jsonBuf, bufLen, corrupt);
}

// ── Delete / exists ───────────────────────────────────────────────────────────

bool storage_delete_event(uint32_t fileSeq) {
    if (s_status != StorageStatus::OK) return true;
    char path[72];
    storage_event_path(fileSeq, path, sizeof(path));
#ifndef NATIVE_TEST
    if (!LittleFS.exists(path)) return true;
    return LittleFS.remove(path);
#else
    return remove(path) == 0 || errno == ENOENT;
#endif
}

bool storage_event_exists(uint32_t fileSeq) {
    if (s_status != StorageStatus::OK) return false;
    char path[72];
    storage_event_path(fileSeq, path, sizeof(path));
#ifndef NATIVE_TEST
    return LittleFS.exists(path);
#else
    struct stat st;
    return stat(path, &st) == 0;
#endif
}

// ── Scan ──────────────────────────────────────────────────────────────────────

size_t storage_scan_events(uint32_t* fileSeqs, size_t maxCount) {
    if (s_status != StorageStatus::OK || !fileSeqs || maxCount == 0) return 0;
    size_t count = 0;
#ifndef NATIVE_TEST
    File dir = LittleFS.open(LFS_EVENTS_DIR);
    if (!dir || !dir.isDirectory()) return 0;
    File entry = dir.openNextFile();
    while (entry && count < maxCount) {
        if (!entry.isDirectory()) {
            uint32_t seq = 0;
            if (sscanf(entry.name(), "%08X.bin", &seq) == 1)
                fileSeqs[count++] = seq;
        }
        entry = dir.openNextFile();
    }
    // P0-A: if the directory still has files after the cap, events are invisible.
    if (count == maxCount && entry) {
        LOG_E("P0-A: storage_scan_events capped at %zu — filesystem has more events. "
              "Events above cap are INVISIBLE to sync and overflow!", maxCount);
    }
#else
    DIR* dir = opendir(LFS_EVENTS_DIR);
    if (!dir) return 0;
    struct dirent* ent;
    while ((ent = readdir(dir)) != nullptr && count < maxCount) {
        uint32_t seq = 0;
        if (sscanf(ent->d_name, "%08X.bin", &seq) == 1)
            fileSeqs[count++] = seq;
    }
    // P0-A: check if more files exist beyond the cap
    if (count == maxCount) {
        while ((ent = readdir(dir)) != nullptr) {
            uint32_t seq = 0;
            if (sscanf(ent->d_name, "%08X.bin", &seq) == 1) {
                LOG_E("P0-A: storage_scan_events capped at %zu — filesystem has more events. "
                      "Events above cap are INVISIBLE to sync and overflow!", maxCount);
                break;
            }
        }
    }
    closedir(dir);
#endif
    return count;
}

size_t storage_for_each_event(storage_scan_cb_t cb, void* ctx) {
    if (s_status != StorageStatus::OK || !cb) return 0;
    size_t total = 0;
#ifndef NATIVE_TEST
    File dir = LittleFS.open(LFS_EVENTS_DIR);
    if (!dir || !dir.isDirectory()) return 0;
    File entry = dir.openNextFile();
    while (entry) {
        if (!entry.isDirectory()) {
            uint32_t seq = 0;
            if (sscanf(entry.name(), "%08X.bin", &seq) == 1) {
                ++total;
                if (!cb(seq, ctx)) break;
            }
        }
        entry = dir.openNextFile();
    }
#else
    DIR* dir = opendir(LFS_EVENTS_DIR);
    if (!dir) return 0;
    struct dirent* ent;
    while ((ent = readdir(dir)) != nullptr) {
        uint32_t seq = 0;
        if (sscanf(ent->d_name, "%08X.bin", &seq) == 1) {
            ++total;
            if (!cb(seq, ctx)) break;
        }
    }
    closedir(dir);
#endif
    return total;
}

// P0-A fix: count ALL events without a cap using the callback-based scanner.
static bool count_event_cb(uint32_t /*seq*/, void* ctx) {
    (*(size_t*)ctx)++;
    return true;
}

size_t storage_count_events() {
    size_t n = 0;
    storage_for_each_event(count_event_cb, &n);
    return n;
}

// ── .tmp recovery ─────────────────────────────────────────────────────────────

size_t storage_recover_tmp() {
    if (s_status != StorageStatus::OK) return 0;
    size_t recovered = 0;

#ifndef NATIVE_TEST
    File dir = LittleFS.open(LFS_EVENTS_DIR);
    if (!dir || !dir.isDirectory()) return 0;
    File entry = dir.openNextFile();
    while (entry) {
        if (!entry.isDirectory()) {
            uint32_t seq = 0;
            if (sscanf(entry.name(), "%08X.tmp", &seq) == 1) {
                char tmpPath[72], binPath[72];
                storage_event_tmp_path(seq, tmpPath, sizeof(tmpPath));
                storage_event_path(seq, binPath, sizeof(binPath));
                char jb[EVENT_MAX_JSON_SIZE];
                bool corrupt = false;
                if (storage_read_from_path(tmpPath, jb, sizeof(jb), &corrupt) && !corrupt) {
                    if (!LittleFS.rename(tmpPath, binPath)) {
                        LOG_E("P1-C: failed to rename .tmp→.bin for fileSeq=%u (space leak!)", seq);
                    } else {
                        LOG_W("Recovered interrupted write: .tmp → .bin for fileSeq=%u", seq);
                        recovered++;
                    }
                } else {
                    if (!LittleFS.remove(tmpPath)) {
                        LOG_E("P1-C: failed to remove corrupt .tmp for fileSeq=%u (space leak!)", seq);
                    } else {
                        LOG_W("Deleted corrupt .tmp for fileSeq=%u (.bin retained)", seq);
                    }
                }
            }
        }
        entry = dir.openNextFile();
    }
#else
    DIR* dir = opendir(LFS_EVENTS_DIR);
    if (!dir) return 0;
    struct dirent* ent;
    while ((ent = readdir(dir)) != nullptr) {
        uint32_t seq = 0;
        if (sscanf(ent->d_name, "%08X.tmp", &seq) == 1) {
            char tmpPath[72], binPath[72];
            storage_event_tmp_path(seq, tmpPath, sizeof(tmpPath));
            storage_event_path(seq, binPath, sizeof(binPath));
            char jb[EVENT_MAX_JSON_SIZE];
            bool corrupt = false;
            if (storage_read_from_path(tmpPath, jb, sizeof(jb), &corrupt) && !corrupt) {
                if (!MoveFileExA(tmpPath, binPath, MOVEFILE_REPLACE_EXISTING)) {
                    LOG_E("P1-C: failed to rename .tmp→.bin for fileSeq=%u (space leak!)", seq);
                } else {
                    LOG_W("Recovered interrupted write: .tmp → .bin for fileSeq=%u", seq);
                    recovered++;
                }
            } else {
                if (remove(tmpPath) != 0) {
                    LOG_E("P1-C: failed to remove corrupt .tmp for fileSeq=%u (space leak!)", seq);
                } else {
                    LOG_W("Deleted corrupt .tmp for fileSeq=%u (.bin retained)", seq);
                }
            }
        }
    }
    closedir(dir);
#endif
    return recovered;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

static bool storage_write_to_path(const char* path, const char* json, size_t jsonLen) {
    uint32_t crc      = crc32((const uint8_t*)json, jsonLen);
    uint32_t magic    = EVENT_MAGIC;
    uint32_t length   = (uint32_t)jsonLen;
    uint32_t magicEnd = EVENT_MAGIC_END;

#ifndef NATIVE_TEST
    File f = LittleFS.open(path, "w", true);
    if (!f) { LOG_E("Failed to open %s for write", path); return false; }
    f.write((uint8_t*)&magic,    4);
    f.write((uint8_t*)&length,   4);
    f.write((uint8_t*)&crc,      4);
    f.write((uint8_t*)json,      jsonLen);
    f.write((uint8_t*)&magicEnd, 4);
    f.close();
    return true;
#else
    FILE* f = fopen(path, "wb");
    if (!f) { LOG_E("Failed to open %s for write", path); return false; }
    fwrite(&magic,    1, 4, f);
    fwrite(&length,   1, 4, f);
    fwrite(&crc,      1, 4, f);
    fwrite(json,      1, jsonLen, f);
    fwrite(&magicEnd, 1, 4, f);
    fflush(f);
    fclose(f);
    return true;
#endif
}

static bool storage_read_from_path(const char* path, char* jsonBuf, size_t bufLen, bool* corrupt) {
    if (corrupt) *corrupt = false;

    uint32_t magic, length, crc, magicEnd;

#ifndef NATIVE_TEST
    File f = LittleFS.open(path, "r");
    if (!f) return false;
    if (f.read((uint8_t*)&magic,  4) != 4 ||
        f.read((uint8_t*)&length, 4) != 4 ||
        f.read((uint8_t*)&crc,    4) != 4) {
        f.close(); if (corrupt) *corrupt = true; return false;
    }
    if (magic != EVENT_MAGIC || length == 0 || length > EVENT_MAX_JSON_SIZE) {
        f.close(); if (corrupt) *corrupt = true; return false;
    }
    if (length >= bufLen) { f.close(); return false; }
    if (f.read((uint8_t*)jsonBuf, length) != length) {
        f.close(); if (corrupt) *corrupt = true; return false;
    }
    jsonBuf[length] = '\0';
    if (f.read((uint8_t*)&magicEnd, 4) != 4 || magicEnd != EVENT_MAGIC_END) {
        f.close(); if (corrupt) *corrupt = true; return false;
    }
    f.close();
#else
    FILE* f = fopen(path, "rb");
    if (!f) return false;
    if (fread(&magic,  1, 4, f) != 4 ||
        fread(&length, 1, 4, f) != 4 ||
        fread(&crc,    1, 4, f) != 4) {
        fclose(f); if (corrupt) *corrupt = true; return false;
    }
    if (magic != EVENT_MAGIC || length == 0 || length > EVENT_MAX_JSON_SIZE) {
        fclose(f); if (corrupt) *corrupt = true; return false;
    }
    if (length >= bufLen) { fclose(f); return false; }
    if (fread(jsonBuf, 1, length, f) != length) {
        fclose(f); if (corrupt) *corrupt = true; return false;
    }
    jsonBuf[length] = '\0';
    if (fread(&magicEnd, 1, 4, f) != 4 || magicEnd != EVENT_MAGIC_END) {
        fclose(f); if (corrupt) *corrupt = true; return false;
    }
    fclose(f);
#endif

    uint32_t computed = crc32((const uint8_t*)jsonBuf, length);
    if (computed != crc) { if (corrupt) *corrupt = true; return false; }
    return true;
}
