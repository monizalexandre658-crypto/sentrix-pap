#pragma once
// SentriX — histórico de posições na caixa negra (LittleFS, /lfs/pos) e envio pelo 4G/2G com HTTPS.
//
// Configuração (NVS "cfg"): "url" = base HTTPS do servidor (ex.: https://api.exemplo.pt), "apn" = APN do SIM.
// O token é o mesmo do envio de eventos (NVS "cfg/token").
// A CA do servidor tem de estar carregada no modem com o nome sx_ca.pem (aprovisionamento).
// Só existe por completo na compilação para o ESP32 — AINDA NÃO COMPILADO nem testado na placa.

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <sxg_gnss.h>

bool position_uplink_init();                   // depois de storage_init()
void position_uplink_record(const sxg::GnssFix& fix);
void position_uplink_tick(uint32_t nowMs);     // chamar no loop(); decide sozinho quando enviar
uint32_t position_uplink_pending();

// Dados móveis configurados e modem pronto (não garante que a rede esteja disponível neste momento).
bool position_uplink_net_available();
// POST JSON por HTTPS para <url do servidor><path>, usado também pelo envio de eventos (sync.cpp).
// true = houve resposta HTTP (o código vem em *httpStatus); false = falha de transporte.
bool position_uplink_post(const char* path, const char* body, size_t len, int* httpStatus, char* resp, size_t cap);
