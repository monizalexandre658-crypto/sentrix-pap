#pragma once
// SentriX — UART partilhada do modem SIM7600 (GNSS e dados usam o mesmo módulo e a mesma porta).
// Só um módulo fala com o modem de cada vez: tudo corre no loop() principal, sem tarefas paralelas.
// Só existe na compilação para o ESP32 — AINDA NÃO COMPILADO (plataforma espressif32 por instalar).

#include <sxn_https.h>

// Liga o modem (alimentação + impulso PWRKEY) e espera que responda a "AT". Idempotente.
bool modem_io_begin();
bool modem_io_ready();
// Desliga o modem (AT+CPOF e corte da alimentação), antes do sono profundo. Depois, modem_io_begin() volta a ligá-lo.
void modem_io_power_off();
sxn::IModemIo& modem_io();
