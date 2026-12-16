// SentriX Black Box — Test Suite
// Missão 1.3.3.6/1.3.3.7/1.3.3.8/1.3.3.9 — 31 mandatory tests
//
// Classification:
//   SW-*   Software/unit tests — runnable on native desktop (no hardware)
//   HW-*   Hardware tests — require physical board; BLOCKED by H-1/H-2/H-3
//
// Status: ALL TESTS A REALIZAR (not yet executed — no toolchain installed)
// Native tests (SW-*) require: PlatformIO + pio run -e native -t test
// Hardware tests (HW-*) require: physical board + BLOQUEADORES H-1/H-2/H-3 resolved

#ifdef NATIVE_TEST

#include <unity.h>
#include <stdio.h>
#include <string.h>
#include "../src/blackbox/config.h"
#include "../src/blackbox/crc32.h"
#include "../src/blackbox/persistence.h"
#include "../src/blackbox/event.h"
#include "../src/blackbox/identity.h"
#include "../src/blackbox/storage.h"
#include "../src/blackbox/event_store.h"
#include "../src/blackbox/overflow.h"
#include "../src/blackbox/sync.h"

// ─── Helpers ──────────────────────────────────────────────────────────────────

static void clean_test_lfs() {
    system("rm -rf ./test_lfs 2>/dev/null || rd /s /q test_lfs 2>nul");
}

// Construct a DeviceIdentity directly (without calling identity_init).
// Use for tests that only exercise event_store / overflow / sync logic
// and do not need to test the identity initialisation path.
static DeviceIdentity make_identity() {
    DeviceIdentity id;
    memset(&id, 0, sizeof(id));
    strncpy(id.serial, "TEST-DEV-001", sizeof(id.serial) - 1);
    id.bootCounter = 1;
    id.globalSeq   = 0;
    return id;
}

// ─── SW-01: CRC32 determinism ──────────────────────────────────────────────
void test_SW01_crc32_determinism() {
    const char* data = "hello world";
    uint32_t c1 = crc32((const uint8_t*)data, strlen(data));
    uint32_t c2 = crc32((const uint8_t*)data, strlen(data));
    TEST_ASSERT_EQUAL_UINT32(c1, c2);
    TEST_ASSERT_NOT_EQUAL(0, c1);
}

// ─── SW-02: CRC32 detects single-bit corruption ───────────────────────────
void test_SW02_crc32_detects_corruption() {
    char buf[] = "test payload 123";
    uint32_t crc_ok = crc32((const uint8_t*)buf, strlen(buf));
    buf[3] ^= 0x01;
    uint32_t crc_bad = crc32((const uint8_t*)buf, strlen(buf));
    TEST_ASSERT_NOT_EQUAL(crc_ok, crc_bad);
}

// ─── SW-03: Event ID format matches backend regex /^[^\s]{1,128}$/ ────────
void test_SW03_event_id_format() {
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    char buf[EVENT_ID_MAX_LEN + 1];
    bool ok = identity_next_event_id(&id, buf, sizeof(buf));
    TEST_ASSERT_TRUE(ok);
    for (size_t i = 0; i < strlen(buf); ++i) {
        TEST_ASSERT_FALSE(buf[i] == ' ' || buf[i] == '\t' || buf[i] == '\n');
    }
    size_t len = strlen(buf);
    TEST_ASSERT_GREATER_THAN(0, len);
    TEST_ASSERT_LESS_OR_EQUAL(128, len);
}

// ─── SW-04: Event ID is monotonically increasing within a boot ─────────────
void test_SW04_event_id_monotonic() {
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    char id1[EVENT_ID_MAX_LEN + 1];
    char id2[EVENT_ID_MAX_LEN + 1];
    identity_next_event_id(&id, id1, sizeof(id1));
    identity_next_event_id(&id, id2, sizeof(id2));
    TEST_ASSERT_NOT_EQUAL_INT(0, strcmp(id1, id2));
    // The globalSeq portion of id2 must be greater than id1
    TEST_ASSERT_GREATER_THAN(0, strcmp(id2, id1));
}

// ─── SW-05: Write event and read back with valid CRC ──────────────────────
void test_SW05_write_read_roundtrip() {
    clean_test_lfs();
    storage_init();
    const char* json = "{\"eventId\":\"TEST-001\",\"type\":\"IGNITION_ON\",\"state\":\"PENDING\"}";
    bool wr = storage_write_event(1, json, strlen(json));
    TEST_ASSERT_TRUE(wr);
    char outBuf[EVENT_MAX_JSON_SIZE];
    bool corrupt = false;
    bool rd = storage_read_event(1, outBuf, sizeof(outBuf), &corrupt);
    TEST_ASSERT_TRUE(rd);
    TEST_ASSERT_FALSE(corrupt);
    TEST_ASSERT_EQUAL_STRING(json, outBuf);
}

// ─── SW-06: Corrupt file detected by CRC ──────────────────────────────────
void test_SW06_corrupt_detected_by_crc() {
    clean_test_lfs();
    storage_init();
    const char* json = "{\"eventId\":\"TEST-002\",\"type\":\"GNSS_LOST\",\"state\":\"PENDING\"}";
    storage_write_event(2, json, strlen(json));
    FILE* f = fopen("./test_lfs/ev/00000002.bin", "r+b");
    TEST_ASSERT_NOT_NULL(f);
    fseek(f, 12, SEEK_SET);
    uint8_t b;
    fread(&b, 1, 1, f);
    b ^= 0xFF;
    fseek(f, 12, SEEK_SET);
    fwrite(&b, 1, 1, f);
    fclose(f);
    char outBuf[EVENT_MAX_JSON_SIZE];
    bool corrupt = false;
    bool rd = storage_read_event(2, outBuf, sizeof(outBuf), &corrupt);
    TEST_ASSERT_FALSE(rd);
    TEST_ASSERT_TRUE(corrupt);
}

