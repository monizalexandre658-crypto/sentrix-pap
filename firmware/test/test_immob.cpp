// SentriX — testes nativos do imobilizador (só o arranque), lib/sxsense/sxs_immob. Executados a partir do main()
// de test_blackbox.cpp.

#ifdef NATIVE_TEST

#include <unity.h>
#include <string.h>
#include <sxs_immob.h>

using namespace sxs;

static const uint32_t S = 1000, MIN = 60000;
static const uint32_t T0 = 10 * MIN;   // hora a que a ignição desliga nos cenários

// Pedido do servidor ativo (versão 1), ignição desligada desde T0, parado, sem GNSS.
static ImmobInputs base(uint32_t t) {
    ImmobInputs in;
    in.nowMs = t; in.requested = true; in.requestVersion = 1; in.workshop = false;
    in.ignition = t < T0 ? 1 : 0; in.lastMotionMs = 0; in.hasSpeed = false; in.ownerAuth = false;
    return in;
}

// Corre de segundo a segundo e devolve a primeira ação; *when = hora dessa ação (0 = nenhuma).
static ImmobOutput run(ImmobController& c, uint32_t from, uint32_t to, ImmobInputs (*mk)(uint32_t), uint32_t* when) {
    ImmobOutput o;
    *when = 0;
    for (uint32_t t = from; t <= to; t += S) {
        o = c.update(mk(t));
        if (o.action != ImmobAction::NONE) { *when = t; return o; }
    }
    return o;
}

// IMB1: com porta aberta depois de desligar, bloqueia ao fim de 1 min — nunca antes.
static void test_imb1_lock_after_one_minute_with_door() {
    ImmobController c;
    uint32_t when;
    run(c, T0 - 5 * S, T0 + 10 * S, base, &when);
    TEST_ASSERT_EQUAL_UINT32(0, when);
    c.noteAccess(T0 + 12 * S);                      // o condutor sai
    const ImmobOutput o = run(c, T0 + 11 * S, T0 + 2 * MIN, base, &when);
    TEST_ASSERT_EQUAL(ImmobAction::LOCK, o.action);
    TEST_ASSERT_EQUAL(ImmobReason::RULES, o.reason);
    TEST_ASSERT_TRUE(o.doorOpened);
    TEST_ASSERT_EQUAL_UINT32(T0 + MIN, when);
    TEST_ASSERT_TRUE(c.locked());
}

// IMB2: start-stop — motor desliga no semáforo, ninguém abre a porta: não bloqueia ao fim de 1 min, só aos 5 min.
static void test_imb2_start_stop_no_door_waits_five_minutes() {
    ImmobController c;
    uint32_t when;
    ImmobOutput o = run(c, T0 - 5 * S, T0 + 4 * MIN + 59 * S, base, &when);
    TEST_ASSERT_EQUAL_UINT32(0, when);
    TEST_ASSERT_TRUE(o.arming);
    o = run(c, T0 + 5 * MIN, T0 + 6 * MIN, base, &when);
    TEST_ASSERT_EQUAL(ImmobAction::LOCK, o.action);
    TEST_ASSERT_FALSE(o.doorOpened);
    TEST_ASSERT_EQUAL_UINT32(T0 + 5 * MIN, when);
}

// IMB3: a ignição volta a ligar antes do prazo (semáforo verde): o prazo recomeça do zero.
static ImmobInputs ignBackOn(uint32_t t) {
    ImmobInputs in = base(t);
    if (t >= T0 + 40 * S && t < T0 + 50 * S) in.ignition = 1;
    return in;
}
static void test_imb3_ignition_back_on_resets() {
    ImmobController c;
    uint32_t when;
    c.noteAccess(T0 + 5 * S);                        // porta aberta ANTES de religar: não conta para o novo período
    const ImmobOutput o = run(c, T0 - 5 * S, T0 + 10 * MIN, ignBackOn, &when);
    TEST_ASSERT_EQUAL(ImmobAction::LOCK, o.action);
    TEST_ASSERT_FALSE(o.doorOpened);
    TEST_ASSERT_EQUAL_UINT32(T0 + 50 * S + 5 * MIN, when);
}

// IMB4: ignição desconhecida (sem sensor) nunca bloqueia.
static ImmobInputs ignUnknown(uint32_t t) { ImmobInputs in = base(t); in.ignition = -1; return in; }
static void test_imb4_unknown_ignition_never_locks() {
    ImmobController c;
    uint32_t when;
    c.noteAccess(T0);
    const ImmobOutput o = run(c, T0, T0 + 30 * MIN, ignUnknown, &when);
    TEST_ASSERT_EQUAL_UINT32(0, when);
    TEST_ASSERT_FALSE(o.arming);
    TEST_ASSERT_FALSE(c.locked());
}

