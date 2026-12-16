#pragma once

// ── Backend ───────────────────────────────────────────────────────────────────
// Endpoint: POST {BACKEND_BASE_URL}/api/telemetry/sync-events
// Auth:     Authorization: Bearer {DEVICE_TOKEN}
#define BACKEND_BASE_URL        "http://192.168.1.100:3000"   // TODO: update to production URL
#define SYNC_EVENTS_PATH        "/api/telemetry/sync-events"
#define BACKEND_TIMEOUT_MS      15000
#define PROTOCOL_VERSION        "1.0"
#define FIRMWARE_VERSION        "0.6.0-dev"   // enviado no relatório de saúde
#define HEARTBEAT_PATH          "/api/telemetry/heartbeat"
#define MODE_PATH               "/api/telemetry/mode"        // motor de modos (etapa 3)
#define NVS_NS_MODE             "sxmode"                     // último modo recebido (sobrevive a reinícios)
#define MODE_RESP_MAX           1536                         // resposta do modo (com a lista "phoneKeys")

// ── Sensores do veículo (etapa 4) ────────────────────────────────────────────
// DESLIGADOS POR DEFEITO: só ligar depois de confirmar os pinos e o circuito na placa real.
// Para compilar com eles ligados sem mexer aqui: -DSENSE_VOLTAGE_ENABLED=1 / -DSENSE_CAN_ENABLED=1.
//
// Tensão do veículo: divisor 100 kΩ / 18 kΩ (16 V → 2,44 V; 20 V → 3,05 V) para uma entrada só de leitura do
// ADC1 (o ADC2 não funciona com o Wi-Fi ligado). PROPOSTA, POR CONFIRMAR: pino, resistências, proteção
// (díodo zener de 3,3 V e condensador de 100 nF na entrada) e o fusível do lado dos 12 V.
#ifndef SENSE_VOLTAGE_ENABLED
#define SENSE_VOLTAGE_ENABLED   0
#endif
#define VOLTAGE_ADC_PIN         34          // POR CONFIRMAR (entrada só de leitura, ADC1)
#define VOLTAGE_DIV_R1_OHM      100000UL    // POR CONFIRMAR (lado dos 12 V)
#define VOLTAGE_DIV_R2_OHM      18000UL     // POR CONFIRMAR (lado da massa)
#define VOLTAGE_SAMPLE_MS       100         // 10 amostras por segundo
#define VOLTAGE_OVERSAMPLE      64          // leituras do ADC por amostra (contra o ruído)

// CAN só de escuta: controlador TWAI do ESP32 + transcetor SN65HVD230 (3,3 V). O controlador fica em
// LISTEN_ONLY: nunca transmite nem confirma tramas na rede do carro. POR CONFIRMAR: pinos e ligação
// (ficha OBD, pinos 6 = CAN-H e 14 = CAN-L, ou fios do carro).
#ifndef SENSE_CAN_ENABLED
#define SENSE_CAN_ENABLED       0
#endif
#define CAN_TX_PIN              32          // POR CONFIRMAR (o TWAI exige um pino de TX mesmo em escuta)
#define CAN_RX_PIN              33          // POR CONFIRMAR

// Acelerómetro LIS3DH (I2C): movimento, inclinação, pancada; acorda o ESP32 do sono pela linha INT1.
// POR CONFIRMAR: pinos I2C livres na placa, endereço (0x18 com SA0 à massa, 0x19 com SA0 a 3,3 V) e INT1
// num pino RTC (o único tipo que acorda do sono profundo).
#ifndef SENSE_MOTION_ENABLED
#define SENSE_MOTION_ENABLED    0
#endif
#define I2C_SDA_PIN             21          // POR CONFIRMAR
#define I2C_SCL_PIN             22          // POR CONFIRMAR
#define LIS3DH_I2C_ADDR         0x18        // POR CONFIRMAR
#define LIS3DH_INT1_PIN         39          // POR CONFIRMAR (pino RTC, só de leitura)
#define MOTION_SAMPLE_MS        40          // 25 amostras por segundo

