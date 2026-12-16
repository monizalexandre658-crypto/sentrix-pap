#pragma once
// SentriX — GNSS do módulo SIM7600 (sem Arduino; testável em nativo).
//
// A posição é calculada no próprio módulo a partir dos satélites (GPS, GLONASS, BeiDou, Galileo).
// Recebe-se só a resposta AT "+CGNSSINFO:"; nada aqui fala com a operadora.
//
// Formato (manual AT do SIM7600, modo standalone):
//   +CGNSSINFO: <mode>,<GPS-SVs>,<GLONASS-SVs>,<BEIDOU-SVs>,<lat>,<N/S>,<log>,<E/W>,<date>,<UTC-time>,
//               <alt>,<speed>,<course>,<PDOP>,<HDOP>,<VDOP>
//   Algumas versões do firmware do módulo acrescentam <GALILEO-SVs> depois de <GLONASS-SVs> (17 campos).
//   <lat> = ddmm.mmmmmm  <log> = dddmm.mmmmmm  <date> = ddmmyy  <UTC-time> = hhmmss.s
//   <speed> em nós  <course> em graus  <alt> em metros. Sem posição: todos os campos vazios.
// PRESSUPOSTO A VALIDAR NA PLACA: a ordem e o número exatos dos campos na versão do firmware do módulo.

#include <stdint.h>
#include <stddef.h>

namespace sxg {

struct GnssFix {
    uint8_t  mode = 0;              // 2 = 2D, 3 = 3D (0 = sem indicação)
    uint8_t  svCount[4] = {0, 0, 0, 0};
    uint8_t  svFields = 0;          // 3 ou 4 constelações na resposta
    double   latDeg = 0;            // graus decimais, + norte
    double   lonDeg = 0;            // graus decimais, + este
    bool     hasAlt = false;   float altM = 0;
    bool     hasSpeed = false; float speedKmh = 0;
    bool     hasCourse = false; float courseDeg = 0;
    bool     hasPdop = false;  float pdop = 0;
    bool     hasHdop = false;  float hdop = 0;
    bool     hasVdop = false;  float vdop = 0;
    int64_t  utcMs = 0;             // hora UTC dos satélites (ms desde 1970)

    uint16_t satellites() const {
        uint16_t n = 0;
        for (uint8_t i = 0; i < svFields && i < 4; ++i) n += svCount[i];
        return n;
    }
};

enum class ParseResult : uint8_t { OK, NO_FIX, MALFORMED, NOT_CGNSSINFO };
ParseResult parseCgnssinfo(const char* line, GnssFix* out);

// ── Qualidade ──────────────────────────────────────────────────────────────
struct QualityPolicy {
    uint8_t minMode = 2;
    uint8_t minSatellites = 4;
    float   maxHdop = 5.0f;
    float   maxSpeedKmh = 300.0f;                 // limite aceite pelo backend
    int64_t minUtcMs = 1735689600000LL;           // 2025-01-01T00:00:00Z: hora anterior = relógio do módulo errado
};
enum class Quality : uint8_t { GOOD, NO_FIX, LOW_MODE, LOW_SATS, NO_HDOP, HIGH_HDOP, BAD_TIME, IMPLAUSIBLE_SPEED };
Quality assess(const GnssFix& f, const QualityPolicy& p);
const char* qualityStr(Quality q);

// Precisão horizontal estimada (m): HDOP × erro típico de pseudo-distância (5 m). É uma estimativa.
float estimatedAccuracyM(const GnssFix& f);

double distanceM(double lat1, double lon1, double lat2, double lon2);   // haversine

// ── Acompanhamento: perda/recuperação do sinal e decisão de gravar posição ─
struct TrackerPolicy {
    uint32_t lostAfterMs = 30000;          // sem posição boa durante 30 s → GNSS_LOST
    uint8_t  recoverAfterGood = 3;         // 3 posições boas seguidas → GNSS_RECOVERED
    uint32_t minRecordIntervalMs = 10000;  // nunca gravar mais de uma posição a cada 10 s
    uint32_t maxRecordIntervalMs = 300000; // gravar pelo menos a cada 5 min, mesmo parado
    float    minDistanceM = 25.0f;         // entre 10 s e 5 min, só grava se andou ≥ 25 m
    float    maxJumpSpeedKmh = 400.0f;     // salto implícito acima disto = posição rejeitada
};
enum class GnssState : uint8_t { ACQUIRING, OK, LOST };
enum class GnssEvent : uint8_t { NONE, LOST, RECOVERED };

struct TrackerOutput {
    GnssEvent event = GnssEvent::NONE;
    bool      accepted = false;   // posição boa aceite (passa a última posição conhecida)
    bool      record = false;     // gravar esta posição
    bool      jumpRejected = false;
    Quality   quality = Quality::NO_FIX;
};

class Tracker {
public:
    Tracker(const QualityPolicy& q = QualityPolicy(), const TrackerPolicy& t = TrackerPolicy());
    // nowMs: relógio monotónico do dispositivo (millis), tolera a volta dos 32 bits.
    // fix: nullptr se a leitura falhou (sem resposta, resposta inválida ou sem posição).
    TrackerOutput update(uint32_t nowMs, const GnssFix* fix);
    GnssState state() const { return state_; }
    bool hasLastGood() const { return hasLastGood_; }
    const GnssFix& lastGood() const { return lastGood_; }
private:
    QualityPolicy qp_;
    TrackerPolicy tp_;
    GnssState state_ = GnssState::ACQUIRING;
    bool started_ = false;
    uint32_t sinceMs_ = 0;          // início da contagem (arranque ou última posição boa)
    uint8_t goodStreak_ = 0;
    bool hasLastGood_ = false;
    GnssFix lastGood_;
    uint32_t lastGoodAtMs_ = 0;
    bool hasRecorded_ = false;
    GnssFix lastRecorded_;
    uint32_t lastRecordedAtMs_ = 0;
};

// Metadados JSON para os eventos GNSS_LOST/GNSS_RECOVERED (última posição conhecida, se houver).
// Devolve o número de bytes escritos (sem o terminador), ou 0 se o buffer for pequeno.
size_t formatEventMetadata(const Tracker& t, Quality lastQuality, char* buf, size_t len);

}  // namespace sxg
