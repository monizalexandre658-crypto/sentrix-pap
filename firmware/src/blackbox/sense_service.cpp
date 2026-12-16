#include "sense_service.h"
#include "config.h"
#include <stdio.h>
#include <string.h>
#include <sxs_voltage.h>
#include <sxs_can.h>
#include <sxs_motion.h>
#include <sxn_modes.h>

using namespace sxs;

static VoltageMonitor g_voltage;
static ObdSessionDetector g_obd;
static bool g_voltageOn = false;
static bool g_canOn = false;
static MotionMonitor g_motion;
static TamperMonitor g_tamper;
static bool g_motionOn = false;
static bool g_tamperOn = false;

uint32_t sense_last_activity_ms() { return g_motionOn ? g_motion.lastActivityMs() : 0; }

// Estado de "parado" para a deteção de bloqueio (atualizado a cada amostra do acelerómetro).
static bool g_motionMoving = false;
static bool g_parkedRun = false;
static uint32_t g_parkedSinceMs = 0;
static uint32_t g_lastMotionOkMs = 0;
static bool g_motionEverOk = false;
static const uint32_t MOTION_FRESH_MS = 2000;

bool sense_vehicle_context(uint32_t now, bool* ignitionOn, bool* moving, uint32_t* parkedForMs) {
    if (!g_voltageOn || !g_motionOn || !g_motionEverOk || (uint32_t)(now - g_lastMotionOkMs) > MOTION_FRESH_MS) return false;
    const int ign = sense_ignition_state();
    if (ign < 0) return false;
    if (ignitionOn) *ignitionOn = ign == 1;
    if (moving) *moving = g_motionMoving;
    if (parkedForMs) *parkedForMs = g_parkedRun ? (uint32_t)(now - g_parkedSinceMs) : 0;
    return true;
}
bool sense_tamper_open() { return g_tamperOn && g_tamper.open(); }
bool sense_obd_session_active() { return g_canOn && g_obd.inSession(); }

int32_t sense_supply_mv() { return g_voltageOn ? g_voltage.supplyMv() : -1; }

int sense_ignition_state() {
    if (!g_voltageOn || !g_voltage.hasReading() || !g_voltage.powered()) return -1;
    return g_voltage.ignitionOn() ? 1 : 0;
}

#ifndef NATIVE_TEST
#include <Arduino.h>
#include "driver/twai.h"
#include <Wire.h>
#include "event_store.h"
#include "health_report.h"
#include "mode_service.h"
#include "immob_service.h"

static uint32_t g_lastSampleMs = 0;
static uint32_t g_lastCanTickMs = 0;
static uint32_t g_lastMotionMs = 0;
static uint32_t g_lastTamperMs = 0;
static int g_lastIgnition = -1;
static void record(DeviceIdentity* id, EventType type, const char* metaJson, uint32_t now);
static void canStop();

