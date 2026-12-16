#include "identity.h"
#include "config.h"
#include <stdio.h>
#include <string.h>

#ifndef NATIVE_TEST
#include <esp_mac.h>
#if __has_include(<esp_random.h>)
#include <esp_random.h>   // ESP-IDF 5.x
#else
#include <esp_system.h>   // ESP-IDF 4.x declares esp_random() here
#endif
#include <esp_timer.h>
#endif

// ── Per-boot session value ───────────────────────────────────────────────────

// splitmix64 finaliser: spreads the bits of the mixed inputs.
static uint64_t mix64(uint64_t z) {
    z += 0x9E3779B97F4A7C15ULL;
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31);
}

static uint64_t default_session_source() {
#ifndef NATIVE_TEST
    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    uint64_t macBits = 0;
    for (int i = 0; i < 6; ++i) macBits = (macBits << 8) | mac[i];
    uint64_t r = ((uint64_t)esp_random() << 32) | esp_random();
    uint64_t t = (uint64_t)esp_timer_get_time();
    return mix64(r ^ mix64(t ^ mix64(macBits)));
#else
    static uint64_t counter = 0;
    return mix64(++counter);
#endif
}

static BootSessionSource s_sessionSource = default_session_source;

void identity_set_session_source(BootSessionSource src) {
    s_sessionSource = src ? src : default_session_source;
}

// ── Injected persistence providers ───────────────────────────────────────────

#ifdef NATIVE_TEST
static MockPersistence s_default_sys;
static MockPersistence s_default_cfg;
static IPersistence* s_sys = &s_default_sys;
static IPersistence* s_cfg = &s_default_cfg;
#else
static IPersistence* s_sys = nullptr;
static IPersistence* s_cfg = nullptr;
#endif

void identity_set_sys_persistence(IPersistence* p) { s_sys = p; }
void identity_set_cfg_persistence(IPersistence* p) { s_cfg = p; }

#ifdef NATIVE_TEST
void identity_reset_persistence() {
    s_default_sys.reset();
    s_default_cfg.reset();
    s_sys = &s_default_sys;
    s_cfg = &s_default_cfg;
}
#endif

// ── identity_init ─────────────────────────────────────────────────────────────

bool identity_init(DeviceIdentity* id) {
    memset(id, 0, sizeof(*id));

    // Read serial — optional; fallback to MAC address (or test default)
    if (s_cfg) {
        s_cfg->getString(NVS_KEY_SERIAL, id->serial, sizeof(id->serial));
    }
    if (id->serial[0] == '\0') {
#ifndef NATIVE_TEST
        uint8_t mac[6];
        esp_read_mac(mac, ESP_MAC_WIFI_STA);
        snprintf(id->serial, sizeof(id->serial),
                 "MAC-%02X%02X%02X%02X%02X%02X",
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
#else
        strncpy(id->serial, "TEST-SERIAL-001", sizeof(id->serial) - 1);
#endif
    }

    if (!s_sys) return false;

    // P0-2 fix: ONE atomic NVS write for the entire identity initialisation.
    // Incrementing boot_cnt is the only write. global_seq is NOT reset to 0;
    // it carries over from the previous boot, ensuring monotonicity without
    // any additional write.
    uint32_t bootCnt = s_sys->getUInt(NVS_KEY_BOOT_CNT, 0) + 1;
    if (!s_sys->putUInt(NVS_KEY_BOOT_CNT, bootCnt)) {
        // P0-1 fix: NVS write failed → signal IDENTITY_DEGRADED to caller.
        // Do NOT continue with id->globalSeq == 0 (would collide with boot 1, seq 0).
        return false;
    }
    id->bootCounter = bootCnt;
    id->bootSession = s_sessionSource();

    // Load current global sequence without writing (first event write will advance it).
    id->globalSeq = s_sys->getUInt(NVS_KEY_GLOBAL_SEQ, 0);

    return true;
}

// ── identity_next_event_id ────────────────────────────────────────────────────

bool identity_next_event_id(DeviceIdentity* id, char* buf, size_t bufLen) {
    uint32_t seq = id->globalSeq;

    // Write-before-use: commit seq+1 to NVS BEFORE using seq to name an event.
    // If power cuts between this write and the event file write, the event is lost
    // (the file was never created), but seq is already consumed — the next boot
    // starts from seq+1, avoiding any ID collision with past events.
    if (s_sys) {
        if (!s_sys->putUInt(NVS_KEY_GLOBAL_SEQ, seq + 1)) {
            return false;  // NVS write failed — caller must discard this event
        }
    }
    id->globalSeq = seq + 1;

    int n = snprintf(buf, bufLen, "%s-%08X-%08X%08X-%08X",
                     id->serial, (unsigned)id->bootCounter,
                     (unsigned)(id->bootSession >> 32),
                     (unsigned)(id->bootSession & 0xFFFFFFFFu),
                     (unsigned)seq);
    return (n > 0 && (size_t)n < bufLen);
}

// ── identity_current_sequence ─────────────────────────────────────────────────

uint32_t identity_current_sequence(const DeviceIdentity* id) {
    return id->globalSeq;
}