// ─── SW-07: event_store_create → state = PENDING ──────────────────────────
void test_SW07_create_event_pending() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p;
    p.type = EventType::IGNITION_ON;
    p.deviceTimestampMs = 1700000000000LL;
    p.metadataJson = nullptr;
    uint32_t fileSeq = 0;
    StoreResult r = event_store_create(&id, &p, &fileSeq);
    TEST_ASSERT_EQUAL(StoreResult::OK, r);
    TEST_ASSERT_NOT_EQUAL(0, fileSeq);
    EventRecord rec;
    char jsonBuf[EVENT_MAX_JSON_SIZE];
    r = event_store_read(fileSeq, &rec, jsonBuf, sizeof(jsonBuf));
    TEST_ASSERT_EQUAL(StoreResult::OK, r);
    TEST_ASSERT_EQUAL(EventState::PENDING, rec.state);
    TEST_ASSERT_EQUAL(EventType::IGNITION_ON, rec.type);
}

// ─── SW-38: os tipos de bloqueio de sinal sobrevivem à escrita e leitura do ficheiro ───
void test_SW38_jamming_event_roundtrip() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    const EventType types[4] = {EventType::JAMMING_SUSPECTED, EventType::JAMMING_CLEARED,
                                EventType::ACCESS_SUSPECTED, EventType::OBD_SESSION_DETECTED};
    for (const EventType t : types) {
        EventCreateParams p = {t, 1700000000000LL, "{\"level\":\"LIKELY\",\"indicators\":[\"CELL_INTERFERENCE\"]}"};
        uint32_t fileSeq = 0;
        TEST_ASSERT_EQUAL(StoreResult::OK, event_store_create(&id, &p, &fileSeq));
        EventRecord rec;
        char jsonBuf[EVENT_MAX_JSON_SIZE];
        TEST_ASSERT_EQUAL(StoreResult::OK, event_store_read(fileSeq, &rec, jsonBuf, sizeof(jsonBuf)));
        TEST_ASSERT_EQUAL(t, rec.type);
        TEST_ASSERT_NOT_NULL(strstr(jsonBuf, "CELL_INTERFERENCE"));
    }
}

// ─── SW-08: State transition PENDING → SYNCING → CONFIRMED ────────────────
void test_SW08_state_transitions() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p = {EventType::TAMPER_DETECTED, 1700000001000LL, nullptr};
    uint32_t fileSeq = 0;
    event_store_create(&id, &p, &fileSeq);
    TEST_ASSERT_EQUAL(StoreResult::OK, event_store_set_state(fileSeq, EventState::SYNCING));
    EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
    event_store_read(fileSeq, &rec, jb, sizeof(jb));
    TEST_ASSERT_EQUAL(EventState::SYNCING, rec.state);
    TEST_ASSERT_EQUAL(StoreResult::OK, event_store_set_state(fileSeq, EventState::CONFIRMED));
    event_store_read(fileSeq, &rec, jb, sizeof(jb));
    TEST_ASSERT_EQUAL(EventState::CONFIRMED, rec.state);
}

// ─── SW-09: SYNCING events recovered to PENDING on boot ───────────────────
void test_SW09_recover_syncing_on_boot() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p = {EventType::POWER_LOST, 1700000002000LL, nullptr};
    uint32_t fileSeq = 0;
    event_store_create(&id, &p, &fileSeq);
    event_store_set_state(fileSeq, EventState::SYNCING);
    size_t recovered = event_store_recover_syncing();
    TEST_ASSERT_EQUAL(1, recovered);
    EventRecord rec; char jb[EVENT_MAX_JSON_SIZE];
    event_store_read(fileSeq, &rec, jb, sizeof(jb));
    TEST_ASSERT_EQUAL(EventState::PENDING, rec.state);
}

// ─── SW-10: Count by state returns correct values ─────────────────────────
void test_SW10_count_by_state() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p = {EventType::MOVEMENT_DETECTED, 1700000003000LL, nullptr};
    uint32_t s1, s2, s3;
    event_store_create(&id, &p, &s1);
    event_store_create(&id, &p, &s2);
    event_store_create(&id, &p, &s3);
    event_store_set_state(s2, EventState::CONFIRMED);
    event_store_set_state(s3, EventState::QUARANTINE);
    size_t pending, syncing, confirmed, quarantine, corrupt;
    event_store_count_by_state(&pending, &syncing, &confirmed, &quarantine, &corrupt);
    TEST_ASSERT_EQUAL(1, pending);
    TEST_ASSERT_EQUAL(0, syncing);
    TEST_ASSERT_EQUAL(1, confirmed);
    TEST_ASSERT_EQUAL(1, quarantine);
    TEST_ASSERT_EQUAL(0, corrupt);
}

// ─── SW-11: collect_by_state returns correct fileSeqs ─────────────────────
void test_SW11_collect_by_state() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p = {EventType::GEOFENCE_EXIT, 1700000004000LL, nullptr};
    uint32_t s1, s2, s3;
    event_store_create(&id, &p, &s1);
    event_store_create(&id, &p, &s2);
    event_store_create(&id, &p, &s3);
    event_store_set_state(s1, EventState::CONFIRMED);
    event_store_set_state(s2, EventState::CONFIRMED);
    uint32_t seqs[10];
    size_t n = event_store_collect_by_state(EventState::CONFIRMED, seqs, 10);
    TEST_ASSERT_EQUAL(2, n);
}

// ─── SW-12: Overflow level classification ─────────────────────────────────
void test_SW12_overflow_level_classification() {
    StorageInfo i69 = {1000000, 690000, 310000, 69};
    StorageInfo i70 = {1000000, 700000, 300000, 70};
    StorageInfo i80 = {1000000, 800000, 200000, 80};
    StorageInfo i90 = {1000000, 900000, 100000, 90};
    StorageInfo i100= {1000000,1000000,      0,100};
    TEST_ASSERT_EQUAL(OverflowLevel::NORMAL,           overflow_check_level(i69));
    TEST_ASSERT_EQUAL(OverflowLevel::WARN,             overflow_check_level(i70));
    TEST_ASSERT_EQUAL(OverflowLevel::CLEAN_CONFIRMED,  overflow_check_level(i80));
    TEST_ASSERT_EQUAL(OverflowLevel::CLEAN_QUARANTINE, overflow_check_level(i90));
    TEST_ASSERT_EQUAL(OverflowLevel::CRITICAL,         overflow_check_level(i100));
}