// ── LIS3DH (registos do datasheet ST; A CONFIRMAR NA PLACA) ──
static bool lisWrite(uint8_t reg, uint8_t v) {
    Wire.beginTransmission(LIS3DH_I2C_ADDR);
    Wire.write(reg); Wire.write(v);
    return Wire.endTransmission() == 0;
}
static bool lisRead(uint8_t reg, uint8_t* buf, size_t n) {
    Wire.beginTransmission(LIS3DH_I2C_ADDR);
    Wire.write((uint8_t)(reg | (n > 1 ? 0x80 : 0x00)));     // bit 7: incremento automático do endereço
    if (Wire.endTransmission(false) != 0) return false;
    if (Wire.requestFrom((int)LIS3DH_I2C_ADDR, (int)n) != (int)n) return false;
    for (size_t i = 0; i < n; ++i) buf[i] = (uint8_t)Wire.read();
    return true;
}
static bool lisBegin() {
    Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);
    uint8_t who = 0;
    if (!lisRead(0x0F, &who, 1) || who != 0x33) { Serial.printf("[ACEL] LIS3DH nao encontrado (WHO_AM_I=0x%02X)\n", who); return false; }
    // Modo acordado: 25 Hz, alta resolução 12 bits, ±2 g (1 mg por unidade), BDU.
    bool ok = lisWrite(0x20, 0x37) && lisWrite(0x23, 0x88);
    // Sem interrupções enquanto acordado (a interrupção só se arma antes de dormir).
    ok = ok && lisWrite(0x22, 0x00) && lisWrite(0x30, 0x00);
    uint8_t src; lisRead(0x31, &src, 1);                      // limpa uma interrupção antiga (acordou por ela)
    return ok;
}
static bool lisReadMg(Accel* a) {
    uint8_t b[6];
    if (!lisRead(0x28, b, 6)) return false;
    a->x = (int16_t)((int16_t)(b[0] | (b[1] << 8)) >> 4);
    a->y = (int16_t)((int16_t)(b[2] | (b[3] << 8)) >> 4);
    a->z = (int16_t)((int16_t)(b[4] | (b[5] << 8)) >> 4);
    return true;
}
// Antes de dormir: baixo consumo a 10 Hz e INT1 quando |a| passar ~80 mg em qualquer eixo (filtro passa-alto,
// para ignorar a gravidade). A interrupção fica presa até ser lida (o ESP32 lê-a ao acordar).
static bool lisArmWake() {
    bool ok = lisWrite(0x20, 0x2F)            // 10 Hz, baixo consumo, XYZ
           && lisWrite(0x21, 0x01)            // passa-alto para a interrupção 1
           && lisWrite(0x23, 0x80)            // BDU, ±2 g (16 mg por unidade em baixo consumo)
           && lisWrite(0x22, 0x40)            // interrupção 1 no pino INT1
           && lisWrite(0x24, 0x08)            // interrupção presa até ser lida
           && lisWrite(0x32, 5)               // limiar: 5 × 16 mg = 80 mg
           && lisWrite(0x33, 0)               // duração mínima
           && lisWrite(0x30, 0x2A);           // OU de X, Y, Z acima do limiar
    uint8_t tmp; lisRead(0x26, &tmp, 1);      // REFERENCE: repõe o filtro
    lisRead(0x31, &tmp, 1);                   // limpa
    return ok;
}

static void motionTick(DeviceIdentity* id, bool allowEvents, uint32_t now) {
    if ((uint32_t)(now - g_lastMotionMs) < MOTION_SAMPLE_MS) return;
    g_lastMotionMs = now;
    const int ign = sense_ignition_state();
    if (g_lastIgnition == 1 && ign == 0) g_motion.resetReference();   // estacionou: nova posição de referência
    g_lastIgnition = ign;
    Accel a;
    if (!lisReadMg(&a)) return;
    const MotionOutput o = g_motion.update(now, a, ign);
    g_motionEverOk = true;
    g_lastMotionOkMs = now;
    g_motionMoving = o.moving;
    if (ign == 0 && !o.moving) {
        if (!g_parkedRun) { g_parkedRun = true; g_parkedSinceMs = now; }
    } else {
        g_parkedRun = false;
    }
    if (o.event == MotionKind::NONE || !allowEvents) return;
    const bool alert = mode_service_policy(now).alertOnMovement;
    char meta[192];
    const int w = snprintf(meta, sizeof(meta), "{\"source\":\"ACCEL\",\"kind\":\"%s\",\"tiltDeg\":%.1f,\"peakMg\":%ld}",
                           motionKindStr(o.event), (double)o.tiltDeg, (long)o.peakMg);
    if (w < 0 || (size_t)w >= sizeof(meta) || !appendModeAlert(meta, sizeof(meta), sxn::modeStr(mode_service_mode(now)), alert))
        meta[0] = '\0';
    record(id, EventType::MOVEMENT_DETECTED, meta, now);
}

static void tamperTick(DeviceIdentity* id, bool allowEvents, uint32_t now) {
    if ((uint32_t)(now - g_lastTamperMs) < 50) return;
    g_lastTamperMs = now;
    const TamperEvent e = g_tamper.update(now, digitalRead(TAMPER_PIN) == HIGH);
    if (e != TamperEvent::OPENED || !allowEvents) return;
    char meta[128] = "{\"source\":\"CASE_SWITCH\"}";
    // Abrir ou arrancar o dispositivo nunca é normal: alerta em qualquer modo.
    if (!appendModeAlert(meta, sizeof(meta), sxn::modeStr(mode_service_mode(now)), true)) meta[0] = '\0';
    record(id, EventType::TAMPER_DETECTED, meta, now);
}

uint64_t sense_prepare_sleep() {
    uint64_t mask = 0;
    if (g_motionOn && lisArmWake()) mask |= (1ULL << LIS3DH_INT1_PIN);
    if (g_tamperOn) mask |= (1ULL << TAMPER_PIN);
    if (g_canOn) canStop();
    return mask;
}
static BitrateProbe g_probe;

