#include "sxn_positions.h"
#include <string.h>
#include <stdio.h>
#include <math.h>
#include <stdlib.h>
#include <ArduinoJson.h>

namespace sxn {

static const uint16_t MAGIC = 0x5053;   // "SP"
static const uint8_t VERSION = 1;
static const uint32_t ACK_MAGIC = 0x4B434153;   // "SACK"

static uint32_t crc32(const uint8_t* d, size_t n) {
    uint32_t c = 0xFFFFFFFFu;
    for (size_t i = 0; i < n; ++i) {
        c ^= d[i];
        for (int k = 0; k < 8; ++k) c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1u)));
    }
    return ~c;
}
static void put16(uint8_t* p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void put32(uint8_t* p, uint32_t v) { for (int i = 0; i < 4; ++i) p[i] = (uint8_t)(v >> (8 * i)); }
static void put64(uint8_t* p, uint64_t v) { for (int i = 0; i < 8; ++i) p[i] = (uint8_t)(v >> (8 * i)); }
static uint16_t get16(const uint8_t* p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t get32(const uint8_t* p) { uint32_t v = 0; for (int i = 0; i < 4; ++i) v |= (uint32_t)p[i] << (8 * i); return v; }
static uint64_t get64(const uint8_t* p) { uint64_t v = 0; for (int i = 0; i < 8; ++i) v |= (uint64_t)p[i] << (8 * i); return v; }

// Disposição (40 B, little-endian): magia(2) versão(1) modo(1) seq(4) utcMs(8) lat(4) lon(4) hdop(2)
// velocidade(2) rumo(2) precisão(2) satélites(1) reservado(3) crc32(4)
void encodeRecord(const PositionRecord& r, uint8_t o[RECORD_SIZE]) {
    memset(o, 0, RECORD_SIZE);
    put16(o + 0, MAGIC); o[2] = VERSION; o[3] = r.mode;
    put32(o + 4, r.seq); put64(o + 8, (uint64_t)r.utcMs);
    put32(o + 16, (uint32_t)r.latE7); put32(o + 20, (uint32_t)r.lonE7);
    put16(o + 24, r.hdopX10); put16(o + 26, r.speedX10); put16(o + 28, r.courseX10); put16(o + 30, r.accuracyX10);
    o[32] = r.satellites;
    put32(o + 36, crc32(o, 36));
}

bool decodeRecord(const uint8_t in[RECORD_SIZE], PositionRecord* r) {
    if (get16(in) != MAGIC || in[2] != VERSION) return false;
    if (get32(in + 36) != crc32(in, 36)) return false;
    PositionRecord x;
    x.mode = in[3]; x.seq = get32(in + 4); x.utcMs = (int64_t)get64(in + 8);
    x.latE7 = (int32_t)get32(in + 16); x.lonE7 = (int32_t)get32(in + 20);
    x.hdopX10 = get16(in + 24); x.speedX10 = get16(in + 26); x.courseX10 = get16(in + 28); x.accuracyX10 = get16(in + 30);
    x.satellites = in[32];
    if (x.seq == 0 || x.latE7 < -900000000 || x.latE7 > 900000000 || x.lonE7 < -1800000000 || x.lonE7 > 1800000000) return false;
    *r = x;
    return true;
}

static uint16_t clampX10(float v, float maxV) {
    if (!(v >= 0)) return 0;
    if (v > maxV) v = maxV;
    return (uint16_t)lroundf(v * 10.0f);
}

PositionRecord fromFix(const sxg::GnssFix& f, uint32_t seq) {
    PositionRecord r;
    r.seq = seq; r.utcMs = f.utcMs; r.mode = f.mode;
    r.latE7 = (int32_t)llround(f.latDeg * 1e7); r.lonE7 = (int32_t)llround(f.lonDeg * 1e7);
    r.hdopX10 = f.hasHdop ? clampX10(f.hdop, 6000.0f) : 0;
    r.speedX10 = f.hasSpeed ? clampX10(f.speedKmh, 300.0f) : 0xFFFF;
    r.courseX10 = (f.hasCourse && f.courseDeg >= 0 && f.courseDeg < 360.0f) ? (uint16_t)(f.courseDeg * 10.0f) : 0xFFFF;
    if (r.courseX10 != 0xFFFF && r.courseX10 >= 3600) r.courseX10 = 0xFFFF;
    r.accuracyX10 = clampX10(sxg::estimatedAccuracyM(f), 6000.0f);
    const uint16_t sats = f.satellites();
    r.satellites = (uint8_t)(sats > 255 ? 255 : sats);
    return r;
}

void positionId(const PositionRecord& r, char out[32]) {
    snprintf(out, 32, "%llX-%08lX", (unsigned long long)r.utcMs, (unsigned long)r.seq);
}

void isoTimestamp(int64_t utcMs, char out[32]) {
    // Civil a partir de dias (H. Hinnant), sem gmtime (que não é igual em todas as plataformas).
    int64_t ms = utcMs % 1000; int64_t s = utcMs / 1000;
    if (ms < 0) { ms += 1000; s -= 1; }
    int64_t days = s / 86400; int64_t sod = s % 86400;
    if (sod < 0) { sod += 86400; days -= 1; }
    days += 719468;
    const int64_t era = (days >= 0 ? days : days - 146096) / 146097;
    const unsigned doe = (unsigned)(days - era * 146097);
    const unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    int64_t y = (int64_t)yoe + era * 400;
    const unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const unsigned mp = (5 * doy + 2) / 153;
    const unsigned d = doy - (153 * mp + 2) / 5 + 1;
    const unsigned m = mp < 10 ? mp + 3 : mp - 9;
    if (m <= 2) y += 1;
    if (y < 0 || y > 9999) y = 0;   // fora do formato ISO de 4 dígitos (nunca acontece com hora GNSS válida)
    snprintf(out, 32, "%04d-%02u-%02uT%02u:%02u:%02u.%03uZ", (int)y, m, d,
             (unsigned)(sod / 3600), (unsigned)(sod % 3600 / 60), (unsigned)(sod % 60), (unsigned)ms);
}

// ── Fila ─────────────────────────────────────────────────────────────────────
PositionQueue::PositionQueue(IPosFs& fs, const char* dir) : fs_(fs) {
    strncpy(dir_, dir, sizeof(dir_) - 1); dir_[sizeof(dir_) - 1] = '\0';
}

void PositionQueue::segPath(uint32_t firstSeq, char* out, size_t len) const {
    snprintf(out, len, "%s/%08lX.pos", dir_, (unsigned long)firstSeq);
}

// Buffer de leitura de um segmento (~10 KB). Reservado no heap na primeira utilização e mantido:
// no ESP32 com PSRAM os blocos grandes vão para a PSRAM, poupando a RAM interna (DRAM).
static const size_t SEG_BUF_SIZE = SEGMENT_RECORDS * RECORD_SIZE + RECORD_SIZE;
static uint8_t* segBuf() {
    static uint8_t* p = nullptr;
    if (!p) p = (uint8_t*)malloc(SEG_BUF_SIZE);
    return p;
}

struct ListCtx { uint32_t firsts[MAX_SEGMENTS * 2]; uint32_t n; bool overflow; };
static void collectSeg(const char* name, void* vctx) {
    ListCtx* c = (ListCtx*)vctx;
    size_t l = strlen(name);
    if (l != 12 || strcmp(name + 8, ".pos") != 0) return;
    uint32_t v = 0;
    for (int i = 0; i < 8; ++i) {
        char ch = name[i]; uint32_t dgt;
        if (ch >= '0' && ch <= '9') dgt = ch - '0'; else if (ch >= 'A' && ch <= 'F') dgt = ch - 'A' + 10; else return;
        v = v * 16 + dgt;
    }
    if (v == 0) return;
    if (c->n >= MAX_SEGMENTS * 2) { c->overflow = true; return; }
    c->firsts[c->n++] = v;
}

bool PositionQueue::loadSegments() {
    static ListCtx ctx;
    ctx.n = 0; ctx.overflow = false;
    if (!fs_.list(dir_, collectSeg, &ctx)) return false;
    // Ordenar (inserção: no máximo 128 elementos)
    for (uint32_t i = 1; i < ctx.n; ++i) {
        uint32_t v = ctx.firsts[i]; int j = (int)i - 1;
        while (j >= 0 && ctx.firsts[j] > v) { ctx.firsts[j + 1] = ctx.firsts[j]; --j; }
        ctx.firsts[j + 1] = v;
    }
    uint8_t* const g_segBuf = segBuf();
    if (!g_segBuf) return false;   // sem memória: a fila não arranca (init falha)
    nSeg_ = 0;
    uint32_t maxSeq = 0;
    for (uint32_t i = 0; i < ctx.n; ++i) {
        char p[64]; segPath(ctx.firsts[i], p, sizeof(p));
        size_t len = 0;
        if (!fs_.readFile(p, g_segBuf, SEG_BUF_SIZE, &len)) continue;
        const uint32_t whole = (uint32_t)(len / RECORD_SIZE);
        uint32_t last = 0, cnt = 0;
        bool closed = (len % RECORD_SIZE) != 0 || whole >= SEGMENT_RECORDS;   // resto = escrita cortada
        for (uint32_t k = 0; k < whole && k < SEGMENT_RECORDS; ++k) {
            PositionRecord r;
            if (!decodeRecord(g_segBuf + k * RECORD_SIZE, &r)) { ++corrupt_; closed = true; continue; }
            if (r.seq > last) last = r.seq;
            ++cnt;
        }
        if (nSeg_ >= MAX_SEGMENTS + 1) { fs_.remove(p); continue; }
        segFirst_[nSeg_] = ctx.firsts[i]; segLast_[nSeg_] = last; segCount_[nSeg_] = cnt; segClosed_[nSeg_] = closed;
        ++nSeg_;
        if (last > maxSeq) maxSeq = last;
    }
    nextSeq_ = (maxSeq > ackSeq_ ? maxSeq : ackSeq_) + 1;
    return true;
}

bool PositionQueue::init() {
    uint8_t a[16]; size_t len = 0;
    ackSeq_ = 0;
    char p[64]; snprintf(p, sizeof(p), "%s/ack", dir_);
    if (fs_.readFile(p, a, sizeof(a), &len) && len == 12 && get32(a) == ACK_MAGIC && get32(a + 8) == crc32(a, 8)) {
        ackSeq_ = get32(a + 4);
    }
    if (!loadSegments()) return false;
    removeAckedSegments();
    return true;
}

bool PositionQueue::writeAck(uint32_t seq) {
    uint8_t a[12];
    put32(a, ACK_MAGIC); put32(a + 4, seq); put32(a + 8, crc32(a, 8));
    char p[64]; snprintf(p, sizeof(p), "%s/ack", dir_);
    return fs_.writeAtomic(p, a, sizeof(a));
}

void PositionQueue::removeAckedSegments() {
    uint32_t w = 0;
    for (uint32_t i = 0; i < nSeg_; ++i) {
        // Um segmento só sai quando está fechado e todas as suas posições estão confirmadas.
        const bool fullyAcked = segCount_[i] == 0 ? (i + 1 < nSeg_) : (segLast_[i] <= ackSeq_ && (segClosed_[i] || i + 1 < nSeg_));
        if (fullyAcked) {
            char p[64]; segPath(segFirst_[i], p, sizeof(p));
            if (fs_.remove(p)) continue;
        }
        segFirst_[w] = segFirst_[i]; segLast_[w] = segLast_[i]; segCount_[w] = segCount_[i]; segClosed_[w] = segClosed_[i]; ++w;
    }
    nSeg_ = w;
}

bool PositionQueue::push(const sxg::GnssFix& fix) {
    const uint32_t seq = nextSeq_;
    PositionRecord r = fromFix(fix, seq);
    uint8_t buf[RECORD_SIZE];
    encodeRecord(r, buf);
    // Segmento atual: o último, se aberto e com espaço; senão um novo (começa neste seq).
    if (nSeg_ == 0 || segClosed_[nSeg_ - 1] || segCount_[nSeg_ - 1] >= SEGMENT_RECORDS) {
        if (nSeg_ > 0) segClosed_[nSeg_ - 1] = true;
        if (nSeg_ >= MAX_SEGMENTS) {
            // Sem espaço: perde-se o segmento mais antigo (as posições mais recentes têm prioridade).
            char old[64]; segPath(segFirst_[0], old, sizeof(old));
            if (!fs_.remove(old)) return false;
            dropped_ += segCount_[0];
            if (segLast_[0] > ackSeq_) { ackSeq_ = segLast_[0]; writeAck(ackSeq_); }
            for (uint32_t i = 1; i < nSeg_; ++i) { segFirst_[i - 1] = segFirst_[i]; segLast_[i - 1] = segLast_[i]; segCount_[i - 1] = segCount_[i]; segClosed_[i - 1] = segClosed_[i]; }
            --nSeg_;
        }
        segFirst_[nSeg_] = seq; segLast_[nSeg_] = 0; segCount_[nSeg_] = 0; segClosed_[nSeg_] = false; ++nSeg_;
    }
    char p[64]; segPath(segFirst_[nSeg_ - 1], p, sizeof(p));
    if (!fs_.append(p, buf, RECORD_SIZE)) {
        // Escrita falhada ou cortada: o segmento pode ter um resto; fecha-se para nunca escrever desalinhado.
        segClosed_[nSeg_ - 1] = true;
        return false;
    }
    segLast_[nSeg_ - 1] = seq; segCount_[nSeg_ - 1]++;
    nextSeq_ = seq + 1;
    return true;
}

size_t PositionQueue::peek(PositionRecord* out, size_t max) {
    size_t n = 0;
    uint8_t* const g_segBuf = segBuf();
    if (!g_segBuf) return 0;
    for (uint32_t i = 0; i < nSeg_ && n < max; ++i) {
        if (segCount_[i] == 0 || segLast_[i] <= ackSeq_) continue;
        char p[64]; segPath(segFirst_[i], p, sizeof(p));
        size_t len = 0;
        if (!fs_.readFile(p, g_segBuf, SEG_BUF_SIZE, &len)) continue;
        const uint32_t whole = (uint32_t)(len / RECORD_SIZE);
        for (uint32_t k = 0; k < whole && k < SEGMENT_RECORDS && n < max; ++k) {
            PositionRecord r;
            if (!decodeRecord(g_segBuf + k * RECORD_SIZE, &r)) continue;
            if (r.seq <= ackSeq_) continue;
            out[n++] = r;
        }
    }
    return n;
}

bool PositionQueue::ack(uint32_t uptoSeq) {
    if (uptoSeq <= ackSeq_) return true;
    if (uptoSeq >= nextSeq_) uptoSeq = nextSeq_ - 1;
    if (!writeAck(uptoSeq)) return false;
    ackSeq_ = uptoSeq;
    removeAckedSegments();
    return true;
}

QueueStats PositionQueue::stats() {
    QueueStats s;
    s.segments = nSeg_; s.droppedOverflow = dropped_; s.corrupt = corrupt_;
    uint32_t pend = 0;
    for (uint32_t i = 0; i < nSeg_; ++i) {
        if (segLast_[i] <= ackSeq_) continue;
        // Aproximação conservadora: posições do segmento acima do ack (seqs contíguos dentro do segmento).
        const uint32_t from = segFirst_[i] > ackSeq_ ? segFirst_[i] : ackSeq_ + 1;
        pend += segLast_[i] - from + 1;
    }
    s.pending = pend;
    return s;
}

// ── JSON ─────────────────────────────────────────────────────────────────────
size_t buildSyncBody(const PositionRecord* recs, size_t n, char* out, size_t cap) {
    size_t used = 0;
    auto add = [&](const char* fmt, auto... args) -> bool {
        if (used >= cap) return false;
        int w = snprintf(out + used, cap - used, fmt, args...);
        if (w < 0 || (size_t)w >= cap - used) return false;
        used += (size_t)w;
        return true;
    };
    if (!add("{\"positions\":[")) return 0;
    for (size_t i = 0; i < n; ++i) {
        const PositionRecord& r = recs[i];
        char id[32], ts[32];
        positionId(r, id); isoTimestamp(r.utcMs, ts);
        if (!add("%s{\"positionId\":\"%s\",\"deviceTimestamp\":\"%s\",\"latitude\":%.7f,\"longitude\":%.7f,\"satellites\":%u",
                 i ? "," : "", id, ts, r.latE7 / 1e7, r.lonE7 / 1e7, (unsigned)r.satellites)) return 0;
        if (r.hdopX10 > 0 && !add(",\"hdop\":%.1f", r.hdopX10 / 10.0)) return 0;
        if (r.accuracyX10 > 0 && !add(",\"accuracy\":%.1f", r.accuracyX10 / 10.0)) return 0;
        if (r.speedX10 != 0xFFFF && !add(",\"speed\":%.1f", r.speedX10 / 10.0)) return 0;
        if (r.courseX10 != 0xFFFF && !add(",\"heading\":%.1f", r.courseX10 / 10.0)) return 0;
        if (!add("}")) return 0;
    }
    if (!add("]}")) return 0;
    return used;
}

SyncOutcome interpretSyncResponse(int httpStatus, const char* body, const PositionRecord* recs, size_t n, uint32_t* ackUpto) {
    *ackUpto = 0;
    if (httpStatus <= 0) return SyncOutcome::TRANSPORT_ERROR;
    if (httpStatus == 401 || httpStatus == 403) return SyncOutcome::AUTH_ERROR;
    if (httpStatus == 429) return SyncOutcome::RATE_LIMITED;
    if (httpStatus >= 500) return SyncOutcome::SERVER_ERROR;
    if (httpStatus != 207 || !body) return SyncOutcome::BAD_RESPONSE;
    JsonDocument doc;
    if (deserializeJson(doc, body)) return SyncOutcome::BAD_RESPONSE;
    JsonArrayConst results = doc["results"].as<JsonArrayConst>();
    if (results.isNull()) return SyncOutcome::BAD_RESPONSE;
    // Para cada posição enviada, por ordem: resolvida definitivamente? O prefixo pára na primeira que não esteja.
    for (size_t i = 0; i < n; ++i) {
        char id[32]; positionId(recs[i], id);
        bool resolved = false;
        for (JsonObjectConst r : results) {
            const char* rid = r["positionId"] | "";
            if (strcmp(rid, id) != 0) continue;
            const char* st = r["status"] | "";
            if (!strcmp(st, "inserted") || !strcmp(st, "duplicate") || !strcmp(st, "too_old")) resolved = true;
            else if (!strcmp(st, "error")) {
                const char* reason = r["reason"] | "";
                // Recusas permanentes (reenviar não muda nada); outras razões voltam a ser tentadas.
                resolved = !strcmp(reason, "VALIDATION_ERROR") || !strcmp(reason, "INVALID_ENTRY") ||
                           !strcmp(reason, "TIMESTAMP_FUTURE");
            }
            break;
        }
        if (!resolved) break;
        *ackUpto = recs[i].seq;
    }
    return *ackUpto ? SyncOutcome::ACKED : SyncOutcome::NOTHING_ACKED;
}

}  // namespace sxn
