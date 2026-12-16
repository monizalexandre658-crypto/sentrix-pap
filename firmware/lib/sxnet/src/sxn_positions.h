#pragma once
// SentriX — histórico de posições no dispositivo e envio em lote para POST /api/telemetry/sync.
//
// Armazenamento (à prova de cortes de energia, sem reescrever registos):
//   - segmentos só acrescentados: <dir>/<primeiroSeq:08X>.pos, cada um com até SEGMENT_RECORDS registos de 40 B;
//   - cada registo tem CRC32; um registo incompleto ou corrompido (corte a meio) é ignorado na leitura e o
//     segmento é fechado (as posições seguintes vão para um segmento novo, para nunca escrever desalinhado);
//   - <dir>/ack guarda o maior seq já resolvido pelo servidor, escrito de forma atómica (ficheiro temporário +
//     renomear); um corte deixa o valor antigo, e o pior que acontece é reenviar posições (o servidor
//     reconhece-as como "duplicate");
//   - quando o espaço acaba (MAX_SEGMENTS), apaga-se o segmento mais antigo e contam-se as posições perdidas.
//
// positionId = <utcMs em hex>-<seq em hex>: único por dispositivo, mesmo que a memória seja apagada (inclui a
// hora GNSS), e dentro do formato aceite pelo backend ([a-zA-Z0-9_-], até 64 caracteres).

#include <stdint.h>
#include <stddef.h>
#include <sxg_gnss.h>

namespace sxn {

// ── Sistema de ficheiros abstrato (LittleFS na placa; memória nos testes) ──
class IPosFs {
public:
    virtual ~IPosFs() {}
    virtual bool append(const char* path, const uint8_t* data, size_t len) = 0;
    virtual bool readFile(const char* path, uint8_t* buf, size_t cap, size_t* len) = 0;   // false se não existir
    virtual bool writeAtomic(const char* path, const uint8_t* data, size_t len) = 0;      // tudo ou nada
    virtual bool remove(const char* path) = 0;
    // Chama cb(nome) para cada ficheiro de <dir> (só o nome, sem a pasta). Devolve false se a listagem falhar.
    virtual bool list(const char* dir, void (*cb)(const char* name, void* ctx), void* ctx) = 0;
};

static const size_t   RECORD_SIZE = 40;
static const uint32_t SEGMENT_RECORDS = 256;     // 10 KiB por segmento
static const uint32_t MAX_SEGMENTS = 64;         // 16 384 posições (~45 h a uma posição a cada 10 s)
static const size_t   MAX_BATCH = 50;            // posições por pedido (~12 KiB de JSON)

struct PositionRecord {
    uint32_t seq = 0;
    int64_t  utcMs = 0;
    int32_t  latE7 = 0, lonE7 = 0;               // graus × 10^7
    uint16_t hdopX10 = 0;
    uint16_t speedX10 = 0xFFFF;                  // km/h × 10; 0xFFFF = sem valor
    uint16_t courseX10 = 0xFFFF;                 // graus × 10; 0xFFFF = sem valor
    uint16_t accuracyX10 = 0;
    uint8_t  satellites = 0;
    uint8_t  mode = 0;
};

void encodeRecord(const PositionRecord& r, uint8_t out[RECORD_SIZE]);
bool decodeRecord(const uint8_t in[RECORD_SIZE], PositionRecord* r);    // false: magia, versão ou CRC inválidos
PositionRecord fromFix(const sxg::GnssFix& f, uint32_t seq);
void positionId(const PositionRecord& r, char out[32]);
void isoTimestamp(int64_t utcMs, char out[32]);                         // 2026-11-16T10:15:00.000Z

struct QueueStats {
    uint32_t pending = 0;           // posições por confirmar
    uint32_t droppedOverflow = 0;   // apagadas por falta de espaço (desde o arranque)
    uint32_t corrupt = 0;           // registos ilegíveis encontrados
    uint32_t segments = 0;
};

class PositionQueue {
public:
    PositionQueue(IPosFs& fs, const char* dir);
    bool init();                                          // reconstrói o estado a partir dos ficheiros
    bool push(const sxg::GnssFix& fix);                   // grava uma posição (só posições já aceites)
    size_t peek(PositionRecord* out, size_t max);         // as mais antigas por confirmar, por ordem
    bool ack(uint32_t uptoSeq);                           // resolvidas pelo servidor até este seq (inclusive)
    uint32_t ackedSeq() const { return ackSeq_; }
    uint32_t nextSeq() const { return nextSeq_; }
    QueueStats stats();
private:
    bool loadSegments();
    bool writeAck(uint32_t seq);
    void segPath(uint32_t firstSeq, char* out, size_t len) const;
    void removeAckedSegments();
    IPosFs& fs_;
    char dir_[40];
    uint32_t ackSeq_ = 0;
    uint32_t nextSeq_ = 1;
    uint32_t segFirst_[MAX_SEGMENTS + 1];
    uint32_t segLast_[MAX_SEGMENTS + 1];     // último seq válido (0 = vazio)
    uint32_t segCount_[MAX_SEGMENTS + 1];    // registos completos
    bool     segClosed_[MAX_SEGMENTS + 1];
    uint32_t nSeg_ = 0;
    uint32_t dropped_ = 0;
    uint32_t corrupt_ = 0;
};

// ── Pedido e resposta de /api/telemetry/sync ───────────────────────────────
// JSON {"positions":[...]} com os campos aceites pelo backend. Devolve o tamanho, ou 0 se não couber.
size_t buildSyncBody(const PositionRecord* recs, size_t n, char* out, size_t cap);

enum class SyncOutcome : uint8_t { ACKED, NOTHING_ACKED, AUTH_ERROR, RATE_LIMITED, SERVER_ERROR, BAD_RESPONSE, TRANSPORT_ERROR };

// Interpreta a resposta (HTTP 207) e devolve o maior seq do PREFIXO de posições resolvidas definitivamente
// (inserted, duplicate, too_old, ou error de validação). A primeira posição sem resultado (por exemplo,
// erro da base de dados a meio do lote) para o prefixo: essa e as seguintes voltam a ser enviadas.
SyncOutcome interpretSyncResponse(int httpStatus, const char* body, const PositionRecord* recs, size_t n, uint32_t* ackUpto);

}  // namespace sxn