// Interruptor da caixa (abrir/arrancar o dispositivo): normalmente fechado à massa, pull-up EXTERNO de
// 10 kΩ a 3,3 V (os pinos 34–39 não têm pull-up interno). Caixa aberta = nível alto. Acorda do sono.
#ifndef SENSE_TAMPER_ENABLED
#define SENSE_TAMPER_ENABLED    0
#endif
#define TAMPER_PIN              36          // POR CONFIRMAR (pino RTC; ver se a placa o usa para outra coisa)

// Sono profundo: DESLIGADO POR DEFEITO. Só ligar depois de medir o consumo e testar o despertar na placa.
#ifndef POWER_SLEEP_ENABLED
#define POWER_SLEEP_ENABLED     0
#endif
#define POWER_CHECK_MS          5000        // decide se pode dormir a cada 5 s

// Telemóvel do dono como chave (Bluetooth, fase 2): DESLIGADO POR DEFEITO. Só ligar depois de testar na placa
// o consumo, a memória livre com Wi-Fi + Bluetooth e a app. Com o sono profundo ligado, o Bluetooth para enquanto
// o ESP32 dorme (o telemóvel volta a provar a presença quando ele acordar).
#ifndef PHONEKEY_ENABLED
#define PHONEKEY_ENABLED        0
#endif
// "Ninguém fica para trás" (radar de presença de 24 GHz por UART + temperatura do habitáculo por I2C):
// DESLIGADO POR DEFEITO. O sensor ainda não foi comprado; a lógica (lib/sxsense/sxs_occupant) está testada em nativo.
// POR CONFIRMAR na bancada: pinos da UART, baud (256000 no LD2410), pino OUT do radar como fonte de despertar
// e o sensor de temperatura.
#ifndef OCCUPANT_ENABLED
#define OCCUPANT_ENABLED        0
#endif
#define OCCUPANT_RADAR_RX_PIN   -1          // POR CONFIRMAR
#define OCCUPANT_RADAR_TX_PIN   -1          // POR CONFIRMAR
#define OCCUPANT_RADAR_BAUD     256000      // POR CONFIRMAR com o módulo
#define OCCUPANT_RADAR_OUT_PIN  -1          // POR CONFIRMAR (sinal de presença, acorda o ESP32)
#define OCCUPANT_UPDATE_MS      1000
// Imobilizador (só o arranque; lib/sxsense/sxs_immob): DESLIGADO POR DEFEITO. O relé ainda não foi comprado.
// Relé biestável (mantém o estado sem energia) com duas bobinas: um impulso em SET bloqueia, em RESET liberta.
// Liga-se APENAS no fio do motor de arranque (nunca na bomba de combustível nem na ignição).
// POR CONFIRMAR na bancada: modelo do relé, driver das bobinas, pinos, duração do impulso e o fio do arranque
// em cada carro (montagem feita por um técnico).
#ifndef IMMOB_ENABLED
#define IMMOB_ENABLED           0
#endif
#define IMMOB_SET_PIN           -1          // POR CONFIRMAR (bobina "bloquear")
#define IMMOB_RESET_PIN         -1          // POR CONFIRMAR (bobina "libertar")
#define IMMOB_PULSE_MS          50          // POR CONFIRMAR com a ficha do relé
#define IMMOB_UPDATE_MS         1000
#define NVS_NS_IMMOB            "sximmob"                    // estado do relé e anulação local (sobrevive a reinícios)
#define NVS_NS_PHONEKEY         "sxkey"                      // telemóveis autorizados (sobrevive a reinícios)
#define PHONEKEY_CHALLENGE_MS   5000        // desafio novo a cada 5 s (igual ao prazo de validade)
#define PHONEKEY_UPDATE_MS      1000        // regras (ignição, movimento, GNSS) a cada segundo
#define PHONEKEY_FIX_MAX_AGE_MS 3000        // posição GNSS mais velha do que isto não conta
// UUID do serviço e das características (a app usa os mesmos; ver lib/sxkey/src/sxk_wire.h).
#define PHONEKEY_BLE_SERVICE_UUID   "7a1c0001-5e3b-4c8a-9d2f-53454e545258"
#define PHONEKEY_BLE_CHALLENGE_UUID "7a1c0002-5e3b-4c8a-9d2f-53454e545258"
#define PHONEKEY_BLE_PROOF_UUID     "7a1c0003-5e3b-4c8a-9d2f-53454e545258"