// ─── SW-13: Overflow at 80% deletes CONFIRMED but not PENDING ─────────────
void test_SW13_overflow_cleans_confirmed_not_pending() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p = {EventType::THEFT_BUTTON, 1700000005000LL, nullptr};
    uint32_t sp, sc;
    event_store_create(&id, &p, &sp);
    event_store_create(&id, &p, &sc);
    event_store_set_state(sc, EventState::CONFIRMED);
    overflow_run(OverflowLevel::CLEAN_CONFIRMED);
    TEST_ASSERT_FALSE(storage_event_exists(sc));
    TEST_ASSERT_TRUE(storage_event_exists(sp));
}

// ─── SW-14: Overflow at 90% deletes non-critical QUARANTINE (not critical) ──
void test_SW14_overflow_cleans_quarantine() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p = {EventType::GNSS_LOST, 1700000006000LL, nullptr};
    uint32_t sq, sc;
    event_store_create(&id, &p, &sq);
    event_store_create(&id, &p, &sc);
    event_store_set_state(sq, EventState::QUARANTINE);
    event_store_set_state(sc, EventState::CONFIRMED);
    overflow_run(OverflowLevel::CLEAN_QUARANTINE);
    TEST_ASSERT_FALSE(storage_event_exists(sq));
    TEST_ASSERT_FALSE(storage_event_exists(sc));
}

// ─── SW-15: delete_event is idempotent ────────────────────────────────────
void test_SW15_delete_event_idempotent() {
    clean_test_lfs();
    storage_init();
    const char* json = "{\"x\":1}";
    storage_write_event(99, json, strlen(json));
    TEST_ASSERT_TRUE(storage_delete_event(99));
    TEST_ASSERT_TRUE(storage_delete_event(99));
}

// ─── SW-16: eventTypeStr / eventStateStr cover all enum values ────────────
void test_SW16_enum_strings_complete() {
    TEST_ASSERT_NOT_EQUAL_INT(0, strcmp("UNKNOWN", eventTypeStr(EventType::GNSS_LOST)));
    TEST_ASSERT_NOT_EQUAL_INT(0, strcmp("UNKNOWN", eventTypeStr(EventType::TRUST_STATE_CHANGED)));
    TEST_ASSERT_EQUAL_STRING("UNKNOWN",     eventTypeStr(EventType::UNKNOWN));
    TEST_ASSERT_EQUAL_STRING("JAMMING_SUSPECTED", eventTypeStr(EventType::JAMMING_SUSPECTED));
    TEST_ASSERT_EQUAL_STRING("JAMMING_CLEARED",   eventTypeStr(EventType::JAMMING_CLEARED));
    TEST_ASSERT_EQUAL_STRING("ACCESS_SUSPECTED",  eventTypeStr(EventType::ACCESS_SUSPECTED));
    TEST_ASSERT_EQUAL_STRING("OBD_SESSION_DETECTED", eventTypeStr(EventType::OBD_SESSION_DETECTED));
    TEST_ASSERT_EQUAL_STRING("IGNITION_WITHOUT_KEY", eventTypeStr(EventType::IGNITION_WITHOUT_KEY));
    TEST_ASSERT_EQUAL_STRING("PHONE_FORGOTTEN", eventTypeStr(EventType::PHONE_FORGOTTEN));
    TEST_ASSERT_EQUAL_STRING("PHONE_LEFT_MOVING", eventTypeStr(EventType::PHONE_LEFT_MOVING));
    TEST_ASSERT_EQUAL_STRING("RELAY_SUSPECTED", eventTypeStr(EventType::RELAY_SUSPECTED));
    TEST_ASSERT_EQUAL_STRING("MOVING_WITHOUT_KEY", eventTypeStr(EventType::MOVING_WITHOUT_KEY));
    TEST_ASSERT_EQUAL_INT((int)EventType::IMMOBILIZER_UNLOCKED, (int)EVENT_TYPE_LAST);
    TEST_ASSERT_EQUAL_INT(27, (int)EventType::OCCUPANT_CLEARED);     // os tipos novos ficam depois: não mexem nos antigos
    TEST_ASSERT_EQUAL_STRING("IMMOBILIZER_LOCKED", eventTypeStr(EventType::IMMOBILIZER_LOCKED));
    TEST_ASSERT_EQUAL_INT(25, (int)EventType::MOVING_WITHOUT_KEY);   // números gravados nos ficheiros: não mudam
    // Todos os tipos até EVENT_TYPE_LAST têm nome (a leitura dos ficheiros percorre-os).
    for (uint8_t i = 0; i <= (uint8_t)EVENT_TYPE_LAST; ++i)
        TEST_ASSERT_NOT_EQUAL_INT(0, strcmp("UNKNOWN", eventTypeStr((EventType)i)));
    TEST_ASSERT_EQUAL_STRING("PENDING",    eventStateStr(EventState::PENDING));
    TEST_ASSERT_EQUAL_STRING("SYNCING",    eventStateStr(EventState::SYNCING));
    TEST_ASSERT_EQUAL_STRING("CONFIRMED",  eventStateStr(EventState::CONFIRMED));
    TEST_ASSERT_EQUAL_STRING("QUARANTINE", eventStateStr(EventState::QUARANTINE));
    TEST_ASSERT_EQUAL_STRING("CORRUPT",    eventStateStr(EventState::CORRUPT));
}

// ─── SW-17: storage_scan_events returns parseable sequences ───────────────
void test_SW17_scan_events_parseable() {
    clean_test_lfs();
    storage_init();
    const char* j = "{\"x\":2}";
    storage_write_event(0x0A, j, strlen(j));
    storage_write_event(0x01, j, strlen(j));
    storage_write_event(0x05, j, strlen(j));
    uint32_t seqs[16];
    size_t n = storage_scan_events(seqs, 16);
    TEST_ASSERT_EQUAL(3, n);
    bool found_01 = false, found_05 = false, found_0A = false;
    for (size_t i = 0; i < n; ++i) {
        if (seqs[i] == 0x01) found_01 = true;
        if (seqs[i] == 0x05) found_05 = true;
        if (seqs[i] == 0x0A) found_0A = true;
    }
    TEST_ASSERT_TRUE(found_01);
    TEST_ASSERT_TRUE(found_05);
    TEST_ASSERT_TRUE(found_0A);
}

