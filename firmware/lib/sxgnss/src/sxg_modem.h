#pragma once
// SentriX — comandos AT do GNSS do SIM7600, sobre uma porta abstrata (UART na placa, simulada nos testes).
//
// Privacidade (decisão do projeto): o GNSS arranca em modo STANDALONE (AT+CGPS=1,1) — a posição é calculada
// só com os satélites. Este módulo RECUSA, antes de enviar, os comandos que pedem ou partilham a posição com
// terceiros (localização por antenas da operadora, servidores SUPL/A-GPS e descargas de assistência):
//   +CLBS, +CLBSCFG, +CASSISTLOC, +CGPSURL, +CGPSSSL, +CGPSMSB, +CGPSMSA, +CGPSXD, +CGPSXDAUTO, +CGPSXE=1
// PRESSUPOSTO A VALIDAR NA PLACA: nomes e respostas exatos destes comandos na versão do firmware do módulo.

#include <stdint.h>
#include <stddef.h>
#include "sxg_gnss.h"

namespace sxg {

class IAtPort {
public:
    virtual ~IAtPort() {}
    virtual void writeLine(const char* line) = 0;                          // envia line + "\r"
    virtual bool readLine(char* buf, size_t len, uint32_t timeoutMs) = 0;   // uma linha sem \r\n; false = tempo esgotado
    virtual uint32_t nowMs() = 0;
};

enum class AtResult : uint8_t { OK, ERROR, TIMEOUT, REFUSED, OVERFLOW };

bool isForbiddenCommand(const char* cmd);

class GnssModem {
public:
    explicit GnssModem(IAtPort& port) : port_(port) {}

    // Envia cmd e lê até OK/ERROR. A primeira linha que começa por expectPrefix (se dado) vai para resp.
    AtResult command(const char* cmd, const char* expectPrefix, char* resp, size_t respLen, uint32_t timeoutMs);

    // Liga o GNSS em modo standalone. Se já estiver ligado (ERROR), confirma com AT+CGPS? e aceita "+CGPS: 1,1".
    AtResult start();
    AtResult stop();

    // Pergunta a posição. AtResult::OK com *parsed = OK/NO_FIX/MALFORMED; sem resposta → TIMEOUT.
    AtResult query(GnssFix* fix, ParseResult* parsed);

private:
    IAtPort& port_;
};

}  // namespace sxg