// IMB5: movimento recente ou velocidade GNSS (a ser rebocado / a descer) adia o bloqueio.
static ImmobInputs moving(uint32_t t) {
    ImmobInputs in = base(t);
    in.lastMotionMs = t <= T0 + 3 * MIN ? t : T0 + 3 * MIN;     // a mexer-se até T0+3min
    in.hasSpeed = true; in.speedKmh = t <= T0 + 2 * MIN ? 12.0f : 0.0f;
    return in;
}
static void test_imb5_motion_or_speed_delays() {
    ImmobController c;
    uint32_t when;
    c.noteAccess(T0 + S);
    const ImmobOutput o = run(c, T0 - 5 * S, T0 + 10 * MIN, moving, &when);
    TEST_ASSERT_EQUAL(ImmobAction::LOCK, o.action);
    TEST_ASSERT_EQUAL_UINT32(T0 + 4 * MIN, when);                // 1 min depois do último movimento
}

// IMB6: modo Oficina nunca bloqueia.
static ImmobInputs workshop(uint32_t t) { ImmobInputs in = base(t); in.workshop = true; return in; }
static void test_imb6_workshop_never_locks() {
    ImmobController c;
    uint32_t when;
    c.noteAccess(T0 + S);
    run(c, T0 - 5 * S, T0 + 30 * MIN, workshop, &when);
    TEST_ASSERT_EQUAL_UINT32(0, when);
    TEST_ASSERT_FALSE(c.locked());
}

// IMB7: sem pedido do servidor não bloqueia; com o relé bloqueado e o pedido retirado, desbloqueia logo.
static ImmobInputs notRequested(uint32_t t) { ImmobInputs in = base(t); in.requested = false; in.requestVersion = 2; return in; }
static void test_imb7_server_withdraws() {
    ImmobController c;
    uint32_t when;
    run(c, T0 - 5 * S, T0 + 30 * MIN, notRequested, &when);
    TEST_ASSERT_EQUAL_UINT32(0, when);
    ImmobController d;
    d.noteAccess(T0 + S);
    run(d, T0 - 5 * S, T0 + 2 * MIN, base, &when);
    TEST_ASSERT_TRUE(d.locked());
    ImmobInputs in = notRequested(T0 + 3 * MIN);
    in.ignition = 1;                                // desbloquear é sempre possível, mesmo com ignição ligada
    const ImmobOutput o = d.update(in);
    TEST_ASSERT_EQUAL(ImmobAction::UNLOCK, o.action);
    TEST_ASSERT_EQUAL(ImmobReason::SERVER, o.reason);
    TEST_ASSERT_FALSE(d.locked());
}

// IMB8: chave do telemóvel desbloqueia sem rede e anula o pedido dessa versão (não volta a bloquear);
// uma versão nova do servidor volta a valer.
static void test_imb8_phone_key_unlocks_and_cancels() {
    ImmobController c;
    uint32_t when;
    c.noteAccess(T0 + S);
    run(c, T0 - 5 * S, T0 + 2 * MIN, base, &when);
    TEST_ASSERT_TRUE(c.locked());
    ImmobInputs in = base(T0 + 3 * MIN);
    in.ownerAuth = true;
    ImmobOutput o = c.update(in);
    TEST_ASSERT_EQUAL(ImmobAction::UNLOCK, o.action);
    TEST_ASSERT_EQUAL(ImmobReason::PHONE_KEY, o.reason);
    // Mesmo pedido (v1), carro parado com porta: não volta a bloquear.
    c.noteAccess(T0 + 4 * MIN);
    run(c, T0 + 3 * MIN + S, T0 + 30 * MIN, base, &when);
    TEST_ASSERT_EQUAL_UINT32(0, when);
    // Nova versão (v3): volta a valer.
    ImmobInputs v3 = base(T0 + 31 * MIN); v3.requestVersion = 3;
    o = c.update(v3);
    TEST_ASSERT_EQUAL(ImmobAction::LOCK, o.action);
}