static void record(DeviceIdentity* id, EventType type, const char* metaJson, uint32_t now) {
    const int64_t ts = device_utc_now_ms(now);
    if (ts <= 0) { Serial.printf("[SENSORES] %s sem hora valida: nao registado\n", eventTypeStr(type)); return; }
    EventCreateParams p;
    p.type = type;
    p.deviceTimestampMs = ts;
    p.metadataJson = metaJson && metaJson[0] ? metaJson : nullptr;
    uint32_t fileSeq = 0;
    const StoreResult r = event_store_create(id, &p, &fileSeq);
    Serial.printf("[SENSORES] %s %s registado=%d fileSeq=%u\n", eventTypeStr(type), metaJson ? metaJson : "", (int)r, (unsigned)fileSeq);
}

// ── Tensão ──
static int32_t readSupplyMv() {
    uint32_t sum = 0;
    for (int i = 0; i < VOLTAGE_OVERSAMPLE; ++i) sum += analogReadMilliVolts(VOLTAGE_ADC_PIN);   // mV calibrados (eFuse)
    const uint32_t pinMv = sum / VOLTAGE_OVERSAMPLE;
    return (int32_t)((uint64_t)pinMv * (VOLTAGE_DIV_R1_OHM + VOLTAGE_DIV_R2_OHM) / VOLTAGE_DIV_R2_OHM);
}

static void voltageTick(DeviceIdentity* id, bool allowEvents, uint32_t now) {
    if ((uint32_t)(now - g_lastSampleMs) < VOLTAGE_SAMPLE_MS) return;
    g_lastSampleMs = now;
    const VoltageOutput o = g_voltage.update(now, readSupplyMv());
    // Imobilizador: uma porta aberta depois de desligar mostra que o condutor saiu (mesmo sem registar eventos).
    if (o.event == VoltageEvent::ACCESS_SUSPECTED) immob_service_note_access(now);
    if (o.event == VoltageEvent::NONE || !allowEvents) return;
    const sxn::ModePolicy pol = mode_service_policy(now);
    EventType type; bool alert;
    switch (o.event) {
        case VoltageEvent::IGNITION_ON:      type = EventType::IGNITION_ON;      alert = pol.alertOnIgnition; break;
        case VoltageEvent::IGNITION_OFF:     type = EventType::IGNITION_OFF;     alert = false; break;
        case VoltageEvent::POWER_LOST:       type = EventType::POWER_LOST;       alert = pol.alertOnPower; break;
        case VoltageEvent::POWER_RECOVERED:  type = EventType::POWER_RECOVERED;  alert = false; break;
        default:                             type = EventType::ACCESS_SUSPECTED; alert = pol.alertOnAccess; break;
    }
    char meta[192];
    int w = o.event == VoltageEvent::ACCESS_SUSPECTED
        ? snprintf(meta, sizeof(meta), "{\"source\":\"VOLTAGE\",\"supplyMv\":%ld,\"baselineMv\":%ld,\"dropMv\":%ld}",
                   (long)o.fastMv, (long)o.baselineMv, (long)o.dropMv)
        : snprintf(meta, sizeof(meta), "{\"source\":\"VOLTAGE\",\"supplyMv\":%ld}", (long)o.fastMv);
    if (w < 0 || (size_t)w >= sizeof(meta) || !appendModeAlert(meta, sizeof(meta), sxn::modeStr(mode_service_mode(now)), alert))
        meta[0] = '\0';
    record(id, type, meta, now);
}

// ── CAN ──
static void canStop() { twai_stop(); twai_driver_uninstall(); }

static twai_timing_config_t timingFor(uint32_t bitrate) {
    switch (bitrate) {
        case 1000000: { twai_timing_config_t t = TWAI_TIMING_CONFIG_1MBITS(); return t; }
        case 250000:  { twai_timing_config_t t = TWAI_TIMING_CONFIG_250KBITS(); return t; }
        case 125000:  { twai_timing_config_t t = TWAI_TIMING_CONFIG_125KBITS(); return t; }
        default:      { twai_timing_config_t t = TWAI_TIMING_CONFIG_500KBITS(); return t; }
    }
}