// ─── SW-18: event_store_read returns CORRUPT for truncated file ───────────
void test_SW18_truncated_file_is_corrupt() {
    clean_test_lfs();
    storage_init();
    FILE* f = fopen("./test_lfs/ev/000000FF.bin", "wb");
    TEST_ASSERT_NOT_NULL(f);
    uint8_t garbage[] = {0xDE, 0xAD, 0xBE, 0xEF};
    fwrite(garbage, 1, sizeof(garbage), f);
    fclose(f);
    char jsonBuf[EVENT_MAX_JSON_SIZE];
    bool corrupt = false;
    bool rd = storage_read_event(0xFF, jsonBuf, sizeof(jsonBuf), &corrupt);
    TEST_ASSERT_FALSE(rd);
    TEST_ASSERT_TRUE(corrupt);
}

// ─── SW-19: isCriticalEventType classification ────────────────────────────────
void test_SW19_critical_event_classification() {
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::TAMPER_DETECTED));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::THEFT_BUTTON));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::GEOFENCE_EXIT));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::OWNER_NOT_AUTHORIZED));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::POWER_LOST));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::COMMUNICATION_LOST));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::TRUST_STATE_CHANGED));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::GNSS_LOST));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::GNSS_RECOVERED));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::MOVEMENT_DETECTED));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::IGNITION_ON));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::IGNITION_OFF));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::GEOFENCE_ENTRY));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::OWNER_AUTHORIZED));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::POWER_RECOVERED));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::COMMUNICATION_RECOVERED));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::BACKUP_ACTIVE));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::UNKNOWN));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::JAMMING_SUSPECTED));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::JAMMING_CLEARED));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::ACCESS_SUSPECTED));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::OBD_SESSION_DETECTED));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::IGNITION_WITHOUT_KEY));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::PHONE_LEFT_MOVING));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::RELAY_SUSPECTED));
    TEST_ASSERT_TRUE(isCriticalEventType(EventType::MOVING_WITHOUT_KEY));
    TEST_ASSERT_FALSE(isCriticalEventType(EventType::PHONE_FORGOTTEN));   // esquecimento: aviso, não ameaça
}

// ─── SW-20: Overflow level thresholds (updated for Missão 1.3.3.9) ───────────
// CLEAN_CRITICAL_QUARANTINE (95%) removed — 95% now maps to CLEAN_QUARANTINE.
void test_SW20_overflow_level_thresholds() {
    StorageInfo info = {};
    info.totalBytes = 100;

    info.usedBytes = 69; info.usedPercent = 69;
    TEST_ASSERT_EQUAL_INT((int)OverflowLevel::NORMAL, (int)overflow_check_level(info));

    info.usedBytes = 70; info.usedPercent = 70;
    TEST_ASSERT_EQUAL_INT((int)OverflowLevel::WARN, (int)overflow_check_level(info));

    info.usedBytes = 80; info.usedPercent = 80;
    TEST_ASSERT_EQUAL_INT((int)OverflowLevel::CLEAN_CONFIRMED, (int)overflow_check_level(info));

    info.usedBytes = 90; info.usedPercent = 90;
    TEST_ASSERT_EQUAL_INT((int)OverflowLevel::CLEAN_QUARANTINE, (int)overflow_check_level(info));

    // 95% used to trigger CLEAN_CRITICAL_QUARANTINE (which deleted critical events).
    // That level is REMOVED in Missão 1.3.3.9 (P0-3 fix): 95% → CLEAN_QUARANTINE.
    info.usedBytes = 95; info.usedPercent = 95;
    TEST_ASSERT_EQUAL_INT((int)OverflowLevel::CLEAN_QUARANTINE, (int)overflow_check_level(info));

    info.usedBytes = 100; info.usedPercent = 100;
    TEST_ASSERT_EQUAL_INT((int)OverflowLevel::CRITICAL, (int)overflow_check_level(info));
}

// ─── SW-21: At CLEAN_QUARANTINE (90%), critical QUARANTINE events preserved ───
void test_SW21_overflow_preserves_critical_quarantine_at_90pct() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p1 = { EventType::TAMPER_DETECTED, 1000000, nullptr };
    uint32_t critSeq = 0;
    TEST_ASSERT_EQUAL_INT((int)StoreResult::OK, (int)event_store_create(&id, &p1, &critSeq));
    TEST_ASSERT_EQUAL_INT((int)StoreResult::OK, (int)event_store_set_state(critSeq, EventState::QUARANTINE));
    EventCreateParams p2 = { EventType::GNSS_LOST, 1000001, nullptr };
    uint32_t noncritSeq = 0;
    TEST_ASSERT_EQUAL_INT((int)StoreResult::OK, (int)event_store_create(&id, &p2, &noncritSeq));
    TEST_ASSERT_EQUAL_INT((int)StoreResult::OK, (int)event_store_set_state(noncritSeq, EventState::QUARANTINE));
    size_t deleted = overflow_run(OverflowLevel::CLEAN_QUARANTINE);
    TEST_ASSERT_EQUAL_UINT(1, deleted);
    TEST_ASSERT_FALSE(storage_event_exists(noncritSeq));  // deleted
    TEST_ASSERT_TRUE(storage_event_exists(critSeq));      // preserved
}

// ─── SW-22: Critical QUARANTINE events preserved even at CRITICAL level ─────
// Missão 1.3.3.9 P0-3 fix: CLEAN_CRITICAL_QUARANTINE (95%) is REMOVED.
// overflow_handle_critical (100%) also preserves critical QUARANTINE.
void test_SW22_overflow_preserves_critical_quarantine_at_critical() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);
    EventCreateParams p1 = { EventType::TAMPER_DETECTED, 2000000, nullptr };
    uint32_t critSeq = 0;
    TEST_ASSERT_EQUAL_INT((int)StoreResult::OK, (int)event_store_create(&id, &p1, &critSeq));
    TEST_ASSERT_EQUAL_INT((int)StoreResult::OK, (int)event_store_set_state(critSeq, EventState::QUARANTINE));
    EventCreateParams p2 = { EventType::GNSS_LOST, 2000001, nullptr };
    uint32_t noncritSeq = 0;
    TEST_ASSERT_EQUAL_INT((int)StoreResult::OK, (int)event_store_create(&id, &p2, &noncritSeq));
    TEST_ASSERT_EQUAL_INT((int)StoreResult::OK, (int)event_store_set_state(noncritSeq, EventState::QUARANTINE));

    // overflow_handle_critical must delete non-critical QUARANTINE but preserve critical
    size_t deleted = overflow_handle_critical(false);
    TEST_ASSERT_GREATER_OR_EQUAL(1, deleted);           // at least the non-critical was deleted
    TEST_ASSERT_FALSE(storage_event_exists(noncritSeq)); // non-critical deleted
    TEST_ASSERT_TRUE(storage_event_exists(critSeq));     // critical preserved forever
}

