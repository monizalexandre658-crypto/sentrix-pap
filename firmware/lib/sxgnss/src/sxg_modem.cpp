#include "sxg_modem.h"
#include <string.h>
#include <ctype.h>

namespace sxg {

static const uint32_t QUERY_TIMEOUT_MS = 2000;
static const uint32_t START_TIMEOUT_MS = 5000;

// Compara sem maiúsculas/minúsculas e ignorando espaços: "at + clbs=1" também é recusado.
static void normalize(const char* in, char* out, size_t len) {
    size_t j = 0;
    for (size_t i = 0; in[i] && j + 1 < len; ++i) {
        if (in[i] == ' ' || in[i] == '\t') continue;
        out[j++] = (char)toupper((unsigned char)in[i]);
    }
    out[j] = '\0';
}

bool isForbiddenCommand(const char* cmd) {
    if (!cmd) return true;
    char n[96];
    normalize(cmd, n, sizeof(n));
    static const char* const BLOCKED[] = {
        "+CLBS", "+CASSISTLOC", "+CGPSURL", "+CGPSSSL", "+CGPSMSB", "+CGPSMSA", "+CGPSXD",
    };
    for (const char* b : BLOCKED) if (strstr(n, b)) return true;   // cobre +CLBSCFG, +CGPSXDAUTO, ...
    if (strstr(n, "+CGPSXE=1")) return true;                        // ligar o XTRA (assistência por descarga)
    // AT+CGPS=1,<modo>: só o modo 1 (standalone) é permitido.
    const char* g = strstr(n, "+CGPS=1");
    if (g && strncmp(g, "+CGPS=1,1", 9) != 0) return true;
    return false;
}

static bool isFinal(const char* l, AtResult* r) {
    if (strcmp(l, "OK") == 0) { *r = AtResult::OK; return true; }
    if (strcmp(l, "ERROR") == 0 || strncmp(l, "+CME ERROR", 10) == 0) { *r = AtResult::ERROR; return true; }
    return false;
}

AtResult GnssModem::command(const char* cmd, const char* expectPrefix, char* resp, size_t respLen, uint32_t timeoutMs) {
    if (isForbiddenCommand(cmd)) return AtResult::REFUSED;
    if (resp && respLen) resp[0] = '\0';
    port_.writeLine(cmd);
    const uint32_t start = port_.nowMs();
    bool captured = false;
    char line[256];   // maior do que qualquer resposta aceite: uma linha mais longa é OVERFLOW, não truncada
    for (;;) {
        const uint32_t el = port_.nowMs() - start;
        if (el >= timeoutMs) return AtResult::TIMEOUT;
        if (!port_.readLine(line, sizeof(line), timeoutMs - el)) return AtResult::TIMEOUT;
        if (line[0] == '\0' || strcmp(line, cmd) == 0) continue;     // linha vazia ou eco do comando
        AtResult r;
        if (isFinal(line, &r)) return r;
        if (expectPrefix && !captured && strncmp(line, expectPrefix, strlen(expectPrefix)) == 0) {
            if (resp && respLen) {
                if (strlen(line) >= respLen) return AtResult::OVERFLOW;
                strcpy(resp, line);
            }
            captured = true;
        }
    }
}

AtResult GnssModem::start() {
    AtResult r = command("AT+CGPS=1,1", nullptr, nullptr, 0, START_TIMEOUT_MS);
    if (r != AtResult::ERROR) return r;
    // ERROR também é o que o módulo responde quando o GNSS já está ligado: confirmar o estado e o modo.
    char st[64];
    AtResult q = command("AT+CGPS?", "+CGPS:", st, sizeof(st), QUERY_TIMEOUT_MS);
    if (q != AtResult::OK) return q;
    char n[64];
    normalize(st, n, sizeof(n));
    return strcmp(n, "+CGPS:1,1") == 0 ? AtResult::OK : AtResult::ERROR;
}

AtResult GnssModem::stop() {
    return command("AT+CGPS=0", nullptr, nullptr, 0, START_TIMEOUT_MS);
}

AtResult GnssModem::query(GnssFix* fix, ParseResult* parsed) {
    char line[160];
    AtResult r = command("AT+CGNSSINFO", "+CGNSSINFO:", line, sizeof(line), QUERY_TIMEOUT_MS);
    if (r != AtResult::OK) return r;
    *parsed = line[0] ? parseCgnssinfo(line, fix) : ParseResult::MALFORMED;
    return AtResult::OK;
}

}  // namespace sxg
