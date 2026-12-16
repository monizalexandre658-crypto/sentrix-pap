#include "sxn_https.h"
#include <string.h>
#include <stdio.h>
#include <stdlib.h>

namespace sxn {

using sxg::AtResult;

const char* netResultStr(NetResult r) {
    switch (r) {
        case NetResult::OK: return "OK";
        case NetResult::NOT_REGISTERED: return "NOT_REGISTERED";
        case NetResult::AT_ERROR: return "AT_ERROR";
        case NetResult::TIMEOUT: return "TIMEOUT";
        case NetResult::BAD_URL: return "BAD_URL";
        case NetResult::BAD_TOKEN: return "BAD_TOKEN";
        case NetResult::TOO_LARGE: return "TOO_LARGE";
        case NetResult::OVERFLOW: return "OVERFLOW";
        case NetResult::NO_RESPONSE: return "NO_RESPONSE";
    }
    return "?";
}

bool isSafeToken(const char* t) {
    if (!t || !*t || strlen(t) > 200) return false;
    for (const char* p = t; *p; ++p) {
        const char c = *p;
        const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
                        c == '.' || c == '_' || c == '~' || c == '+' || c == '/' || c == '=' || c == '-';
        if (!ok) return false;
    }
    return true;
}

static NetResult fromAt(AtResult r) {
    switch (r) {
        case AtResult::OK: return NetResult::OK;
        case AtResult::TIMEOUT: return NetResult::TIMEOUT;
        case AtResult::OVERFLOW: return NetResult::OVERFLOW;
        default: return NetResult::AT_ERROR;
    }
}

NetResult ModemHttps::simple(const char* cmd, uint32_t timeoutMs) {
    return fromAt(at_.command(cmd, nullptr, nullptr, 0, timeoutMs));
}

// Lê linhas até uma começar por prefix (URC), dentro do prazo.
bool ModemHttps::waitFor(const char* prefix, char* line, size_t cap, uint32_t timeoutMs) {
    const uint32_t start = io_.nowMs();
    for (;;) {
        const uint32_t el = io_.nowMs() - start;
        if (el >= timeoutMs) return false;
        if (!io_.readLine(line, cap, timeoutMs - el)) return false;
        if (strncmp(line, prefix, strlen(prefix)) == 0) return true;
    }
}

// Registado: +CEREG/+CGREG com estado 1 (rede própria) ou 5 (roaming).
static bool registeredStat(const char* line) {
    const char* c = strchr(line, ',');
    if (!c) return false;
    const int st = atoi(c + 1);
    return st == 1 || st == 5;
}

NetResult ModemHttps::ensureDataSession() {
    if (!cfg_.apn) return NetResult::AT_ERROR;
    for (const char* p = cfg_.apn; *p; ++p) if (*p == '"' || *p == '\r' || *p == '\n') return NetResult::AT_ERROR;
    char cmd[96], line[96];
    snprintf(cmd, sizeof(cmd), "AT+CGDCONT=1,\"IP\",\"%s\"", cfg_.apn);
    NetResult r = simple(cmd);
    if (r != NetResult::OK) return r;
    bool reg = false;
    if (at_.command("AT+CEREG?", "+CEREG:", line, sizeof(line), 3000) == AtResult::OK && registeredStat(line)) reg = true;
    if (!reg && at_.command("AT+CGREG?", "+CGREG:", line, sizeof(line), 3000) == AtResult::OK && registeredStat(line)) reg = true;
    if (!reg) return NetResult::NOT_REGISTERED;
    if (at_.command("AT+CGATT?", "+CGATT:", line, sizeof(line), 3000) == AtResult::OK && strstr(line, "1")) return NetResult::OK;
    return simple("AT+CGATT=1", 30000);
}

NetResult ModemHttps::configureTls() {
    char cmd[96];
    NetResult r;
    if ((r = simple("AT+CSSLCFG=\"sslversion\",0,3")) != NetResult::OK) return r;   // só TLS 1.2
    if ((r = simple("AT+CSSLCFG=\"authmode\",0,1")) != NetResult::OK) return r;     // verificar o servidor
    snprintf(cmd, sizeof(cmd), "AT+CSSLCFG=\"cacert\",0,\"%s\"", cfg_.caCertName);
    if ((r = simple(cmd)) != NetResult::OK) return r;
    return simple("AT+CSSLCFG=\"enableSNI\",0,1");
}

NetResult ModemHttps::uploadCaCert(const char* pem, size_t len) {
    if (!pem || len == 0 || len > 8192 || strncmp(pem, "-----BEGIN CERTIFICATE-----", 27) != 0) return NetResult::AT_ERROR;
    char cmd[96], line[64];
    snprintf(cmd, sizeof(cmd), "AT+CCERTDOWN=\"%s\",%u", cfg_.caCertName, (unsigned)len);
    io_.writeLine(cmd);
    if (!waitFor(">", line, sizeof(line), 5000)) return NetResult::TIMEOUT;
    io_.writeRaw(pem, len);
    if (!waitFor("OK", line, sizeof(line), 10000)) return NetResult::TIMEOUT;
    return NetResult::OK;
}

NetResult ModemHttps::postJson(const char* url, const char* bearer, const char* body, size_t bodyLen,
                               int* httpStatus, char* resp, size_t respCap) {
    *httpStatus = 0;
    if (resp && respCap) resp[0] = '\0';
    if (!url || strncmp(url, "https://", 8) != 0 || strlen(url) > 200) return NetResult::BAD_URL;
    for (const char* p = url; *p; ++p) if (*p == '"' || *p == '\r' || *p == '\n' || *p == ' ') return NetResult::BAD_URL;
    if (!isSafeToken(bearer)) return NetResult::BAD_TOKEN;
    if (bodyLen == 0 || bodyLen > 65536) return NetResult::TOO_LARGE;

    char cmd[320], line[160];
    // Uma sessão HTTP antiga (por exemplo, depois de um corte) impede o HTTPINIT: termina-se e repete-se.
    if (simple("AT+HTTPINIT") != NetResult::OK) {
        simple("AT+HTTPTERM");
        NetResult r = simple("AT+HTTPINIT");
        if (r != NetResult::OK) return r;
    }
    NetResult result = NetResult::OK;
    do {
        snprintf(cmd, sizeof(cmd), "AT+HTTPPARA=\"URL\",\"%s\"", url);
        if ((result = simple(cmd)) != NetResult::OK) break;
        if ((result = simple("AT+HTTPPARA=\"CONTENT\",\"application/json\"")) != NetResult::OK) break;
        snprintf(cmd, sizeof(cmd), "AT+HTTPPARA=\"USERDATA\",\"Authorization: Bearer %s\"", bearer);
        if ((result = simple(cmd)) != NetResult::OK) break;
        if ((result = simple("AT+HTTPPARA=\"SSLCFG\",0")) != NetResult::OK) break;

        // Corpo: o modem pede-o com DOWNLOAD.
        snprintf(cmd, sizeof(cmd), "AT+HTTPDATA=%u,10000", (unsigned)bodyLen);
        io_.writeLine(cmd);
        if (!waitFor("DOWNLOAD", line, sizeof(line), 5000)) { result = NetResult::TIMEOUT; break; }
        io_.writeRaw(body, bodyLen);
        if (!waitFor("OK", line, sizeof(line), 10000)) { result = NetResult::TIMEOUT; break; }

        // Pedido: OK imediato, depois o resultado chega como +HTTPACTION: 1,<estado>,<tamanho>.
        if ((result = simple("AT+HTTPACTION=1")) != NetResult::OK) break;
        if (!waitFor("+HTTPACTION:", line, sizeof(line), cfg_.actionTimeoutMs)) { result = NetResult::TIMEOUT; break; }
        int method = -1, status = 0; long total = -1;
        if (sscanf(line, "+HTTPACTION: %d,%d,%ld", &method, &status, &total) != 3 || method != 1) { result = NetResult::NO_RESPONSE; break; }
        *httpStatus = status;
        if (total <= 0 || !resp || respCap == 0) break;
        if ((size_t)total >= respCap) { result = NetResult::OVERFLOW; break; }

        // Leitura do corpo da resposta.
        snprintf(cmd, sizeof(cmd), "AT+HTTPREAD=0,%ld", total);
        io_.writeLine(cmd);
        if (!waitFor("+HTTPREAD:", line, sizeof(line), 10000)) { result = NetResult::TIMEOUT; break; }
        size_t used = 0, lines = 0;
        bool done = false;
        char chunk[256];
        const uint32_t start = io_.nowMs();
        while (!done) {
            const uint32_t el = io_.nowMs() - start;
            if (el >= 10000 || !io_.readLine(chunk, sizeof(chunk), 10000 - el)) { result = NetResult::TIMEOUT; break; }
            if (strncmp(chunk, "+HTTPREAD: 0", 12) == 0) { done = true; break; }
            const size_t cl = strlen(chunk);
            if (used + cl + 1 > respCap) { result = NetResult::OVERFLOW; break; }
            memcpy(resp + used, chunk, cl); used += cl; resp[used] = '\0'; ++lines;
        }
        if (result != NetResult::OK) break;
        if (!waitFor("OK", line, sizeof(line), 5000)) { result = NetResult::TIMEOUT; break; }
        // Corpo incompleto? As linhas chegam sem \r\n, por isso o lido pode ficar até 2 B por linha abaixo do total.
        if ((long)used > total || (long)(used + 2 * lines) < total) { result = NetResult::NO_RESPONSE; break; }
    } while (false);
    simple("AT+HTTPTERM");
    return result;
}

}  // namespace sxn