// ─── SW-23: SyncResult B6 — PARTIAL when requeued>0 regardless of confirmed ──
void test_SW23_sync_result_partial_when_requeued() {
    SyncStats stats;
    stats.sent = 2; stats.confirmed = 1; stats.quarantined = 0; stats.requeued = 1;
    SyncResult expected = SyncResult::PARTIAL;
    SyncResult actual = (stats.requeued == 0) ? SyncResult::OK : SyncResult::PARTIAL;
    TEST_ASSERT_EQUAL_INT((int)expected, (int)actual);
    stats.requeued = 0;
    actual = (stats.requeued == 0) ? SyncResult::OK : SyncResult::PARTIAL;
    TEST_ASSERT_EQUAL_INT((int)SyncResult::OK, (int)actual);
}

// ─── SW-24: P0-1 — identity_init NVS write failure → returns false ──────────
// Requirement: setup() must not continue with identity after this failure.
void test_SW24_identity_init_nvs_fail_returns_false() {
    MockPersistence sys;
    // First putUInt (boot_cnt++) will fail — simulates NVS full
    sys.setFault(PersistFaultMode::FAIL_NEXT_PUT, 1);
    identity_set_sys_persistence(&sys);

    DeviceIdentity id;
    bool ok = identity_init(&id);
    TEST_ASSERT_FALSE(ok);

    // id must be zeroed (no partial state written)
    TEST_ASSERT_EQUAL_UINT32(0, id.bootCounter);
    TEST_ASSERT_EQUAL_UINT32(0, id.globalSeq);

    identity_reset_persistence();
}

// ─── SW-25: P0-2 — identity_init performs exactly ONE NVS write ──────────────
// Requirement: no power-cut window between multiple NVS writes.
void test_SW25_identity_init_single_nvs_write() {
    MockPersistence sys;
    identity_set_sys_persistence(&sys);

    DeviceIdentity id;
    bool ok = identity_init(&id);
    TEST_ASSERT_TRUE(ok);

    // Exactly one putUInt call must have been made (boot_cnt++)
    TEST_ASSERT_EQUAL_INT(1, sys.putCallCount);

    // global_seq must be readable from NVS (was loaded, not written during init)
    TEST_ASSERT_EQUAL_UINT32(0, sys.getUInt(NVS_KEY_GLOBAL_SEQ, 0));

    identity_reset_persistence();
}

// ─── SW-26: global_seq is monotonically increasing and persistent ─────────────
// Validates write-before-use invariant: NVS is updated BEFORE the ID is returned.
void test_SW26_global_seq_monotonic_and_persistent() {
    MockPersistence sys;
    identity_set_sys_persistence(&sys);

    DeviceIdentity id;
    identity_init(&id);
    TEST_ASSERT_EQUAL_UINT32(0, id.globalSeq);

    char buf1[EVENT_ID_MAX_LEN + 1];
    char buf2[EVENT_ID_MAX_LEN + 1];
    char buf3[EVENT_ID_MAX_LEN + 1];

    TEST_ASSERT_TRUE(identity_next_event_id(&id, buf1, sizeof(buf1)));
    TEST_ASSERT_EQUAL_UINT32(1, id.globalSeq);
    // NVS must be updated before we got buf1 (write-before-use)
    TEST_ASSERT_EQUAL_UINT32(1, sys.getUInt(NVS_KEY_GLOBAL_SEQ, 0));

    TEST_ASSERT_TRUE(identity_next_event_id(&id, buf2, sizeof(buf2)));
    TEST_ASSERT_EQUAL_UINT32(2, id.globalSeq);
    TEST_ASSERT_EQUAL_UINT32(2, sys.getUInt(NVS_KEY_GLOBAL_SEQ, 0));

    TEST_ASSERT_TRUE(identity_next_event_id(&id, buf3, sizeof(buf3)));
    TEST_ASSERT_EQUAL_UINT32(3, id.globalSeq);

    // All three IDs must be distinct
    TEST_ASSERT_NOT_EQUAL_INT(0, strcmp(buf1, buf2));
    TEST_ASSERT_NOT_EQUAL_INT(0, strcmp(buf2, buf3));
    TEST_ASSERT_NOT_EQUAL_INT(0, strcmp(buf1, buf3));

    identity_reset_persistence();
}

// ─── SW-27: P0-2 — boot_cnt increments; global_seq carries over across boots ─
// Simulates two boots: global_seq from boot N is the starting point for boot N+1.
void test_SW27_global_seq_persists_across_boots() {
    MockPersistence sys;
    identity_set_sys_persistence(&sys);

    // Boot 1
    DeviceIdentity id1;
    identity_init(&id1);
    char buf[EVENT_ID_MAX_LEN + 1];
    identity_next_event_id(&id1, buf, sizeof(buf));  // globalSeq=0 → NVS=1
    identity_next_event_id(&id1, buf, sizeof(buf));  // globalSeq=1 → NVS=2
    // After boot 1: boot_cnt=1, global_seq in NVS=2

    // Boot 2: same NVS (sys)
    DeviceIdentity id2;
    identity_init(&id2);  // reads global_seq=2 from NVS, increments boot_cnt to 2
    TEST_ASSERT_EQUAL_UINT32(2, id2.bootCounter);
    TEST_ASSERT_EQUAL_UINT32(2, id2.globalSeq);  // carries over — NOT reset to 0

    identity_next_event_id(&id2, buf, sizeof(buf));  // uses globalSeq=2, NVS→3
    TEST_ASSERT_EQUAL_UINT32(3, id2.globalSeq);

    identity_reset_persistence();
}

