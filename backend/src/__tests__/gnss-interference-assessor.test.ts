/**
 * SENTRIX — Testes unitários do GnssInterferenceAssessor
 * Missão SENTRIX-EXEC-01 — PRIORIDADE 3
 *
 * Testes puramente unitários (sem base de dados, sem hardware).
 * Execução: npx tsx --test src/__tests__/gnss-interference-assessor.test.ts
 *
 * Cobre as regras determinísticas de classificação de interferência GNSS:
 *   TG01–TG05: cenários NORMAL
 *   TG06–TG09: cenários SUSPICIOUS
 *   TG10–TG13: cenários HIGH_RISK
 *   TG14–TG16: cenários CRITICAL
 *   TG17–TG19: janela temporal (eventos dentro/fora)
 *   TG20: função pura (mesmo input → mesmo output)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assessGnssInterference,
  INTERFERENCE_WINDOW_MS,
  type EventSnapshot,
} from "../services/gnss/gnss-interference-assessor";

// ── Helpers ───────────────────────────────────────────────────────────────────

const ANCHOR = new Date("2026-11-02T10:00:00Z");

function at(offsetMs: number): Date {
  return new Date(ANCHOR.getTime() + offsetMs);
}

function event(type: EventSnapshot["type"], offsetMs = 0): EventSnapshot {
  return { type, occurredAt: at(offsetMs) };
}

const MIN = 60_000;

// ── TG01–TG05: NORMAL ─────────────────────────────────────────────────────────

describe("TG01 — GNSS_LOST isolado sem actividade → NORMAL", () => {
  it("sem eventos na janela deve classificar como NORMAL", () => {
    const result = assessGnssInterference(ANCHOR, []);
    assert.equal(result.scenario, "NORMAL");
    assert.equal(result.additionalTrustPoints, 0);
    assert.equal(result.indicators.length, 0);
  });
});

describe("TG02 — GNSS_LOST com GNSS_RECOVERED rápido → NORMAL (confiança HIGH)", () => {
  it("recuperação dentro da janela sem outros indicadores → NORMAL confiança HIGH", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("GNSS_RECOVERED", 3 * MIN),
    ]);
    assert.equal(result.scenario, "NORMAL");
    assert.equal(result.confidence, "HIGH");
    assert.ok(result.indicators.includes("GNSS_RECOVERED_QUICKLY"));
  });
});

describe("TG03 — Apenas IGNITION_OFF na janela → NORMAL", () => {
  it("IGNITION_OFF não é indicador de interferência → NORMAL", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("IGNITION_OFF", -2 * MIN),
    ]);
    assert.equal(result.scenario, "NORMAL");
    assert.equal(result.additionalTrustPoints, 0);
  });
});

describe("TG04 — POWER_RECOVERED na janela sem POWER_LOST → NORMAL", () => {
  it("recuperação de alimentação sem perda não corrobora interferência", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("POWER_RECOVERED", 1 * MIN),
    ]);
    assert.equal(result.scenario, "NORMAL");
  });
});

describe("TG05 — COMMUNICATION_RECOVERED sem COMMUNICATION_LOST → NORMAL", () => {
  it("recuperação de comunicação sem perda não corrobora interferência", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("COMMUNICATION_RECOVERED", 2 * MIN),
    ]);
    assert.equal(result.scenario, "NORMAL");
  });
});

// ── TG06–TG09: SUSPICIOUS ────────────────────────────────────────────────────

describe("TG06 — GNSS_LOST + MOVEMENT_DETECTED → SUSPICIOUS", () => {
  it("movimento na janela eleva para SUSPICIOUS com pontos extras", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", 1 * MIN),
    ]);
    assert.equal(result.scenario, "SUSPICIOUS");
    assert.ok(result.additionalTrustPoints > 0);
    assert.ok(result.indicators.includes("MOVEMENT_DETECTED"));
  });
});

describe("TG07 — GNSS_LOST + IGNITION_ON → SUSPICIOUS", () => {
  it("ignição ligada na janela eleva para SUSPICIOUS", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("IGNITION_ON", -1 * MIN),
    ]);
    assert.equal(result.scenario, "SUSPICIOUS");
    assert.ok(result.additionalTrustPoints > 0);
  });
});

describe("TG08 — GNSS_LOST + COMMUNICATION_LOST (sem movimento) → SUSPICIOUS", () => {
  it("perda de comunicação isolada eleva para SUSPICIOUS", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("COMMUNICATION_LOST", 30_000),
    ]);
    assert.equal(result.scenario, "SUSPICIOUS");
  });
});

describe("TG09 — SUSPICIOUS com GNSS_RECOVERED rápido → confiança LOW", () => {
  it("indicador presente mas recuperação rápida reduz confiança para LOW", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", 1 * MIN),
      event("GNSS_RECOVERED", 2 * MIN),
    ]);
    assert.equal(result.scenario, "SUSPICIOUS");
    assert.equal(result.confidence, "LOW");
  });
});

// ── TG10–TG13: HIGH_RISK ─────────────────────────────────────────────────────

describe("TG10 — GNSS_LOST + MOVEMENT + COMMUNICATION_LOST → HIGH_RISK", () => {
  it("movimento e perda de comunicação simultâneos elevam para HIGH_RISK", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", 30_000),
      event("COMMUNICATION_LOST", 1 * MIN),
    ]);
    assert.equal(result.scenario, "HIGH_RISK");
    assert.ok(result.additionalTrustPoints >= 20);
  });
});

describe("TG11 — GNSS_LOST + MOVEMENT + POWER_LOST → HIGH_RISK", () => {
  it("movimento e perda de alimentação elevam para HIGH_RISK", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", 1 * MIN),
      event("POWER_LOST", 2 * MIN),
    ]);
    assert.equal(result.scenario, "HIGH_RISK");
  });
});

describe("TG12 — GNSS_LOST + MOVEMENT + IGNITION_ON (sem alimentação/comm) → HIGH_RISK", () => {
  it("veículo em movimento com ignição ligada e sem GPS → HIGH_RISK", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", -1 * MIN),
      event("IGNITION_ON", -3 * MIN),
    ]);
    assert.equal(result.scenario, "HIGH_RISK");
    assert.ok(result.indicators.includes("MOVEMENT_DETECTED"));
    assert.ok(result.indicators.includes("IGNITION_ON"));
  });
});

describe("TG13 — HIGH_RISK com OWNER_NOT_AUTHORIZED → confiança HIGH", () => {
  it("movimento + perturbação + não-autorizado eleva confiança para HIGH", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", 1 * MIN),
      event("COMMUNICATION_LOST", 2 * MIN),
      event("OWNER_NOT_AUTHORIZED", -2 * MIN),
    ]);
    assert.equal(result.scenario, "HIGH_RISK");
    assert.equal(result.confidence, "HIGH");
  });
});

// ── TG14–TG16: CRITICAL ───────────────────────────────────────────────────────

describe("TG14 — GNSS_LOST + MOVEMENT + IGNITION_ON + POWER_LOST → CRITICAL", () => {
  it("perfil completo de bloqueio activo → CRITICAL confiança HIGH", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", 1 * MIN),
      event("IGNITION_ON", -1 * MIN),
      event("POWER_LOST", 2 * MIN),
    ]);
    assert.equal(result.scenario, "CRITICAL");
    assert.equal(result.confidence, "HIGH");
    assert.ok(result.additionalTrustPoints >= 30);
  });
});

describe("TG15 — GNSS_LOST + THEFT_BUTTON → CRITICAL imediato", () => {
  it("botão anti-roubo activo → CRITICAL independentemente de outros sinais", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("THEFT_BUTTON", 30_000),
    ]);
    assert.equal(result.scenario, "CRITICAL");
    assert.equal(result.confidence, "HIGH");
    assert.ok(result.indicators.includes("THEFT_BUTTON"));
  });
});

describe("TG16 — GNSS_LOST + TAMPER_DETECTED → CRITICAL imediato", () => {
  it("adulteração detectada → CRITICAL independentemente de outros sinais", () => {
    const result = assessGnssInterference(ANCHOR, [
      event("TAMPER_DETECTED", -1 * MIN),
    ]);
    assert.equal(result.scenario, "CRITICAL");
    assert.equal(result.confidence, "HIGH");
  });
});

// ── TG17–TG19: janela temporal ────────────────────────────────────────────────

describe("TG17 — Evento antes da janela é ignorado", () => {
  it("MOVEMENT_DETECTED exactamente fora da janela não deve contar", () => {
    const outsideOffset = -(INTERFERENCE_WINDOW_MS + 1);
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", outsideOffset),
    ]);
    assert.equal(result.scenario, "NORMAL",
      "Movimento fora da janela não deve ser considerado");
  });
});

describe("TG18 — Evento no limite da janela é incluído", () => {
  it("MOVEMENT_DETECTED exactamente no limite (-WINDOW_MS) deve contar", () => {
    const borderOffset = -INTERFERENCE_WINDOW_MS;
    const result = assessGnssInterference(ANCHOR, [
      event("MOVEMENT_DETECTED", borderOffset),
    ]);
    assert.equal(result.scenario, "SUSPICIOUS",
      "Movimento no limite da janela deve ser considerado");
  });
});

describe("TG19 — Evento após a janela é ignorado", () => {
  it("POWER_LOST muito depois do âncora não deve contar", () => {
    const afterOffset = INTERFERENCE_WINDOW_MS + 1;
    const result = assessGnssInterference(ANCHOR, [
      event("POWER_LOST", afterOffset),
    ]);
    assert.equal(result.scenario, "NORMAL",
      "Perda de alimentação após a janela não deve ser considerada");
  });
});

// ── TG20: função pura ─────────────────────────────────────────────────────────

describe("TG20 — Função pura: mesmo input → mesmo output", () => {
  it("chamadas repetidas com o mesmo input produzem resultados idênticos", () => {
    const events: EventSnapshot[] = [
      event("MOVEMENT_DETECTED", 1 * MIN),
      event("IGNITION_ON", 2 * MIN),
      event("POWER_LOST", 3 * MIN),
    ];
    const r1 = assessGnssInterference(ANCHOR, events);
    const r2 = assessGnssInterference(ANCHOR, events);
    assert.equal(r1.scenario, r2.scenario);
    assert.equal(r1.confidence, r2.confidence);
    assert.equal(r1.additionalTrustPoints, r2.additionalTrustPoints);
    assert.deepEqual(r1.indicators, r2.indicators);
  });
});

// ── TG21–TG23: bloqueio de sinal registado pelo dispositivo ───────────────────

describe("TG21 — GNSS_LOST + JAMMING_SUSPECTED do dispositivo → HIGH_RISK", () => {
  it("sem outros indicadores: HIGH_RISK com confiança MEDIUM", () => {
    const result = assessGnssInterference(ANCHOR, [
      { type: "JAMMING_SUSPECTED", occurredAt: at(-2 * MIN), source: "DEVICE" },
    ]);
    assert.equal(result.scenario, "HIGH_RISK");
    assert.equal(result.confidence, "MEDIUM");
    assert.equal(result.additionalTrustPoints, 25);
    assert.ok(result.indicators.includes("JAMMING_SUSPECTED"));
  });
  it("com movimento: confiança HIGH", () => {
    const result = assessGnssInterference(ANCHOR, [
      { type: "JAMMING_SUSPECTED", occurredAt: at(1 * MIN), source: "DEVICE" },
      event("MOVEMENT_DETECTED", 2 * MIN),
    ]);
    assert.equal(result.scenario, "HIGH_RISK");
    assert.equal(result.confidence, "HIGH");
  });
});

describe("TG22 — JAMMING_SUSPECTED não anula os casos CRITICAL", () => {
  it("botão anti-roubo continua CRITICAL", () => {
    const result = assessGnssInterference(ANCHOR, [
      { type: "JAMMING_SUSPECTED", occurredAt: at(0), source: "DEVICE" },
      event("THEFT_BUTTON", 30_000),
    ]);
    assert.equal(result.scenario, "CRITICAL");
  });
});

describe("TG23 — JAMMING_SUSPECTED fora da janela ou com origem SERVER não conta", () => {
  it("fora da janela → NORMAL", () => {
    const result = assessGnssInterference(ANCHOR, [
      { type: "JAMMING_SUSPECTED", occurredAt: at(-INTERFERENCE_WINDOW_MS - 1), source: "DEVICE" },
    ]);
    assert.equal(result.scenario, "NORMAL");
  });
  it("origem SERVER → NORMAL", () => {
    const result = assessGnssInterference(ANCHOR, [
      { type: "JAMMING_SUSPECTED", occurredAt: at(0), source: "SERVER" },
    ]);
    assert.equal(result.scenario, "NORMAL");
  });
});
