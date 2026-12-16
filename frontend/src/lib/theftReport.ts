// Relatório verificável (QR) ligado à declaração de roubo. Lógica pura, testada em tests/lib.test.ts.

/** O roubo quase sempre começa antes de o dono dar por ele: o período começa 24 h antes da declaração. */
export const THEFT_LOOKBACK_MS = 24 * 3600_000;
/** O mesmo limite do servidor (event-ledger.service.ts REPORT_MAX_DAYS). */
export const REPORT_MAX_MS = 31 * 86_400_000;

export interface TheftReportPeriod {
  from: Date;
  to: Date;
  /** true: o roubo dura há mais do que o máximo; ficam os últimos 31 dias. */
  clamped: boolean;
}

export function theftReportPeriod(declaredAt: Date, now: Date): TheftReportPeriod {
  const to = now;
  let from = new Date(declaredAt.getTime() - THEFT_LOOKBACK_MS);
  let clamped = false;
  if (to.getTime() - from.getTime() > REPORT_MAX_MS) {
    from = new Date(to.getTime() - REPORT_MAX_MS);
    clamped = true;
  }
  return { from, to, clamped };
}

interface ReportLike {
  periodStart: string;
  createdAt: string;
  revokedAt: string | null;
}

/**
 * Já existe um relatório desta declaração: criado depois de declarar, que cobre o momento da declaração e
 * não foi retirado. Serve para esconder o aviso "falta o relatório".
 */
export function hasTheftReport(reports: readonly ReportLike[], declaredAt: Date): boolean {
  const t = declaredAt.getTime();
  return reports.some((r) =>
    !r.revokedAt && new Date(r.createdAt).getTime() >= t && new Date(r.periodStart).getTime() <= t);
}

/** Origem do link do QR. Na app Android a página corre em https://localhost: o QR tem de apontar para o site. */
export function publicOrigin(configured: string | undefined, current: string): string {
  const c = (configured ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/\s]+$/i.test(c) ? c : current;
}
