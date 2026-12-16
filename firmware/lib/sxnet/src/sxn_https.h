#pragma once
// SentriX — HTTPS pela pilha interna do modem SIM7600 (comandos AT), sem bibliotecas novas no ESP32.
//
// Segurança:
//   - só aceita URLs https://; TLS 1.2; o modem verifica o certificado do servidor contra a CA carregada
//     no módulo (authmode 1) — os dados que passam pela operadora vão cifrados;
//   - o token do dispositivo vai só no cabeçalho Authorization e nunca é escrito em registos; um token com
//     caracteres fora de [A-Za-z0-9._~+/=-] é recusado (impede injetar cabeçalhos);
//   - respostas maiores do que o buffer são recusadas (OVERFLOW), nunca truncadas em silêncio.
//
// Sequência AT (manual AT do SIM7600 — PRESSUPOSTOS A VALIDAR NA PLACA: sintaxe e respostas exatas):
//   AT+CGDCONT=1,"IP","<apn>"   AT+CGATT?   AT+CEREG? / AT+CGREG?
//   AT+CSSLCFG="sslversion",0,3   AT+CSSLCFG="authmode",0,1   AT+CSSLCFG="cacert",0,"<ca>"   AT+CSSLCFG="enableSNI",0,1
//   AT+HTTPINIT   AT+HTTPPARA="URL","https://..."   AT+HTTPPARA="CONTENT","application/json"
//   AT+HTTPPARA="USERDATA","Authorization: Bearer <token>"   AT+HTTPPARA="SSLCFG",0
//   AT+HTTPDATA=<n>,<ms> → DOWNLOAD → <corpo> → OK
//   AT+HTTPACTION=1 → OK ... +HTTPACTION: 1,<estado>,<tamanho>
//   AT+HTTPREAD=0,<n> → +HTTPREAD: <n> / <dados> / +HTTPREAD: 0 / OK      AT+HTTPTERM

#include <stdint.h>
#include <stddef.h>
#include <sxg_modem.h>

namespace sxn {

// Porta do modem com escrita de dados em bruto (o corpo do pedido, sem \r no fim).
class IModemIo : public sxg::IAtPort {
public:
    virtual void writeRaw(const char* data, size_t len) = 0;
};

enum class NetResult : uint8_t { OK, NOT_REGISTERED, AT_ERROR, TIMEOUT, BAD_URL, BAD_TOKEN, TOO_LARGE, OVERFLOW, NO_RESPONSE };
const char* netResultStr(NetResult r);

struct HttpsConfig {
    const char* apn = "";
    const char* caCertName = "sx_ca.pem";    // nome do ficheiro da CA no módulo (carregado no aprovisionamento)
    uint32_t actionTimeoutMs = 60000;        // ligação TLS + pedido + resposta
};

class ModemHttps {
public:
    ModemHttps(IModemIo& io, const HttpsConfig& cfg) : io_(io), at_(io), cfg_(cfg) {}

    // Contexto de dados e registo na rede (4G ou, em recurso, 2G/3G).
    NetResult ensureDataSession();
    // Parâmetros TLS do contexto SSL 0 (idempotente).
    NetResult configureTls();
    // POST JSON. Em OK, *httpStatus tem o código HTTP e resp o corpo (terminado em '\0').
    NetResult postJson(const char* url, const char* bearer, const char* body, size_t bodyLen,
                       int* httpStatus, char* resp, size_t respCap);
    // Aprovisionamento: carrega a CA (PEM) no módulo com AT+CCERTDOWN.
    NetResult uploadCaCert(const char* pem, size_t len);

private:
    NetResult simple(const char* cmd, uint32_t timeoutMs = 5000);
    bool waitFor(const char* prefix, char* line, size_t cap, uint32_t timeoutMs);
    IModemIo& io_;
    sxg::GnssModem at_;     // reutiliza o envio de comandos (com a lista de comandos proibidos)
    HttpsConfig cfg_;
};

bool isSafeToken(const char* t);

}  // namespace sxn