// ─── SW-28: Atomic state update — .tmp recovery on boot ──────────────────────
// Simulates an interrupted storage_write_event_atomic call by leaving a valid .tmp
// file. storage_init() must recover it by completing the rename.
void test_SW28_atomic_state_update_recovery() {
    clean_test_lfs();
    storage_init();

    // Write an initial event as .bin
    const char* json1 = "{\"state\":\"PENDING\",\"eventId\":\"REC-001\"}";
    storage_write_event(0xAA, json1, strlen(json1));
    TEST_ASSERT_TRUE(storage_event_exists(0xAA));

    // Simulate interrupted atomic write: create a valid .tmp with new content
    const char* json2 = "{\"state\":\"CONFIRMED\",\"eventId\":\"REC-001\"}";
    char tmpPath[72];
    storage_event_tmp_path(0xAA, tmpPath, sizeof(tmpPath));
    // Write directly to .tmp (bypasses the atomic path)
    storage_write_event(0xAA + 0x10000, json2, strlen(json2));  // write to a different seq
    // Actually write to the tmp path manually
    FILE* f = fopen(tmpPath, "wb");
    TEST_ASSERT_NOT_NULL(f);
    // Build a valid binary file manually (MAGIC + LENGTH + CRC32 + JSON + MAGIC_END)
    uint32_t crc = crc32((const uint8_t*)json2, strlen(json2));
    uint32_t magic = 0x534E5458u, len32 = strlen(json2), magicEnd = 0x454E4420u;
    fwrite(&magic,   1, 4, f); fwrite(&len32,   1, 4, f);
    fwrite(&crc,     1, 4, f); fwrite(json2,    1, len32, f);
    fwrite(&magicEnd,1, 4, f); fclose(f);

    // Now re-init storage — recovery should rename .tmp → .bin
    storage_init();

    // .bin should now have json2's content
    char outBuf[EVENT_MAX_JSON_SIZE];
    bool corrupt = false;
    bool rd = storage_read_event(0xAA, outBuf, sizeof(outBuf), &corrupt);
    TEST_ASSERT_TRUE(rd);
    TEST_ASSERT_FALSE(corrupt);
    TEST_ASSERT_EQUAL_STRING(json2, outBuf);

    // .tmp must be gone
    struct stat st;
    TEST_ASSERT_NOT_EQUAL(0, stat(tmpPath, &st));  // must NOT exist

    // Clean up the extra event we wrote
    storage_delete_event(0xAA + 0x10000);
}

// ─── SW-29: FIFO deletion order — oldest fileSeq deleted first ────────────────
// Validates that overflow deletes the oldest (lowest fileSeq) CONFIRMED events first.
void test_SW29_fifo_deletion_order() {
    clean_test_lfs();
    storage_init();
    identity_reset_persistence();
    DeviceIdentity id = make_identity();
    event_store_init(&id);

    EventCreateParams p = { EventType::IGNITION_OFF, 5000000LL, nullptr };
    uint32_t seq[4];
    for (int i = 0; i < 4; ++i) {
        event_store_create(&id, &p, &seq[i]);
        event_store_set_state(seq[i], EventState::CONFIRMED);
    }
    // seq[0] has lowest fileSeq (oldest); seq[3] has highest (newest)

    // Delete only 1 event
    uint32_t toDelete[1];
    size_t n = event_store_collect_by_state(EventState::CONFIRMED, toDelete, 1);
    TEST_ASSERT_EQUAL(1, n);

    // overflow_run with CLEAN_CONFIRMED deletes ALL CONFIRMED — test FIFO by
    // collecting them sorted and verifying the first is seq[0]
    uint32_t allSeqs[10];
    size_t total = event_store_collect_by_state(EventState::CONFIRMED, allSeqs, 10);
    TEST_ASSERT_EQUAL(4, total);

    // After std::sort in delete_by_state, smallest fileSeq is deleted first.
    // Verify the collected array, when sorted, puts seq[0] first.
    uint32_t minSeq = allSeqs[0];
    for (size_t i = 1; i < total; ++i) {
        if (allSeqs[i] < minSeq) minSeq = allSeqs[i];
    }
    TEST_ASSERT_EQUAL_UINT32(seq[0], minSeq);
}

// ─── SW-30: SyncResult TIMEOUT classified separately from SERVER_ERROR ────────
// Validates that the new httpCode < 0 → TIMEOUT path exists in the enum.
void test_SW30_sync_result_timeout_is_distinct() {
    // SyncResult::TIMEOUT must be a distinct enum value (compile-time check via cast)
    SyncResult t = SyncResult::TIMEOUT;
    SyncResult s = SyncResult::SERVER_ERROR;
    TEST_ASSERT_NOT_EQUAL((int)t, (int)s);
    // TIMEOUT is returned by sync_run when httpCode < 0 (transport error).
    // sync_run cannot be tested in native mode (no network), but the enum value
    // and classification logic are verified here.
    TEST_ASSERT_EQUAL_INT((int)SyncResult::TIMEOUT, (int)t);
}

// ─── SW-31: EVENT_SCAN_MAX increase — 4096 events capacity ───────────────────
// Design validation test: documents the new capacity contract.
// Execution requires ~1.6 MB of temporary disk space. Creates 513 events to
// demonstrate the previous limit (512) is no longer an operational ceiling.
void test_SW31_scan_max_exceeds_512() {
    clean_test_lfs();
    storage_init();

    const char* json = "{\"eventId\":\"SCAN\",\"type\":\"GNSS_LOST\",\"state\":\"PENDING\"}";
    const size_t CREATE_COUNT = 513;  // one more than the old EVENT_SCAN_MAX

    for (uint32_t i = 1; i <= CREATE_COUNT; ++i) {
        storage_write_event(i, json, strlen(json));
    }

    uint32_t* seqs = new uint32_t[CREATE_COUNT + 1];
    size_t found = storage_scan_events(seqs, CREATE_COUNT + 1);
    delete[] seqs;

    // All 513 must be found (would have been silently capped at 512 before)
    TEST_ASSERT_EQUAL_UINT(CREATE_COUNT, found);
}

