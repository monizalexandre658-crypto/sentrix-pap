/**
 * GnssInterferenceAssessor
 *
 * Classifies a GNSS_LOST event as normal signal loss or a suspicious/high-risk
 * interference scenario, using deterministic rules applied to a temporal window
 * of co-occurring vehicle events.
 *
 * Design principles:
 *   - Pure function: no database access, no side effects.
 *   - Deterministic: same inputs always produce the same output.
 *   - Conservative: does not declare interference unless corroborating indicators
 *     are present within the time window.
 *   - Transparent: every finding maps to a named indicator.
 *
 * Limitations (documented, not hidden):
 *   - Window edges create blind spots: events just outside WINDOW_MS are ignored.
 *   - Sequential loss (GPS lost → 10 min later movement) is NOT counted as
 *     corroborated if it falls outside the window.
 *   - No physical validation: requires real-world testing to calibrate thresholds.
 */

// ── Types ─────────────────────────────────────────────────────────────────────

/** Subset of VehicleEventType relevant to interference assessment. */
export type AssessableEventType =
  | "GNSS_LOST"
  | "GNSS_RECOVERED"
  | "MOVEMENT_DETECTED"
  | "IGNITION_ON"
  | "IGNITION_OFF"
  | "POWER_LOST"
  | "POWER_RECOVERED"
  | "COMMUNICATION_LOST"
  | "COMMUNICATION_RECOVERED"
  | "TAMPER_DETECTED"
  | "THEFT_BUTTON"
  | "OWNER_NOT_AUTHORIZED"
  | "JAMMING_SUSPECTED";

export interface EventSnapshot {
  type: AssessableEventType;
  occurredAt: Date;
  source?: "DEVICE" | "SERVER";
}

export type InterferenceScenario =
  | "NORMAL"      // GNSS lost alone — terrain, obstruction, or hardware issue
  | "SUSPICIOUS"  // GNSS lost + 1 corroborating indicator
  | "HIGH_RISK"   // GNSS lost + 2+ corroborating indicators
  | "CRITICAL";   // GNSS lost + movement + power/comm disruption — jamming profile

export type AssessmentConfidence = "LOW" | "MEDIUM" | "HIGH";

export interface GnssInterferenceAssessment {
  scenario: InterferenceScenario;
  confidence: AssessmentConfidence;
  /** Named indicators that contributed to this assessment. */
  indicators: string[];
  /**
   * Additional trust signal to inject into VehicleTrustService when the
   * scenario is at least SUSPICIOUS. null for NORMAL assessments.
   *
   * This keeps the assessor decoupled from the trust service: the caller
   * decides whether to use this signal.
   */
  additionalTrustPoints: number;
  /** Human-readable explanation (Portuguese, matches existing service style). */
  explanation: string;
}

// ── Configuration ─────────────────────────────────────────────────────────────

/**
 * Time window (ms) around the anchor GNSS_LOST event within which co-occurring
 * events are considered corroborating indicators.
 *
 * 10 minutes: wide enough to capture sequential events (GPS lost → movement
 * detected moments later) while narrow enough to avoid false positives from
 * unrelated events hours apart.
 */
export const INTERFERENCE_WINDOW_MS = 10 * 60 * 1000;

// ── Core assessor ─────────────────────────────────────────────────────────────

/**
 * Assess whether a GNSS_LOST event at `anchorTime` represents a normal signal
 * loss or a suspicious interference scenario.
 *
 * @param anchorTime  Timestamp of the GNSS_LOST event being assessed.
 * @param events      All recent events for the vehicle. Events outside
 *                    [anchorTime − WINDOW, anchorTime + WINDOW] are ignored.
 *                    The anchor GNSS_LOST event itself may or may not be included.
 */
