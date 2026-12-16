#include "modem_io.h"
#include "config.h"

#ifndef NATIVE_TEST
#include <Arduino.h>

class UartModemIo : public sxn::IModemIo {
public:
    explicit UartModemIo(HardwareSerial& s) : s_(s) {}
    void writeLine(const char* line) override { s_.print(line); s_.print("\r"); }
    void writeRaw(const char* data, size_t len) override { s_.write((const uint8_t*)data, len); }
    bool readLine(char* buf, size_t len, uint32_t timeoutMs) override {
        size_t n = 0;
        const uint32_t start = millis();
        while (millis() - start < timeoutMs) {
            while (s_.available()) {
                const char c = (char)s_.read();
                if (c == '\r') continue;
                if (c == '\n') { buf[n] = '\0'; return true; }
                // Pedidos de dados do modem chegam sem fim de linha ("> " no CCERTDOWN).
                if (n + 1 < len) buf[n++] = c;
                if (n == 1 && buf[0] == '>') { buf[1] = '\0'; return true; }
            }
            delay(2);
        }
        return false;
    }
    uint32_t nowMs() override { return millis(); }
private:
    HardwareSerial& s_;
};

static UartModemIo g_io(Serial1);
static bool g_ready = false;

sxn::IModemIo& modem_io() { return g_io; }
bool modem_io_ready() { return g_ready; }

void modem_io_power_off() {
    if (g_ready) {
        sxg::GnssModem at(modem_io());
        at.command("AT+CPOF", nullptr, nullptr, 0, 3000);   // desligar ordenado (PRESSUPOSTO A VALIDAR NA PLACA)
    }
    g_ready = false;
    digitalWrite(MODEM_POWER_ON_PIN, LOW);
}

bool modem_io_begin() {
    if (g_ready) return true;
    Serial1.begin(MODEM_BAUD, SERIAL_8N1, MODEM_RX_PIN, MODEM_TX_PIN);
    pinMode(MODEM_POWER_ON_PIN, OUTPUT);
    digitalWrite(MODEM_POWER_ON_PIN, HIGH);
    pinMode(MODEM_PWRKEY_PIN, OUTPUT);
    digitalWrite(MODEM_PWRKEY_PIN, LOW);
    delay(100);
    digitalWrite(MODEM_PWRKEY_PIN, HIGH);      // impulso de ligar (duração A CONFIRMAR no manual do hardware)
    delay(MODEM_PWRKEY_PULSE_MS);
    digitalWrite(MODEM_PWRKEY_PIN, LOW);
    sxg::GnssModem at(g_io);
    const uint32_t start = millis();
    while (millis() - start < MODEM_BOOT_TIMEOUT_MS) {
        if (at.command("AT", nullptr, nullptr, 0, 1000) == sxg::AtResult::OK) { g_ready = true; break; }
        delay(500);
    }
    if (g_ready) at.command("ATE0", nullptr, nullptr, 0, 1000);   // sem eco
    Serial.printf("[MODEM] %s\n", g_ready ? "pronto" : "sem resposta");
    return g_ready;
}

#else  // NATIVE_TEST: sem UART

class NullModemIo : public sxn::IModemIo {
public:
    void writeLine(const char*) override {}
    void writeRaw(const char*, size_t) override {}
    bool readLine(char*, size_t, uint32_t) override { return false; }
    uint32_t nowMs() override { return 0; }
};
static NullModemIo g_null;
sxn::IModemIo& modem_io() { return g_null; }
bool modem_io_ready() { return false; }
void modem_io_power_off() {}
bool modem_io_begin() { return false; }

#endif