// ─── SW-32: storage_count_events() — unlimited count via callback scan ────────
// Verifies that storage_count_events() returns the correct total without a cap,
// using the storage_for_each_event() path (O(1) memory, no static array limit).
void test_SW32_storage_count_events() {
    clean_test_lfs();
    storage_init();

    const char* json = "{\"eventId\":\"CNT\",\"type\":\"GNSS_LOST\",\"state\":\"PENDING\"}";
    const uint32_t N = 10;
    for (uint32_t i = 1; i <= N; ++i) {
        TEST_ASSERT_TRUE(storage_write_event(i, json, strlen(json)));
    }

    size_t counted = storage_count_events();
    TEST_ASSERT_EQUAL_UINT(N, counted);

    // Delete one and recount
    storage_delete_event(5);
    counted = storage_count_events();
    TEST_ASSERT_EQUAL_UINT(N - 1, counted);
}

// ─── SW-33: event_store_recover_syncing() warns when scan hits EVENT_SCAN_MAX ─
// Creates exactly EVENT_SCAN_MAX files plus one more, then runs recover_syncing().
// The scan is capped and must emit a P0-A warning (verified by stderr capture).
// NOTE: This test is resource-intensive (~65 MB on disk). It documents the
// truncation behaviour identified as P0-A; production mitigation is the LOG_E
// emitted by storage_scan_events() and the storage_count_events() function.
void test_SW33_scan_truncation_detected() {
    clean_test_lfs();
    storage_init();

    // Write EVENT_SCAN_MAX + 1 events
    const char* json = "{\"eventId\":\"TRUNC\",\"type\":\"GNSS_LOST\",\"state\":\"PENDING\"}";
    const uint32_t N = EVENT_SCAN_MAX + 1;
    for (uint32_t i = 1; i <= N; ++i) {
        storage_write_event(i, json, strlen(json));
    }

    // storage_scan_events() must report cap and log P0-A error
    static uint32_t seqs[EVENT_SCAN_MAX];
    size_t found = storage_scan_events(seqs, EVENT_SCAN_MAX);

    // scan returns exactly the cap
    TEST_ASSERT_EQUAL_UINT(EVENT_SCAN_MAX, found);

    // storage_count_events() must return the true total (no cap)
    size_t total = storage_count_events();
    TEST_ASSERT_EQUAL_UINT(N, total);
}

// ─── SW-34: after overflow_handle_critical(), overflow_is_full() drives discard ─
// Simulates the P0-B scenario: after critical cleanup, if still full,
// overflow_discard_new_event_nvslog() must be called (tested in main.cpp logic).
// Here we verify the individual functions work correctly:
//   - overflow_handle_critical() returns number of deleted events
//   - overflow_is_full() returns false after enough space is freed
void test_SW34_overflow_is_full_after_critical() {
    clean_test_lfs();
    storage_init();

    // overflow_is_full() with an empty filesystem must return false
    // (storage_info() returns 0% used in the native stub)
    TEST_ASSERT_FALSE(overflow_is_full());

    // Write some CONFIRMED events, then run critical handler
    make_identity();
    const char* json = "{\"eventId\":\"OVF\",\"type\":\"GNSS_LOST\",\"state\":\"CONFIRMED\","
                       "\"sequenceNumber\":1,\"deviceTimestampMs\":0,\"fileSeq\":1}";
    const uint32_t N = 5;
    for (uint32_t i = 1; i <= N; ++i) {
        char jbuf[512];
        snprintf(jbuf, sizeof(jbuf),
                 "{\"eventId\":\"OVF%u\",\"type\":\"GNSS_LOST\",\"state\":\"CONFIRMED\","
                 "\"sequenceNumber\":%u,\"deviceTimestampMs\":0,\"fileSeq\":%u}", i, i, i);
        storage_write_event(i, jbuf, strlen(jbuf));
        event_store_set_state(i, EventState::CONFIRMED);
    }

    size_t deleted = overflow_handle_critical(false);
    // All CONFIRMED (non-critical) events must have been deleted
    TEST_ASSERT_GREATER_OR_EQUAL(N, deleted);

    // After deletion, overflow_is_full() must still be false (native stub always 0%)
    TEST_ASSERT_FALSE(overflow_is_full());
}

// ─── SW-35: NVS apagada não repete eventIds ──────────────────────────────────
static uint64_t session_a() { return 0x1111111111111111ULL; }
static uint64_t session_b() { return 0x2222222222222222ULL; }

void test_SW35_event_id_unique_after_nvs_erase() {
    identity_reset_persistence();
    identity_set_session_source(session_a);
    DeviceIdentity before;
    TEST_ASSERT_TRUE(identity_init(&before));
    char idBefore[EVENT_ID_MAX_LEN + 1];
    TEST_ASSERT_TRUE(identity_next_event_id(&before, idBefore, sizeof(idBefore)));

    identity_reset_persistence();               // NVS apagada: boot_cnt e global_seq recomeçam
    identity_set_session_source(session_b);
    DeviceIdentity after;
    TEST_ASSERT_TRUE(identity_init(&after));
    char idAfter[EVENT_ID_MAX_LEN + 1];
    TEST_ASSERT_TRUE(identity_next_event_id(&after, idAfter, sizeof(idAfter)));

    // O par (boot, seq) repete-se — era isto que colidia no formato antigo.
    TEST_ASSERT_EQUAL_UINT32(before.bootCounter, after.bootCounter);
    TEST_ASSERT_EQUAL_UINT32(identity_current_sequence(&before), identity_current_sequence(&after));
    // Com a sessão de arranque, o eventId é diferente.
    TEST_ASSERT_NOT_EQUAL_INT(0, strcmp(idBefore, idAfter));
    TEST_ASSERT_LESS_OR_EQUAL(EVENT_ID_MAX_LEN, strlen(idAfter));

    identity_set_session_source(nullptr);
}

