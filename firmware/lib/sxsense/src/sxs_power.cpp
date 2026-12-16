#include "sxs_power.h"

namespace sxs {

const char* powerReasonStr(PowerReason r) {
    switch (r) {
        case PowerReason::SLEEP:      return "SLEEP";
        case PowerReason::IGNITION:   return "IGNITION";
        case PowerReason::THEFT:      return "THEFT";
        case PowerReason::EPISODE:    return "EPISODE";
        case PowerReason::TAMPER:     return "TAMPER";
        case PowerReason::BOOT_GRACE: return "BOOT_GRACE";
        case PowerReason::ACTIVITY:   return "ACTIVITY";
        case PowerReason::UPLOADING:  return "UPLOADING";
        case PowerReason::REPORT_DUE: return "REPORT_DUE";
    }
    return "?";
}

PowerDecision decidePower(const PowerInputs& in, const PowerPolicy& p) {
    PowerDecision d;
    d.lowSupply = in.supplyMv >= 0 && in.supplyMv < p.lowSupplyMv;
    const uint32_t awake = in.nowMs - in.awakeSinceMs;

    auto stay = [&](PowerReason r) { d.sleep = false; d.reason = r; return d; };
    if (in.ignition == 1) return stay(PowerReason::IGNITION);
    if (in.theftActive && !d.lowSupply) return stay(PowerReason::THEFT);
    if (in.episodeActive) return stay(PowerReason::EPISODE);
    if (in.tamperOpen) return stay(PowerReason::TAMPER);
    if (awake < p.minAwakeMs) return stay(PowerReason::BOOT_GRACE);
    if (in.lastActivityMs != 0 && (uint32_t)(in.nowMs - in.lastActivityMs) < p.activityHoldMs) return stay(PowerReason::ACTIVITY);
    if (in.pendingUploads > 0 && in.netAvailable && !d.lowSupply && awake < p.uploadMaxAwakeMs) return stay(PowerReason::UPLOADING);

    // Sem tempo para dormir pelo menos 1 min e acordar ~90 s antes do relatório: fica acordado e envia-o.
    // (Dormir na mesma faria o relatório sair depois do prazo prometido ao servidor.)
    if (in.msUntilNextReport < p.wakeLeadMs + p.minSleepMs) return stay(PowerReason::REPORT_DUE);
    uint32_t ms = in.msUntilNextReport - p.wakeLeadMs;
    if (ms > p.maxSleepMs) ms = p.maxSleepMs;
    d.sleep = true;
    d.sleepMs = ms;
    d.reason = PowerReason::SLEEP;
    return d;
}

}  // namespace sxs