export function assessGnssInterference(
  anchorTime: Date,
  events: EventSnapshot[],
): GnssInterferenceAssessment {
  const windowStart = anchorTime.getTime() - INTERFERENCE_WINDOW_MS;
  const windowEnd   = anchorTime.getTime() + INTERFERENCE_WINDOW_MS;

  // Filter to events within the window (exclude GNSS events themselves to
  // avoid circular reasoning: GNSS_RECOVERED in the same window is a
  // different signal, handled separately below).
  const windowEvents = events.filter(
    (e) => e.occurredAt.getTime() >= windowStart && e.occurredAt.getTime() <= windowEnd,
  );

  // ── Collect indicators ────────────────────────────────────────────────────

  const hasMovement     = windowEvents.some((e) => e.type === "MOVEMENT_DETECTED");
  const hasIgnitionOn   = windowEvents.some((e) => e.type === "IGNITION_ON");
  const hasPowerLost    = windowEvents.some((e) => e.type === "POWER_LOST");
  const hasCommLost     = windowEvents.some((e) => e.type === "COMMUNICATION_LOST");
  const hasTamper       = windowEvents.some((e) => e.type === "TAMPER_DETECTED");
  const hasTheftButton  = windowEvents.some((e) => e.type === "THEFT_BUTTON");
  const hasUnauthorized = windowEvents.some((e) => e.type === "OWNER_NOT_AUTHORIZED");
  const hasGnssRecovered = windowEvents.some((e) => e.type === "GNSS_RECOVERED");
  // Bloqueio detetado pelo próprio dispositivo (rede móvel e/ou GNSS). Só conta se vier do dispositivo.
  const hasJamming      = windowEvents.some((e) => e.type === "JAMMING_SUSPECTED" && e.source !== "SERVER");

  // GNSS recovered quickly in the same window → likely transient, not interference.
  // Still classify if other indicators are present (recovery could be the jammer
  // moving out of range, not a clean resolution).
  const quickRecovery = hasGnssRecovered;

  const activeIndicators: string[] = [];
  if (hasMovement)     activeIndicators.push("MOVEMENT_DETECTED");
  if (hasIgnitionOn)   activeIndicators.push("IGNITION_ON");
  if (hasPowerLost)    activeIndicators.push("POWER_LOST");
  if (hasCommLost)     activeIndicators.push("COMMUNICATION_LOST");
  if (hasTamper)       activeIndicators.push("TAMPER_DETECTED");
  if (hasTheftButton)  activeIndicators.push("THEFT_BUTTON");
  if (hasUnauthorized) activeIndicators.push("OWNER_NOT_AUTHORIZED");
  if (hasJamming)      activeIndicators.push("JAMMING_SUSPECTED");
  if (quickRecovery)   activeIndicators.push("GNSS_RECOVERED_QUICKLY");

  // ── Immediate escalation: explicit theft/tamper signals ──────────────────

  if (hasTheftButton || hasTamper) {
    return {
      scenario: "CRITICAL",
      confidence: "HIGH",
      indicators: activeIndicators,
      additionalTrustPoints: 40,
      explanation:
        "Perda de GNSS coincide com activação do botão anti-roubo ou detecção de adulteração.",
    };
  }

  // ── CRITICAL: full jamming profile ───────────────────────────────────────
  // Movement + ignition + (power or comm disruption) → device under coordinated attack.
  if (hasMovement && hasIgnitionOn && (hasPowerLost || hasCommLost)) {
    return {
      scenario: "CRITICAL",
      confidence: "HIGH",
      indicators: activeIndicators,
      additionalTrustPoints: 35,
      explanation:
        "Perda de GNSS com movimento, ignição ligada e perturbação de alimentação/comunicação " +
        "— perfil consistente com bloqueio activo de sinal.",
    };
  }

  // ── HIGH_RISK: o dispositivo registou um bloqueio de sinal na mesma janela ─
  // Não é CRITICAL: o detetor do dispositivo dá suspeitas (uma garagem pode dar SUSPECTED).
  if (hasJamming) {
    return {
      scenario: "HIGH_RISK",
      confidence: hasMovement || hasIgnitionOn ? "HIGH" : "MEDIUM",
      indicators: activeIndicators,
      additionalTrustPoints: 25,
      explanation:
        "Perda de GNSS com bloqueio de sinal registado pelo próprio dispositivo — possível interferência activa.",
    };
  }

  // ── HIGH_RISK: movement + disruption without ignition ────────────────────
  // Vehicle moving and losing comms/power while GPS is jammed.
  if (hasMovement && (hasPowerLost || hasCommLost)) {
    const confidence: AssessmentConfidence = hasUnauthorized ? "HIGH" : "MEDIUM";
    return {
      scenario: "HIGH_RISK",
      confidence,
      indicators: activeIndicators,
      additionalTrustPoints: 25,
      explanation:
        "Perda de GNSS com movimento e perturbação de alimentação/comunicação " +
        "— possível interferência activa.",
    };
  }

  // ── HIGH_RISK: movement + ignition (no power/comm data) ──────────────────
  if (hasMovement && hasIgnitionOn) {
    return {
      scenario: "HIGH_RISK",
      confidence: "MEDIUM",
      indicators: activeIndicators,
      additionalTrustPoints: 20,
      explanation:
        "Perda de GNSS com movimento detectado e ignição ligada — veículo em movimento sem posição.",
    };
  }

  // ── SUSPICIOUS: 1 corroborating indicator ────────────────────────────────
  const corroborationCount = [hasMovement, hasIgnitionOn, hasPowerLost, hasCommLost, hasUnauthorized]
    .filter(Boolean).length;

  if (corroborationCount >= 1) {
    // Quick recovery reduces confidence: might be a brief obstruction while moving.
    const confidence: AssessmentConfidence = quickRecovery ? "LOW" : "MEDIUM";
    return {
      scenario: "SUSPICIOUS",
      confidence,
      indicators: activeIndicators,
      additionalTrustPoints: 10,
      explanation:
        "Perda de GNSS com indicador de actividade do veículo — monitorização reforçada recomendada.",
    };
  }

  // ── NORMAL: no corroborating indicators ──────────────────────────────────
  return {
    scenario: "NORMAL",
    confidence: quickRecovery ? "HIGH" : "MEDIUM",
    indicators: activeIndicators,
    additionalTrustPoints: 0,
    explanation:
      quickRecovery
        ? "Perda transitória de GNSS sem actividade suspeita — provável obstrução temporária."
        : "Perda de GNSS sem indicadores de actividade do veículo — provável falha técnica ou obstrução.",
  };
}