// IMB9: prova de dono com o pedido ativo e o relé ainda livre (o dono está no carro): anula e avisa o servidor.
static void test_imb9_owner_present_cancels_before_lock() {
    ImmobController c;
    ImmobInputs in = base(T0 + 30 * S);
    c.update(base(T0 - S)); c.update(base(T0));
    in.ownerAuth = true;
    const ImmobOutput o = c.update(in);
    TEST_ASSERT_EQUAL(ImmobAction::UNLOCK, o.action);
    TEST_ASSERT_EQUAL(ImmobReason::PHONE_KEY, o.reason);
    TEST_ASSERT_FALSE(c.locked());
    uint32_t when;
    c.noteAccess(T0 + MIN);
    run(c, T0 + 31 * S, T0 + 20 * MIN, base, &when);
    TEST_ASSERT_EQUAL_UINT32(0, when);
}

// IMB10: o estado guardado (NVS) sobrevive a um reinício: o relé continua bloqueado, a anulação mantém-se.
static void test_imb10_record_roundtrip() {
    ImmobController c;
    uint32_t when;
    c.noteAccess(T0 + S);
    run(c, T0 - 5 * S, T0 + 2 * MIN, base, &when);
    const ImmobRecord r = c.toRecord();
    TEST_ASSERT_EQUAL_UINT8(1, r.locked);
    TEST_ASSERT_EQUAL_UINT32(1, r.seenVersion);
    ImmobController d;
    d.fromRecord(r);
    TEST_ASSERT_TRUE(d.locked());
    TEST_ASSERT_EQUAL_UINT32(1, d.seenVersion());
    // Depois de reiniciar, sem ignição conhecida, o relé fica bloqueado (não é a ignição que o liberta).
    ImmobInputs in = base(T0 + 3 * MIN); in.ignition = -1;
    TEST_ASSERT_EQUAL(ImmobAction::NONE, d.update(in).action);
    TEST_ASSERT_TRUE(d.locked());
}

// IMB11: leitura do pedido na resposta do servidor e relatório no pedido seguinte.
static void test_imb11_parse_and_report() {
    bool lock = false; uint32_t v = 0;
    const char* r1 = "{\"mode\":\"PROTECTED\",\"phoneKeys\":[],\"immobilizer\":{\"lock\":true,\"version\":7}}";
    TEST_ASSERT_TRUE(parseImmobCommand(r1, strlen(r1), &lock, &v));
    TEST_ASSERT_TRUE(lock);
    TEST_ASSERT_EQUAL_UINT32(7, v);
    const char* r2 = "{\"immobilizer\": { \"version\": 2, \"lock\": false }}";
    TEST_ASSERT_TRUE(parseImmobCommand(r2, strlen(r2), &lock, &v));
    TEST_ASSERT_FALSE(lock);
    TEST_ASSERT_EQUAL_UINT32(2, v);
    const char* bad[] = { "{\"mode\":\"PROTECTED\"}", "{\"immobilizer\":{\"lock\":\"yes\",\"version\":1}}",
                          "{\"immobilizer\":{\"lock\":true}}", "{\"immobilizer\":{\"lock\":true,\"version\":-1}}",
                          "{\"immobilizer\":true}" };
    for (const char* b : bad) TEST_ASSERT_FALSE(parseImmobCommand(b, strlen(b), &lock, &v));

    char body[96] = "{}";
    TEST_ASSERT_TRUE(appendImmobReport(body, sizeof(body), 3, true));
    TEST_ASSERT_EQUAL_STRING("{\"immobAppliedVersion\":3,\"immobLocked\":true}", body);
    strcpy(body, "{\"appliedVersion\":12}");
    TEST_ASSERT_TRUE(appendImmobReport(body, sizeof(body), 0, false));
    TEST_ASSERT_EQUAL_STRING("{\"appliedVersion\":12,\"immobAppliedVersion\":0,\"immobLocked\":false}", body);
    char small[24] = "{\"appliedVersion\":12}";
    TEST_ASSERT_FALSE(appendImmobReport(small, sizeof(small), 1, true));
    TEST_ASSERT_EQUAL_STRING("{\"appliedVersion\":12}", small);
}

void run_immob_tests() {
    RUN_TEST(test_imb1_lock_after_one_minute_with_door);
    RUN_TEST(test_imb2_start_stop_no_door_waits_five_minutes);
    RUN_TEST(test_imb3_ignition_back_on_resets);
    RUN_TEST(test_imb4_unknown_ignition_never_locks);
    RUN_TEST(test_imb5_motion_or_speed_delays);
    RUN_TEST(test_imb6_workshop_never_locks);
    RUN_TEST(test_imb7_server_withdraws);
    RUN_TEST(test_imb8_phone_key_unlocks_and_cancels);
    RUN_TEST(test_imb9_owner_present_cancels_before_lock);
    RUN_TEST(test_imb10_record_roundtrip);
    RUN_TEST(test_imb11_parse_and_report);
}

#endif  // NATIVE_TEST