// ── Device token — provisioned at manufacturing ───────────────────────────────
// Store in NVS key "cfg/token" at provisioning time.
// This define is a fallback for development only.
#define DEV_DEVICE_TOKEN        ""  // empty = read from NVS

// ── WiFi (PoC only — production uses SIM7600G-H modem) ───────────────────────
#define WIFI_SSID               ""  // set via NVS "cfg/wifi_ssid"
#define WIFI_PASSWORD           ""  // set via NVS "cfg/wifi_pass"
#define WIFI_CONNECT_TIMEOUT_MS 20000

// ── Modem SIM7600G-H (LILYGO T-SIM7600G-H R2) ─────────────────────────────────
// PINOS E TEMPOS A CONFIRMAR com o esquema da revisão da placa antes do primeiro teste físico.
#define MODEM_TX_PIN            27
#define MODEM_RX_PIN            26
#define MODEM_PWRKEY_PIN        4
#define MODEM_POWER_ON_PIN      12
#define MODEM_BAUD              115200
#define MODEM_PWRKEY_PULSE_MS   500
#define MODEM_BOOT_TIMEOUT_MS   20000

// ── Histórico de posições e envio pelo modem (HTTPS) ──────────────────────────
#define POS_DIR                     "/lfs/pos"
#define POS_UPLINK_INTERVAL_MS      60000       // envio normal: a cada 60 s, se houver posições por enviar
#define POS_UPLINK_MAX_BACKOFF_MS   300000      // espera máxima depois de falhas seguidas
#define POS_UPLINK_MAX_BATCHES      4           // até 4 lotes (200 posições) por ciclo
#define NVS_KEY_SERVER_URL          "url"       // cfg/url: base HTTPS do servidor (ex.: https://api.exemplo.pt)
#define NVS_KEY_APN                 "apn"       // cfg/apn: APN do cartão SIM

// ── GNSS ──────────────────────────────────────────────────────────────────────
#define GNSS_TICK_INTERVAL_MS   1000            // leitura da posição a cada 1 s

// ── LittleFS ──────────────────────────────────────────────────────────────────
#define LFS_MOUNT_POINT         "/lfs"
#define LFS_PARTITION_LABEL     "events"
#define LFS_EVENTS_DIR          "/lfs/ev"
#define LFS_MAX_OPEN_FILES      5
// format_if_mount_failed is ALWAYS false — see Missão 1.3.3.5 prohibition
#define LFS_FORMAT_ON_FAIL      false

// ── Event file format ─────────────────────────────────────────────────────────
// File: /lfs/ev/{seqNum:08X}.bin
// Layout: MAGIC(4) + LENGTH(4) + CRC32(4) + JSON(N) + MAGIC_END(4)
#define EVENT_MAGIC             0x534E5458u  // 'SNTX'
#define EVENT_MAGIC_END         0x454E4420u  // 'END '
#define EVENT_HEADER_SIZE       12           // MAGIC(4) + LENGTH(4) + CRC32(4)
#define EVENT_FOOTER_SIZE       4            // MAGIC_END(4)
#define EVENT_MAX_JSON_SIZE     2048         // max JSON content per event