static bool canStart(uint32_t bitrate) {
    // LISTEN_ONLY: o controlador nunca transmite (nem confirmações nem tramas de erro).
    twai_general_config_t g = TWAI_GENERAL_CONFIG_DEFAULT((gpio_num_t)CAN_TX_PIN, (gpio_num_t)CAN_RX_PIN, TWAI_MODE_LISTEN_ONLY);
    g.alerts_enabled = TWAI_ALERT_BUS_ERROR;
    twai_timing_config_t t = timingFor(bitrate);
    twai_filter_config_t f = TWAI_FILTER_CONFIG_ACCEPT_ALL();
    if (twai_driver_install(&g, &t, &f) != ESP_OK) return false;
    if (twai_start() != ESP_OK) { twai_driver_uninstall(); return false; }
    Serial.printf("[CAN] so de escuta a %lu bit/s\n", (unsigned long)bitrate);
    return true;
}


static void canTick(DeviceIdentity* id, bool allowEvents, uint32_t now) {
    uint32_t alerts = 0;
    if (twai_read_alerts(&alerts, 0) == ESP_OK && (alerts & TWAI_ALERT_BUS_ERROR)) g_probe.onBusError();
    twai_message_t m;
    for (int i = 0; i < 64 && twai_receive(&m, 0) == ESP_OK; ++i) {
        g_probe.onFrame();
        CanFrame f;
        f.id = m.identifier; f.extended = m.extd; f.dlc = m.data_length_code > 8 ? 8 : m.data_length_code;
        memcpy(f.data, m.data, f.dlc);
        const ObdOutput o = g_obd.onFrame(now, f);
        if ((o.event == ObdEvent::STARTED || o.event == ObdEvent::ESCALATED) && allowEvents) {
            char meta[256];
            const bool alert = mode_service_policy(now).alertOnObd;
            if (buildObdMetadata(o, sense_ignition_state(), meta, sizeof(meta)) == 0 ||
                !appendModeAlert(meta, sizeof(meta), sxn::modeStr(mode_service_mode(now)), alert)) meta[0] = '\0';
            record(id, EventType::OBD_SESSION_DETECTED, meta, now);
        }
    }
    if ((uint32_t)(now - g_lastCanTickMs) >= 1000) {
        g_lastCanTickMs = now;
        const ObdOutput e = g_obd.tick(now);
        if (e.event == ObdEvent::ENDED)
            Serial.printf("[CAN] sessao de diagnostico terminada: %lu pedidos, %lu s\n", (unsigned long)e.frames, (unsigned long)(e.durationMs / 1000));
        if (g_probe.tick(now)) { canStop(); g_canOn = canStart(g_probe.bitrate()); }
    }
}

void sense_service_begin(uint32_t now) {
#if SENSE_VOLTAGE_ENABLED
    analogSetPinAttenuation(VOLTAGE_ADC_PIN, ADC_11db);   // até ~3,1 V no pino
    g_voltageOn = true;
    g_lastSampleMs = now;
    Serial.println("[SENSORES] tensao do veiculo ligada");
#endif
#if SENSE_MOTION_ENABLED
    g_motionOn = lisBegin();
    g_lastMotionMs = now;
    if (g_motionOn) Serial.println("[ACEL] LIS3DH ligado");
#endif
#if SENSE_TAMPER_ENABLED
    pinMode(TAMPER_PIN, INPUT);        // pull-up externo (34–39 não têm interno)
    g_tamperOn = true;
#endif
#if SENSE_CAN_ENABLED
    g_probe.begin(now);
    g_canOn = canStart(g_probe.bitrate());
    g_lastCanTickMs = now;
    if (!g_canOn) Serial.println("[CAN] controlador nao arrancou");
#endif
    (void)now;
}

void sense_service_tick(DeviceIdentity* id, bool allowEvents, uint32_t now) {
    if (g_voltageOn) voltageTick(id, allowEvents, now);
    if (g_canOn) canTick(id, allowEvents, now);
    if (g_motionOn) motionTick(id, allowEvents, now);
    if (g_tamperOn) tamperTick(id, allowEvents, now);
}

#else  // NATIVE_TEST: sem ADC nem CAN; a lógica é testada em lib/sxsense.

void sense_service_begin(uint32_t) {
    (void)g_obd; (void)g_canOn; (void)g_motion; (void)g_tamper;
    (void)g_motionMoving; (void)g_parkedRun; (void)g_parkedSinceMs; (void)g_lastMotionOkMs; (void)g_motionEverOk;
}
uint64_t sense_prepare_sleep() { return 0; }
void sense_service_tick(DeviceIdentity*, bool, uint32_t) {}

#endif
