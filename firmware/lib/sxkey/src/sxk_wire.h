#pragma once
// SentriX — formato das mensagens da chave do telemóvel (Bluetooth e servidor). Sem hardware: testado em nativo.
//
// Bluetooth (serviço GATT do dispositivo; UUID em src/blackbox/config.h):
//   serviço  7a1c0001-5e3b-4c8a-9d2f-53454e545258
//   desafio  7a1c0002-5e3b-4c8a-9d2f-53454e545258 (ler + notificar)
//   prova    7a1c0003-5e3b-4c8a-9d2f-53454e545258 (escrever, com resposta)
//   Nome anunciado: "SentriX-" + 4 últimos caracteres do número de série.
//   Desafio (o dispositivo publica, ler/notificar), 20 bytes:  contador (4, BE) | nonce (16)
//   Prova (o telemóvel escreve), 47 bytes:
//     phoneId (1) | tipo (1: 'P' ou 'A') | flags (1: bit0 posição, bit1 em movimento) | latE7 (4, BE) |
//     lonE7 (4, BE) | precisão m (2, BE) | velocidade dm/s (2, BE) | etiqueta HMAC (32)
//   A etiqueta é calculada pela app sobre a mensagem SXK2 (sxk_phonekey.h) com o desafio atual.
//
// Servidor (resposta de POST /api/telemetry/mode): "phoneKeys": [{"index":1,"presenceSecret":"<b64>",
//   "authSecret":"<b64>"}, …] — lista completa; o dispositivo substitui a que tem. Campo ausente = mantém a lista.
//
// Identificador do dispositivo na mensagem assinada: SHA-256("SXK-DEVICE:" + número de série), 16 primeiros
// bytes (igual ao servidor: phone-key.service.ts deviceKeyId).

#include <stdint.h>
#include <stddef.h>
#include "sxk_phonekey.h"

namespace sxk {

static const size_t CHALLENGE_WIRE_LEN = 20;
static const size_t PROOF_WIRE_LEN = 47;

void encodeChallenge(const Challenge& c, uint8_t out[CHALLENGE_WIRE_LEN]);

struct ProofPacket {
    uint8_t      phoneId = 0;
    ProofKind    kind = ProofKind::PRESENCE;
    PhoneContext ctx;
    uint8_t      tag[TAG_LEN] = {};
};
// false = tamanho errado, tipo desconhecido ou flags com bits reservados.
bool decodeProof(const uint8_t* buf, size_t len, ProofPacket* out);
// Para a app e para os testes: o inverso de decodeProof.
void encodeProof(const ProofPacket& p, uint8_t out[PROOF_WIRE_LEN]);

void deviceIdFromSerial(const char* serial, uint8_t out[DEVICE_ID_LEN]);

// Base64 padrão (com "="). Devolve o número de bytes, ou -1 se inválido ou se não couber.
int base64Decode(const char* in, uint8_t* out, size_t cap);

// Lê "phoneKeys" da resposta do servidor. present=false se o campo não existir (lista mantém-se).
// false = JSON inválido ou entrada inválida (índice fora de 1..255, segredo que não tem 32 bytes): nada muda.
bool parsePhoneKeys(const char* json, size_t len, PhoneKey* out, uint8_t cap, uint8_t* count, bool* present);

// Registo para a NVS (sobrevive a um reinício sem rede), com verificação contra lixo.
struct PhoneKeysRecord {
    uint8_t  magic;                 // 0x6B
    uint8_t  count;
    uint8_t  reserved[2];
    PhoneKey keys[MAX_PHONES];
    uint8_t  check[8];              // SHA-256 truncado de tudo o resto
};
PhoneKeysRecord toRecord(const PhoneKey* keys, uint8_t count);
bool fromRecord(const PhoneKeysRecord& r, PhoneKey* out, uint8_t* count);

// Alerta ao dono para cada evento, consoante o modo (ModePolicy no firmware).
bool keyEventAlert(KeyEvent e, bool alertOnIgnition, bool alertOnMovement);

}  // namespace sxk
