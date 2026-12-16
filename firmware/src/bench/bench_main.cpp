// SentriX — firmware de BANCADA (primeiro arranque da placa). Só compila no ambiente [env:bench]
// (-DSENTRIX_BENCH); nos outros ambientes este ficheiro fica vazio.
//
// Para que serve: confirmar o hardware e medir tempos antes da receção automática de aparelhos.
//   1. LED da placa (GPIO12, segundo a LilyGo) pisca 3 vezes.
//   2. Identificador de fábrica do chip (MAC) e a série que se calcularia a partir dele.
//   3. Liga o modem pelo PWRKEY (GPIO4) e mede quanto tempo até responder a "AT".
//   4. Cartão SIM, sinal, registo na rede móvel (tempo), operador e tipo de rede.
//   5. Pedido HTTPS a https://api.sentrixguard.pt/health pelo modem (tempo e código HTTP).
//   6. Resumo com os tempos. Depois fica em modo "ponte": o que se escreve no monitor série vai para o modem.
//
// Não grava nada na memória do aparelho e não envia dados de nenhum cliente.
// Alimentação na bancada: USB-A -> USB-C numa fonte de pelo menos 2 A, SIM posto ANTES de ligar, antenas ligadas,
// SEM bateria (bloqueadores H-1..H-3 do platformio.ini).

#ifdef SENTRIX_BENCH

#include <Arduino.h>
#include <esp_mac.h>

#ifndef BENCH_APN
#define BENCH_APN ""          // vazio = usa o APN automático do cartão
#endif

static const int LED_PIN = 12;      // BOARD_LED_PIN da LilyGo (T-SIM7600X)
static const int PWRKEY_PIN = 4;    // BOARD_PWRKEY_PIN
static const int MODEM_RX = 26;
static const int MODEM_TX = 27;
static const char* HEALTH_URL = "https://api.sentrixguard.pt/health";

static char g_resp[1024];
static uint32_t g_t0 = 0;

static uint32_t since() { return millis() - g_t0; }

static void blink(int times, int onMs, int offMs) {
    for (int i = 0; i < times; i++) {
        digitalWrite(LED_PIN, HIGH);
        delay(onMs);
        digitalWrite(LED_PIN, LOW);
        delay(offMs);
    }
}

// Envia um comando e lê até "OK", "ERROR" ou o texto 'until' (se dado). Devolve true se encontrou OK/until.
static bool at(const char* cmd, uint32_t timeoutMs = 2000, const char* until = nullptr, bool echo = true) {
    while (Serial1.available()) Serial1.read();
    Serial1.print(cmd);
    Serial1.print("\r\n");
    size_t n = 0;
    g_resp[0] = '\0';
    const uint32_t start = millis();
    while (millis() - start < timeoutMs) {
        while (Serial1.available() && n < sizeof(g_resp) - 1) {
            g_resp[n++] = (char)Serial1.read();
            g_resp[n] = '\0';
        }
        if (until && strstr(g_resp, until)) break;
        if (!until && (strstr(g_resp, "\r\nOK\r\n") || strstr(g_resp, "OK\r\n") == g_resp)) break;
        if (strstr(g_resp, "ERROR")) break;
        delay(10);
    }
    if (echo) {
        Serial.printf("[%7lu ms] > %s\n", (unsigned long)since(), cmd);
        // Resposta numa linha legível.
        for (char* p = g_resp; *p; p++) if (*p == '\r') *p = ' ';
        Serial.printf("            < %s\n", g_resp);
    }
    if (until) return strstr(g_resp, until) != nullptr;
    return strstr(g_resp, "OK") != nullptr && strstr(g_resp, "ERROR") == nullptr;
}

// +CREG: 0,1 / +CEREG: 0,5 -> registado (1 = casa, 5 = roaming).
static bool registered(const char* tag) {
    const char* p = strstr(g_resp, tag);
    if (!p) return false;
    p = strchr(p, ',');
    if (!p) return false;
    const int stat = atoi(p + 1);
    return stat == 1 || stat == 5;
}

static void derivedSerial(const uint8_t mac[6], char* out, size_t len) {
    // Proposta: SX- + 8 caracteres base32 (sem I, L, O, U) a partir dos 6 bytes do MAC + 1 de controlo.
    static const char* A = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    uint64_t v = 0;
    for (int i = 0; i < 6; i++) v = (v << 8) | mac[i];
    char body[11];
    for (int i = 9; i >= 0; i--) { body[i] = A[v & 31]; v >>= 5; }
    body[10] = '\0';
    unsigned sum = 0;
    for (int i = 0; i < 10; i++) sum = sum * 31 + (unsigned)body[i];
    snprintf(out, len, "SX-%.5s-%.5s%c", body, body + 5, A[sum % 32]);
}