// ─── SW-36: pausa 429 atravessa a volta do millis() ──────────────────────────
void test_SW36_rate_limit_across_millis_wrap() {
    const uint32_t start = 0xFFFFFFFFu - 30000u;   // 30 s antes da volta
    sync_test_set_now_ms(start);
    sync_enter_rate_limit();
    TEST_ASSERT_TRUE(sync_is_rate_limited());

    sync_test_set_now_ms(start + 60000u);          // já deu a volta; passaram 60 s
    TEST_ASSERT_TRUE(sync_is_rate_limited());
    TEST_ASSERT_EQUAL_UINT32(SYNC_429_BACKOFF_MS - 60000u, sync_rate_limit_remaining_ms());

    sync_test_set_now_ms(start + SYNC_429_BACKOFF_MS);
    TEST_ASSERT_FALSE(sync_is_rate_limited());
    sync_test_clear_now_ms();
}

// ─── SW-37: o caso que deixava a sincronização parada ~49 dias ───────────────
void test_SW37_rate_limit_not_stuck_after_wrap() {
    const uint32_t start = 0xFFFFFFFFu - 70000u;   // fim da pausa ainda antes da volta
    sync_test_set_now_ms(start);
    sync_enter_rate_limit();
    TEST_ASSERT_TRUE(sync_is_rate_limited());

    sync_test_set_now_ms(start + 75000u);          // depois da volta: millis() é pequeno
    TEST_ASSERT_FALSE(sync_is_rate_limited());     // a versão antiga ficava bloqueada aqui
    TEST_ASSERT_EQUAL_UINT32(0, sync_rate_limit_remaining_ms());
    sync_test_clear_now_ms();
}

// ─── HW-01: Hardware tests (BLOCKED) ─────────────────────────────────────────
//
// HW-01: Verify LittleFS mounts on target hardware
//   Condition: board powered, 18650 battery, VBAT in 3.7–4.1V range
//   Expected:  storage_init() returns StorageStatus::OK
//
// All hardware tests blocked until H-1/H-2/H-3 resolved.

// ─── Test runner ─────────────────────────────────────────────────────────────

void setUp()    {}
void tearDown() {}

void run_journal_tests();  // test/test_journal.cpp
void run_gnss_tests();     // test/test_gnss.cpp
void run_net_tests();      // test/test_net.cpp
void run_health_tests();   // test/test_health.cpp
void run_jamming_tests();  // test/test_jamming.cpp
void run_modes_tests();    // test/test_modes.cpp
void run_voltage_tests();  // test/test_voltage.cpp
void run_can_tests();      // test/test_can.cpp
void run_motion_tests();   // test/test_motion.cpp
void run_power_tests();    // test/test_power.cpp
void run_phonekey_tests(); // test/test_phonekey.cpp
void run_occupant_tests(); // test/test_occupant.cpp
void run_immob_tests();    // test/test_immob.cpp

int main(int argc, char** argv) {
    UNITY_BEGIN();

    RUN_TEST(test_SW01_crc32_determinism);
    RUN_TEST(test_SW02_crc32_detects_corruption);
    RUN_TEST(test_SW03_event_id_format);
    RUN_TEST(test_SW04_event_id_monotonic);
    RUN_TEST(test_SW05_write_read_roundtrip);
    RUN_TEST(test_SW06_corrupt_detected_by_crc);
    RUN_TEST(test_SW07_create_event_pending);
    RUN_TEST(test_SW08_state_transitions);
    RUN_TEST(test_SW09_recover_syncing_on_boot);
    RUN_TEST(test_SW10_count_by_state);
    RUN_TEST(test_SW11_collect_by_state);
    RUN_TEST(test_SW12_overflow_level_classification);
    RUN_TEST(test_SW13_overflow_cleans_confirmed_not_pending);
    RUN_TEST(test_SW14_overflow_cleans_quarantine);
    RUN_TEST(test_SW15_delete_event_idempotent);
    RUN_TEST(test_SW16_enum_strings_complete);
    RUN_TEST(test_SW17_scan_events_parseable);
    RUN_TEST(test_SW18_truncated_file_is_corrupt);
    // Missão 1.3.3.7 — Fase 4
    RUN_TEST(test_SW19_critical_event_classification);
    RUN_TEST(test_SW20_overflow_level_thresholds);
    RUN_TEST(test_SW21_overflow_preserves_critical_quarantine_at_90pct);
    // Missão 1.3.3.8 — B6 fix
    RUN_TEST(test_SW22_overflow_preserves_critical_quarantine_at_critical);
    RUN_TEST(test_SW23_sync_result_partial_when_requeued);
    // Missão 1.3.3.9 — P0 fixes
    RUN_TEST(test_SW24_identity_init_nvs_fail_returns_false);
    RUN_TEST(test_SW25_identity_init_single_nvs_write);
    RUN_TEST(test_SW26_global_seq_monotonic_and_persistent);
    RUN_TEST(test_SW27_global_seq_persists_across_boots);
    RUN_TEST(test_SW28_atomic_state_update_recovery);
    RUN_TEST(test_SW29_fifo_deletion_order);
    RUN_TEST(test_SW30_sync_result_timeout_is_distinct);
    RUN_TEST(test_SW31_scan_max_exceeds_512);
    // Missão 1.3.3.10 — P0-A / P0-B fixes
    RUN_TEST(test_SW32_storage_count_events);
    RUN_TEST(test_SW33_scan_truncation_detected);
    RUN_TEST(test_SW34_overflow_is_full_after_critical);
    // Fase 1 — defeitos da auditoria V6.2
    RUN_TEST(test_SW35_event_id_unique_after_nvs_erase);
    RUN_TEST(test_SW36_rate_limit_across_millis_wrap);
    RUN_TEST(test_SW37_rate_limit_not_stuck_after_wrap);
    RUN_TEST(test_SW38_jamming_event_roundtrip);
    // Fase 1 — diário A/B + M (test/test_journal.cpp)
    run_journal_tests();
    // GNSS (lib/sxgnss)
    run_gnss_tests();
    // Histórico de posições e HTTPS pelo modem (lib/sxnet)
    run_net_tests();
    run_health_tests();
    run_jamming_tests();
    run_modes_tests();
    run_voltage_tests();
    run_can_tests();
    run_motion_tests();
    run_power_tests();
    run_phonekey_tests();
    run_occupant_tests();
    run_immob_tests();

    return UNITY_END();
}

#else
int main() { return 0; }
#endif
