// O tema novo espalha-se a partir do botão como tinta: uma mancha de bordo irregular que cresce até cobrir o ecrã.
const POINTS = 72;
const STEPS = 14;

/** Contorno da mancha com raio `radius`: ondulado a meio, e quase redondo no início e no fim. */
export function inkShape(x: number, y: number, radius: number, progress: number): string {
  const wobble = 0.13 * Math.sin(Math.PI * Math.min(1, progress * 1.1));
  const points: string[] = [];
  for (let i = 0; i < POINTS; i++) {
    const a = (i / POINTS) * Math.PI * 2;
    const wave = Math.sin(a * 3 + 0.6 + progress * 1.4) * 0.5 + Math.sin(a * 5 + 2.1 - progress) * 0.3 + Math.sin(a * 9 + 4) * 0.2;
    const r = radius * (1 + wobble * wave);
    points.push(`${(x + Math.cos(a) * r).toFixed(1)}px ${(y + Math.sin(a) * r).toFixed(1)}px`);
  }
  return `polygon(${points.join(",")})`;
}

/** Fotogramas desde o botão até para lá do canto mais afastado do ecrã. */
export function inkFrames(x: number, y: number, width: number, height: number): string[] {
  const reach = Math.hypot(Math.max(x, width - x), Math.max(y, height - y)) * 1.18;
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const t = i / STEPS;
    return inkShape(x, y, Math.max(1, reach * t), t);
  });
}