void setup() {
    g_t0 = millis();
    Serial.begin(115200);
    delay(1500);
    Serial.println();
    Serial.println("==================== SentriX — BANCADA ====================");

    // 1) LED
    pinMode(LED_PIN, OUTPUT);
    Serial.println("[1] LED GPIO12: deve piscar 3 vezes agora.");
    blink(3, 300, 300);

    // 2) Identidade do chip
    uint8_t mac[6] = {};
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    char serial[24];
    derivedSerial(mac, serial, sizeof(serial));
    Serial.printf("[2] MAC de fábrica: %02X:%02X:%02X:%02X:%02X:%02X  -> série proposta: %s\n",
                  mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], serial);

    // 3) Modem
    Serial1.begin(115200, SERIAL_8N1, MODEM_RX, MODEM_TX);
    pinMode(PWRKEY_PIN, OUTPUT);
    digitalWrite(PWRKEY_PIN, LOW);
    delay(100);
    digitalWrite(PWRKEY_PIN, HIGH);
    delay(500);
    digitalWrite(PWRKEY_PIN, LOW);
    const uint32_t tPower = since();
    Serial.printf("[3] Impulso PWRKEY dado aos %lu ms. A esperar resposta do modem (até 40 s)...\n", (unsigned long)tPower);
    uint32_t tAt = 0;
    while (since() - tPower < 40000) {
        if (at("AT", 1000, nullptr, false)) { tAt = since(); break; }
        delay(500);
    }
    if (!tAt) {
        Serial.println("[3] FALHOU: o modem não respondeu a AT em 40 s. Ver alimentação (2 A), cabo e DIP switch.");
        blink(10, 100, 100);
        return;
    }
    Serial.printf("[3] Modem respondeu %lu ms depois do impulso.\n", (unsigned long)(tAt - tPower));
    at("ATE0");
    at("ATI");
    at("AT+CGMR");

    // 4) SIM e rede
    bool simOk = false;
    for (int i = 0; i < 10 && !simOk; i++) { simOk = at("AT+CPIN?", 2000, "READY"); if (!simOk) delay(1000); }
    Serial.printf("[4] Cartão SIM: %s\n", simOk ? "pronto" : "NÃO PRONTO (sem SIM, PIN ativo ou mal posto)");
    at("AT+CCID");
    if (strlen(BENCH_APN) > 0) {
        char cmd[96];
        snprintf(cmd, sizeof(cmd), "AT+CGDCONT=1,\"IP\",\"%s\"", BENCH_APN);
        at(cmd);
    }
    uint32_t tReg = 0;
    const uint32_t regStart = since();
    while (simOk && since() - regStart < 180000) {
        at("AT+CSQ", 1000, nullptr, false);
        const bool r1 = at("AT+CEREG?", 1000, nullptr, false) && registered("+CEREG:");
        const bool r2 = !r1 && at("AT+CREG?", 1000, nullptr, false) && registered("+CREG:");
        if (r1 || r2) { tReg = since(); break; }
        Serial.printf("[%7lu ms] ainda sem registo na rede...\n", (unsigned long)since());
        delay(2000);
    }
    if (tReg) Serial.printf("[4] Registado na rede %lu ms depois de o modem responder.\n", (unsigned long)(tReg - tAt));
    else Serial.println("[4] FALHOU: sem registo na rede em 3 minutos (sinal, antena LTE, cartão ou operador).");
    at("AT+CSQ");
    at("AT+COPS?");
    at("AT+CPSI?");

    // 5) HTTPS pelo modem
    uint32_t tHttp = 0;
    int httpCode = -1;
    if (tReg) {
        at("AT+CGATT?");
        at("AT+HTTPTERM", 2000);   // pode dar ERROR se não havia sessão: normal
        const uint32_t h0 = since();
        if (at("AT+HTTPINIT", 5000)) {
            char cmd[160];
            snprintf(cmd, sizeof(cmd), "AT+HTTPPARA=\"URL\",\"%s\"", HEALTH_URL);
            at(cmd);
            if (at("AT+HTTPACTION=0", 60000, "+HTTPACTION:")) {
                const char* p = strstr(g_resp, "+HTTPACTION:");
                if (p) { p = strchr(p, ','); if (p) httpCode = atoi(p + 1); }
                tHttp = since() - h0;
            }
            at("AT+HTTPREAD=0,200", 5000);
            at("AT+HTTPTERM");
        }
    }

    // 6) Resumo
    Serial.println("==================== RESUMO ====================");
    Serial.printf("Série proposta (do chip): %s\n", serial);
    Serial.printf("Modem responde:  %lu ms após o impulso\n", (unsigned long)(tAt - tPower));
    Serial.printf("SIM:             %s\n", simOk ? "pronto" : "falhou");
    if (tReg) Serial.printf("Registo na rede: %lu ms após o modem responder\n", (unsigned long)(tReg - tAt));
    else Serial.println("Registo na rede: falhou");
    if (httpCode >= 0) Serial.printf("HTTPS /health:   código %d em %lu ms\n", httpCode, (unsigned long)tHttp);
    else Serial.println("HTTPS /health:   não feito ou falhou");
    Serial.printf("Total desde o arranque: %lu ms\n", (unsigned long)since());
    Serial.println("Modo ponte: escreva comandos AT no monitor série (ex.: AT+CSQ).");
    Serial.println("================================================");
    if (httpCode == 200) blink(3, 100, 100); else blink(2, 800, 400);
}

void loop() {
    while (Serial.available()) Serial1.write(Serial.read());
    while (Serial1.available()) Serial.write(Serial1.read());
}

#endif  // SENTRIX_BENCH