// ── NVS namespaces and keys ───────────────────────────────────────────────────
#define NVS_NS_SYS              "sys"
#define NVS_KEY_BOOT_CNT        "boot_cnt"      // uint32: monotonic boot counter (1 write/boot)
#define NVS_KEY_GLOBAL_SEQ      "global_seq"    // uint32: monotonic event sequence (1 write/event)
// NVS_KEY_SEQ_BLOCK and NVS_KEY_SEQ_CURRENT removed in Missão 1.3.3.9 (P0-2 fix):
//   seqBlock is now derived from bootCounter (not persisted); seqCurrent is replaced
//   by global_seq which is never reset between boots, eliminating the 3-write problem.
#define NVS_KEY_MOUNT_FAILS     "mount_fails"   // uint32: LittleFS mount failures
#define NVS_KEY_DISCARD_CNT     "discard_cnt"   // uint32: events discarded by overflow
#define NVS_KEY_CORRUPT_CNT     "corrupt_cnt"   // uint32: corrupt events detected

#define NVS_NS_CFG              "cfg"
#define NVS_KEY_SERIAL          "serial"        // string: device serial number
#define NVS_KEY_TOKEN           "token"         // string: Bearer token for backend
#define NVS_KEY_WIFI_SSID       "wifi_ssid"     // string: WiFi SSID (PoC)
#define NVS_KEY_WIFI_PASS       "wifi_pass"     // string: WiFi password (PoC)

#define NVS_NS_STORAGE          "storage"
#define NVS_KEY_STORAGE_DEGRADED "degraded"     // uint8: 1 if in degraded mode

// ── Sync ──────────────────────────────────────────────────────────────────────
#define SYNC_BATCH_SIZE         20              // events per sync request (max 100)
#define SYNC_INTERVAL_MS        30000           // normal sync interval
#define SYNC_WARN_INTERVAL_MS   10000           // sync interval when storage > 70%
#define SYNC_RETRY_DELAY_MS     5000            // delay between retries
#define SYNC_MAX_RETRIES        3
#define SYNC_429_BACKOFF_MS     61000           // wait after HTTP 429 (rate limit window = 60s)

// ── Overflow thresholds ───────────────────────────────────────────────────────
// Percentages of used space triggering overflow actions.
// PENDING and SYNCING are NEVER eliminated at any level.
// Critical QUARANTINE events are NEVER auto-deleted at ANY level (P0-3 fix, Missão 1.3.3.9).
#define OVERFLOW_WARN_PCT                    70   // warning + faster sync
#define OVERFLOW_CLEAN_CONFIRMED_PCT         80   // eliminate CONFIRMED (FIFO)
#define OVERFLOW_CLEAN_QUARANTINE_PCT        90   // eliminate non-critical QUARANTINE + CONFIRMED
// OVERFLOW_CLEAN_CRITICAL_QUARANTINE_PCT (95%) removed in Missão 1.3.3.9:
//   Critical security events (TAMPER, THEFT_BUTTON, etc.) in QUARANTINE state must
//   never be automatically deleted. At 95%+ storage is handled by CLEAN_QUARANTINE
//   (non-critical only) + faster sync; at 100% by overflow_handle_critical (still
//   protects critical QUARANTINE — only CORRUPT + non-critical QUARANTINE + CONFIRMED deleted).
#define OVERFLOW_CRITICAL_PCT               100   // critical protocol

// ── Event ID ──────────────────────────────────────────────────────────────────
// Format: "{serial}-{bootCounter:08X}-{seqCurrent:08X}"
// Regex accepted by backend: /^[^\s]{1,128}$/
#define EVENT_ID_MAX_LEN        128

// ── Sequence numbering ────────────────────────────────────────────────────────
// Global sequence (NVS_KEY_GLOBAL_SEQ) is monotonically increasing across all boots.
// It replaced the seqBlock+seqCurrent+SEQ_BLOCK_SIZE scheme (Missão 1.3.3.9 P0-2 fix).
// No per-boot counter reset; no overflow block allocation needed.
