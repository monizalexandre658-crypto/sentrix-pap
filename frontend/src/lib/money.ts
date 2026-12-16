/** "149,90", "149.90" ou "149,9 €" → 14990 cêntimos; null se não for um valor válido (até 999 999,99). */
export function parseEuros(raw: string): number | null {
  const t = raw.trim().replace(/\s|€/g, "").replace(",", ".");
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
