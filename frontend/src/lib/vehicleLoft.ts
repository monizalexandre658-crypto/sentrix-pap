import { BufferGeometry, Float32BufferAttribute, Mesh, Vector3, type Material } from "three";

// Carroçaria contínua, construída secção a secção ao longo do comprimento (x; frente em +x; chão em y = 0).
// Cada secção é um retângulo arredondado (superelipse) entre o fundo e a linha de cima; acima da cintura os lados
// recolhem (tumblehome), e a frente e a traseira arredondam em planta.
//
// Para as zonas (vidros, pilares, luzes, grelha) terem bordas limpas, a malha segue as linhas do desenho:
// - há secções exatamente nas bordas em x (base do para-brisas, início e fim do tejadilho, pilares);
// - em cada secção, o vértice mais próximo de cada linha horizontal (cintura, topo dos vidros, luzes, grelha,
//   embaladeira) é encaixado nessa linha;
// - "lado" ou "cima" decide-se pela posição na volta da secção (índice), não pela inclinação de cada triângulo.
// Sem marcas nem desenhos de modelos reais: só proporções e estilo geral.

export type LoftPoint = [number, number];

export interface LoftZones {
  body: Material;
  glass: Material;
  pillar: Material;
  trim: Material;
  grille: Material;
  chrome: Material;
  headlight: Material;
  taillight: Material;
  bumper: Material;
  seal: Material;
  /** Linha diurna LED, fina e muito brilhante, por cima do farol. */
  drl: Material;
  /** Corpo do farol (escuro, tipo projetor) quando há linha diurna. */
  housing: Material;
}

/** Escultura da chapa (0 = desligado). Valores em fração da meia-largura. */
export interface LoftSculpt {
  /** Vinco do ombro, ao longo do lado, abaixo da cintura: apanha a luz numa linha nítida. */
  crease: number;
  /** Ancas sobre as rodas (a de trás mais forte). */
  haunch: number;
  /** Embaladeira ligeiramente côncava. */
  scoop: number;
  /** Duas nervuras no capô (altura em metros). */
  hoodRibs: number;
}

export interface LoftSpec {
  front: number;
  rear: number;
  width: number;
  floor: number;
  /** Linha de cima (capô, para-brisas, tejadilho, óculo, mala), da frente para trás. */
  top: LoftPoint[];
  /** Raio (m) do suavizado da linha de cima: perto de 0 = arestas vivas (veículos quadrados). */
  smooth: number;
  belt: (x: number) => number;
  /** Distância do topo dos vidros laterais à linha de cima (o "trilho" do tejadilho). */
  windowTopGap: number;
  /** Zona dos vidros em x: [traseira do habitáculo, base do para-brisas]. */
  greenhouse: [number, number];
  /** Tejadilho em x: [fim do óculo, topo do para-brisas]. */
  roof: [number, number];
  tumble: number;
  nLower: number;
  nUpper: number;
  /** Quanto as pontas arredondam em planta (0 = frente plana, 1 = muito redonda) e em que fração do comprimento. */
  endRound: number;
  endZone: number;
  wheels: number[];
  wheelRadius: number;
  /** Faixas [y de baixo, y de cima, fração mínima da meia-largura, fração máxima]. null = sem faixa na superfície. */
  headlights: [number, number, number, number] | null;
  taillights: [number, number, number, number] | null;
  grille: [number, number, number] | null;
  bumperFront: [number, number] | null;
  bumperRear: [number, number] | null;
  pillars: { x: number; w: number; gloss?: boolean }[];
  /** Zona x da caixa de carga (pick-up): o tampo fica preto. */
  bed: [number, number] | null;
  sculpt?: LoftSculpt;
  /** Faróis com linha diurna LED por cima e corpo escuro (carros atuais). */
  drlBand?: boolean;
  /** Moldura cromada em cima e em baixo da grelha. */
  grilleFrame?: boolean;
  stations?: number;
}

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** y(x) por troços de reta entre os pontos, depois suavizada (média móvel) com o raio pedido. */
function lineFn(points: LoftPoint[], radius: number): (x: number) => number {
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  const raw = (x: number) => {
    if (x <= sorted[0][0]) return sorted[0][1];
    for (let i = 1; i < sorted.length; i++) {
      if (x <= sorted[i][0]) {
        const [x0, y0] = sorted[i - 1];
        const [x1, y1] = sorted[i];
        return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
      }
    }
    return sorted[sorted.length - 1][1];
  };
  if (radius <= 0.005) return raw;
  const x0 = sorted[0][0];
  const x1 = sorted[sorted.length - 1][0];
  const n = 600;
  const step = (x1 - x0) / n;
  const k = Math.max(1, Math.round(radius / step));
  const base: number[] = [];
  for (let i = 0; i <= n; i++) base.push(raw(x0 + i * step));
  const values: number[] = [];
  for (let i = 0; i <= n; i++) {
    let sum = 0;
    let weight = 0;
    for (let d = -k; d <= k; d++) {
      const j = Math.min(n, Math.max(0, i + d));
      const w = 1 - Math.abs(d) / (k + 1);
      sum += base[j] * w;
      weight += w;
    }
    values.push(sum / weight);
  }
  return (x: number) => {
    const f = Math.min(n, Math.max(0, (x - x0) / step));
    const i = Math.floor(f);
    const t = f - i;
    return i >= n ? values[n] : values[i] * (1 - t) + values[i + 1] * t;
  };
}

export interface LoftResult {
  mesh: Mesh;
  /** Ponto da superfície lateral (lado ±1) à altura y, na secção x. */
  surface: (x: number, y: number, side: number) => Vector3;
  top: (x: number) => number;
  windowTop: (x: number) => number;
}

export function buildLoft(spec: LoftSpec, zones: LoftZones): LoftResult {
  const { front, rear, width, floor, belt, greenhouse, roof, tumble, nLower, nUpper, wheels, wheelRadius } = spec;
  const stations = spec.stations ?? 150;
  const archRadius = wheelRadius + 0.075;
  const topFn = lineFn(spec.top, spec.smooth);
  const windowTop = (x: number) => topFn(x) - spec.windowTopGap;
  const half = width / 2;
  const mid = (front + rear) / 2;
  const halfLen = (front - rear) / 2;
  const roofMax = Math.max(...spec.top.map(([, y]) => y));
  const EPS = 1e-4;

  // ── Disposição da volta de cada secção ──
  // Lado direito, de baixo (centro) para cima (centro): canto de baixo (por ângulos), filas de altura no lado
  // (embaladeira, luzes, grelha, para-choques, cintura, topo dos vidros) e canto de cima até ao centro do tejadilho.
  // O lado esquerdo é o espelho. Como o número de filas é o mesmo em todas as secções, cada linha do desenho cai
  // sempre na mesma fila da malha, e as bordas das zonas ficam contínuas (sem dentes).
  const NB = 10;                   // canto de baixo
  const NT = 16;                   // canto de cima, até ao centro
  const RAIL = 2;                  // primeiras filas acima dos vidros: trilho do tejadilho (chapa)
  const refX = (greenhouse[0] + greenhouse[1]) / 2;
  const sculpt: LoftSculpt = spec.sculpt ?? { crease: 0, haunch: 0, scoop: 0, hoodRibs: 0 };
  const DRL_H = 0.018;
  const FRAME_H = 0.014;
  // O vinco do ombro acompanha a cintura, 12 cm abaixo.
  const creaseY = (x: number) => belt(x) - 0.12;
  const innerLevels = (() => {
    const out: number[] = [];
    for (const band of [spec.headlights, spec.taillights]) if (band) out.push(band[0], band[1]);
    if (spec.grille) out.push(spec.grille[0], spec.grille[1]);
    for (const b of [spec.bumperFront, spec.bumperRear]) if (b) out.push(b[0], b[1]);
    if (sculpt.crease > 0) out.push(creaseY(refX) - 0.03, creaseY(refX), creaseY(refX) + 0.022);
    if (spec.drlBand && spec.headlights) out.push(spec.headlights[1] - DRL_H);
    if (spec.grilleFrame && spec.grille) out.push(spec.grille[0] + FRAME_H, spec.grille[1] - FRAME_H);
    const lo = floor + 0.1 + 0.01;
    const hi = belt(refX) - 0.01;
    return [...new Set(out.filter((y) => y > lo && y < hi).map((y) => Math.round(y * 1000) / 1000))].sort((p, q) => p - q);
  })();
  // A linha diurna só existe se a fila dela couber no lado; senão o farol é a lente acesa normal.
  const drlActive = !!(spec.drlBand && spec.headlights && innerLevels.includes(Math.round((spec.headlights[1] - DRL_H) * 1000) / 1000));
  // Número de filas entre níveis consecutivos, fixado na secção de referência (meio do habitáculo).
  const refLevels = [floor + 0.1, ...innerLevels, belt(refX), windowTop(refX)];
  const gapRows = refLevels.slice(1).map((y, k) => Math.max(1, Math.round((y - refLevels[k]) / (k === refLevels.length - 2 ? 0.03 : 0.035))));
  const sideRows = gapRows.reduce((sum, n) => sum + n, 0) + 1;
  const rightLen = NB + sideRows + NT;                 // inclui o centro de baixo (0) e o de cima (último)
  const ring = rightLen + (rightLen - 2);
  type Kind = "bottom" | "side" | "rail" | "top";
  const kindRight: Kind[] = [];
  for (let k = 0; k < rightLen; k++) {
    kindRight.push(k < NB ? "bottom" : k < NB + sideRows ? "side" : k < NB + sideRows + RAIL ? "rail" : "top");
  }
  const kind: Kind[] = [...kindRight];
  for (let k = rightLen - 2; k >= 1; k--) kind.push(kindRight[k]);

  function section(x: number): number[][] {
    const u = (x - mid) / halfLen;
    const au = Math.abs(u);
    const end = smoothstep(1 - spec.endZone, 1, au);
    const yb = floor + 0.08 * smoothstep(0.82, 1, au) + 0.03 * end;
    const yt = topFn(x) - 0.03 * end * end;
    const plan = (1 - 0.06 * smoothstep(0.6, 1, au)) * Math.sqrt(Math.max(0.12, 1 - (spec.endRound * end) ** 2));
    const a = half * plan;
    const cy = (yb + yt) / 2;
    const b = Math.max(0.02, (yt - yb) / 2);
    const beltY = belt(x);
    // Ponto da secção no ângulo th (de -π/2, em baixo, a π/2, em cima; lado direito).
    const point = (th: number): number[] => {
      const c = Math.cos(th);
      const s = Math.sin(th);
      const n = s > 0 ? nUpper : nLower;
      const yN = Math.sign(s) * Math.abs(s) ** (2 / n);
      const zN = Math.sign(c) * Math.abs(c) ** (2 / n);
      const y = cy + b * yN;
      const up = y > beltY ? Math.min(1, (y - beltY) / Math.max(0.05, roofMax - beltY)) : 0;
      // Ombro: o lado recolhe um pouco junto à embaladeira e chega à largura toda na cintura (sem degrau).
      const low = y <= beltY ? 0.965 + 0.035 * Math.sin(0.5 * Math.PI * Math.min(1, Math.max(0, (y - yb) / Math.max(0.05, beltY - yb)))) : 1;
      // Escultura só nos lados (sideW ≈ 1) e abaixo da cintura; nada no tejadilho nem no fundo.
      const sideW = Math.abs(c) ** 0.6;
      let shape = 1;
      if (y < beltY) {
        const cY = beltY - 0.12;
        // Vinco: um ressalto estreito em cima e uma sombra suave por baixo (como numa porta real).
        shape += sculpt.crease * (Math.exp(-(((y - cY) / 0.014) ** 2)) - 0.45 * Math.exp(-(((y - cY + 0.045) / 0.04) ** 2))) * sideW;
        shape -= sculpt.scoop * Math.exp(-(((y - (floor + 0.24)) / 0.06) ** 2)) * sideW;
        wheels.forEach((wx, index) => {
          const d = Math.hypot(x - wx, y - wheelRadius);
          const rearBoost = index === wheels.length - 1 ? 1.35 : 1;
          shape += sculpt.haunch * rearBoost * Math.exp(-(((d - (archRadius + 0.07)) / 0.1) ** 2)) * sideW;
        });
      }
      let yOut = y;
      // Nervuras do capô: duas linhas a 45 % da meia-largura, entre o para-brisas e a ponta.
      if (sculpt.hoodRibs > 0 && s > 0.2 && x > greenhouse[1] + 0.08 && x < front - 0.15) {
        const lateral = Math.abs(zN);
        const along = smoothstep(greenhouse[1] + 0.08, greenhouse[1] + 0.35, x) * (1 - smoothstep(front - 0.45, front - 0.15, x));
        yOut += sculpt.hoodRibs * along * (Math.exp(-(((lateral - 0.42) / 0.07) ** 2)) + 0.35 * Math.exp(-((lateral / 0.12) ** 2)));
      }
      return [x, yOut, a * zN * (1 - tumble * up ** 1.25) * low * shape];
    };
    // Ângulo em que a secção passa à altura y (inverso da superelipse), no lado direito.
    const angleAt = (y: number): number => {
      const t = Math.min(1, Math.max(-1, (y - cy) / b));
      const n = t > 0 ? nUpper : nLower;
      return Math.asin(Math.min(1, Math.max(-1, Math.sign(t) * Math.abs(t) ** (n / 2))));
    };

    // Níveis desta secção, sempre por ordem e dentro da secção (nas pontas o capô/mala fica abaixo da cintura).
    const ceil = yt - 0.012;
    const lv: number[] = [];
    const push = (y: number) => {
      const prev = lv.length ? lv[lv.length - 1] + 0.002 : yb + 0.006;
      lv.push(Math.min(Math.max(y, prev), ceil - 0.002 * (refLevels.length - lv.length)));
    };
    push(floor + 0.1);
    for (const y of innerLevels) push(y);
    push(beltY);
    push(windowTop(x));

    const right: number[][] = [];
    const thSill = angleAt(lv[0]);
    for (let k = 0; k < NB; k++) right.push(point(-Math.PI / 2 + ((thSill + Math.PI / 2) * k) / NB));
    for (let g = 0; g < gapRows.length; g++) {
      for (let r = 0; r < gapRows[g]; r++) {
        const y = lv[g] + ((lv[g + 1] - lv[g]) * r) / gapRows[g];
        right.push([x, y, point(angleAt(y))[2]]);
      }
    }
    const yTop = lv[lv.length - 1];
    right.push([x, yTop, point(angleAt(yTop))[2]]);
    const thTop = angleAt(yTop);
    for (let k = 1; k <= NT; k++) right.push(point(thTop + ((Math.PI / 2 - thTop) * k) / NT));
    right[right.length - 1][2] = 0;                    // centro do tejadilho exatamente ao meio

    const pts = [...right];
    for (let k = right.length - 2; k >= 1; k--) pts.push([x, right[k][1], -right[k][2]]);
    return pts;
  }

  // Secções: mais junto às pontas, e exatamente nas bordas em x das zonas.
  const regular: number[] = [];
  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    regular.push(rear + (front - rear) * (0.4 * t + 0.6 * (0.5 - 0.5 * Math.cos(Math.PI * t))));
  }
  const edges: number[] = [greenhouse[0], greenhouse[1], roof[0], roof[1]];
  for (const p of spec.pillars) edges.push(p.x - p.w, p.x + p.w);
  if (spec.bed) edges.push(spec.bed[0], spec.bed[1]);
  const inner = edges.filter((e) => e > rear + 0.02 && e < front - 0.02);
  const xs = [...regular.filter((x) => inner.every((e) => Math.abs(x - e) > 0.006)), ...inner].sort((p, q) => p - q);
  const sections = xs.map(section);

  // Cavas: os vértices dos lados que caem dentro do círculo sobem até ao arco (bordo redondo).
  const positions: number[] = [];
  for (const s of sections) {
    for (const p of s) {
      let px = p[0];
      let py = p[1];
      if (Math.abs(p[2]) > half * 0.5 && py > floor + 0.015) {
        for (const wx of wheels) {
          const dx = px - wx;
          const dy = py - wheelRadius;
          const d = Math.hypot(dx, dy);
          // Só na vertical, até ao arco: as filas não se cruzam (empurrar na direção do centro dobrava a chapa).
          if (d < archRadius) py = wheelRadius + Math.sqrt(archRadius * archRadius - dx * dx);
        }
      }
      positions.push(px, py, p[2]);
    }
  }
  const v = (i: number, j: number) => i * ring + (((j % ring) + ring) % ring);

  // Tampas em anéis concêntricos (e não em leque): cada face da frente/traseira fica na sua zona.
  const CAP_RINGS = 5;
  function capRings(s: number[][]): [number, number] {
    let cy = 0;
    for (const p of s) cy += p[1];
    cy /= s.length;
    const cx = s[0][0];
    const start = positions.length / 3;
    for (let k = 1; k < CAP_RINGS; k++) {
      const f = k / CAP_RINGS;
      for (const p of s) positions.push(cx, cy + (p[1] - cy) * f, p[2] * f);
    }
    positions.push(cx, cy, 0);
    return [start, positions.length / 3 - 1];
  }
  const [rearStart, rearCenter] = capRings(sections[0]);
  const [frontStart, frontCenter] = capRings(sections[sections.length - 1]);

  const groups = new Map<Material, number[]>();
  const pa = new Vector3();
  const pb = new Vector3();
  const pc = new Vector3();
  const e1 = new Vector3();
  const e2 = new Vector3();
  const nrm = new Vector3();
  const P = (k: number, out: Vector3) => out.set(positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]);

  /**
   * Zona de uma face. `quad` = os vértices do quadrilátero a que a face pertence (as duas metades ficam na mesma
   * zona); `j` = índice na volta da secção (lado/cima), null nas tampas.
   */
  function classify(tri: [number, number, number], quad: number[], j: number | null): Material | null {
    P(tri[0], pa);
    P(tri[1], pb);
    P(tri[2], pc);
    nrm.crossVectors(e1.subVectors(pb, pa), e2.subVectors(pc, pa));
    if (nrm.lengthSq() < 1e-12) return null;                      // degenerada (encostada ao bordo da cava)
    nrm.normalize();
    let x = 0;
    let az = 0;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const k of quad) {
      x += positions[k * 3];
      az += Math.abs(positions[k * 3 + 2]);
      yMin = Math.min(yMin, positions[k * 3 + 1]);
      yMax = Math.max(yMax, positions[k * 3 + 1]);
    }
    x /= quad.length;
    az /= quad.length;
    const anz = Math.abs(nrm.z);
    const beltY = belt(x);

    const tx = (pa.x + pb.x + pc.x) / 3;
    const ty = (pa.y + pb.y + pc.y) / 3;
    for (const wx of wheels) {
      if (Math.hypot(tx - wx, ty - wheelRadius) < archRadius - 0.004 && (anz > 0.2 || nrm.y < -0.5) && az > half * 0.5) return null;
    }
    if (nrm.y < -0.55) return zones.trim;
    const nearFront = x > front - 0.34 && nrm.x > 0.3;
    const nearRear = x < rear + 0.34 && nrm.x < -0.25;
    const inBand = (band: readonly number[]) => yMin >= band[0] - EPS && yMax <= band[1] + EPS;
    if (nearFront) {
      const h = spec.headlights;
      if (h && inBand(h) && az > half * h[2] && az < half * h[3]) {
        if (!drlActive) return zones.headlight;
        return yMin >= h[1] - DRL_H - EPS ? zones.drl : zones.housing;
      }
      const g = spec.grille;
      if (g && inBand(g) && az < half * g[2]) {
        if (spec.grilleFrame && (yMax <= g[0] + FRAME_H + EPS || yMin >= g[1] - FRAME_H - EPS)) return zones.chrome;
        return zones.grille;
      }
      const bf = spec.bumperFront;
      if (bf && inBand(bf)) return zones.bumper;
      if (yMax <= floor + 0.12) return zones.trim;
    }
    if (nearRear) {
      const t = spec.taillights;
      if (t && inBand(t) && az > half * t[2] && az < half * t[3]) return zones.taillight;
      const br = spec.bumperRear;
      if (br && inBand(br)) return zones.bumper;
      if (yMax <= floor + 0.12) return zones.trim;
    }
    if (spec.bed && x > spec.bed[0] && x < spec.bed[1] && nrm.y > 0.6) return zones.trim;
    if (yMax <= floor + 0.1 + EPS && anz > 0.45) return zones.trim;               // embaladeira

    // Habitáculo: só os quadriláteros entre secções da zona dos vidros e acima da cintura.
    if (j !== null && x > greenhouse[0] && x < greenhouse[1] && yMin >= beltY - EPS) {
      const ka = kind[j];
      const kb = kind[(j + 1) % ring];
      if (ka === "rail" || kb === "rail") return zones.body;                         // trilho do tejadilho
      if (ka === "side" && kb === "side") {
        if (yMax > windowTop(x) + EPS) return zones.body;                            // acima dos vidros: trilho do tejadilho
        if (windowTop(x) - beltY < 0.06) return zones.body;                           // ponta do vidro baixa demais: chapa
        for (const p of spec.pillars) if (x > p.x - p.w && x < p.x + p.w) return p.gloss ? zones.pillar : zones.body;
        if (yMin <= beltY + EPS) return zones.seal;                                  // vedante na base do vidro
        return zones.glass;
      }
      if (x > roof[0] && x < roof[1]) return zones.body;                             // tejadilho
      return zones.glass;                                                            // para-brisas e óculo
    }
    return zones.body;
  }

  function add(mat: Material | null, tri: [number, number, number]) {
    if (!mat) return;
    let list = groups.get(mat);
    if (!list) groups.set(mat, (list = []));
    list.push(tri[0], tri[1], tri[2]);
  }

  for (let i = 0; i < sections.length - 1; i++) {
    for (let j = 0; j < ring; j++) {
      const a = v(i, j);
      const b = v(i + 1, j);
      const c = v(i + 1, j + 1);
      const d = v(i, j + 1);
      const quad = [a, b, c, d];
      // Ordem (a, b, d): normal para fora. A zona decide-se pelo quadrilátero inteiro.
      const t1: [number, number, number] = [a, b, d];
      const t2: [number, number, number] = [b, c, d];
      add(classify(t1, quad, j), t1);
      add(classify(t2, quad, j), t2);
    }
  }
  // Tampas: anel exterior (secção) → anéis interiores → centro.
  const last = sections.length - 1;
  const capRing = (start: number, k: number, j: number) => start + (k - 1) * ring + (((j % ring) + ring) % ring);
  for (const [start, center, outer, facing] of [
    [rearStart, rearCenter, 0, -1],
    [frontStart, frontCenter, last, 1],
  ] as const) {
    for (let j = 0; j < ring; j++) {
      for (let k = CAP_RINGS; k >= 1; k--) {
        const outerA = k === CAP_RINGS ? v(outer, j) : capRing(start, k, j);
        const outerB = k === CAP_RINGS ? v(outer, j + 1) : capRing(start, k, j + 1);
        if (k === 1) {
          const tri: [number, number, number] = facing < 0 ? [center, outerA, outerB] : [center, outerB, outerA];
          add(classify(tri, tri, null), tri);
          continue;
        }
        const innerA = capRing(start, k - 1, j);
        const innerB = capRing(start, k - 1, j + 1);
        const quad = [outerA, outerB, innerB, innerA];
        const t1: [number, number, number] = facing < 0 ? [outerA, outerB, innerA] : [outerA, innerA, outerB];
        const t2: [number, number, number] = facing < 0 ? [outerB, innerB, innerA] : [outerB, innerA, innerB];
        add(classify(t1, quad, null), t1);
        add(classify(t2, quad, null), t2);
      }
    }
  }

  // Farol sem linha diurna visível (a fila ficou comprimida no topo da frente): o corpo passa a lente acesa.
  const housingFaces = groups.get(zones.housing);
  if (housingFaces && !groups.has(zones.drl)) {
    groups.delete(zones.housing);
    groups.set(zones.headlight, [...(groups.get(zones.headlight) ?? []), ...housingFaces]);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  const index: number[] = [];
  const materials: Material[] = [];
  for (const [mat, ids] of groups) {
    geometry.addGroup(index.length, ids.length, materials.length);
    for (const id of ids) index.push(id);
    materials.push(mat);
  }
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const mesh = new Mesh(geometry, materials);
  mesh.name = "Body";

  function surface(x: number, y: number, side: number): Vector3 {
    const s = section(x).filter((p) => Math.sign(p[2]) === Math.sign(side)).sort((p, q) => p[1] - q[1]);
    if (s.length === 0) return new Vector3(x, y, side * half);
    if (y <= s[0][1]) return new Vector3(x, y, s[0][2]);
    for (let k = 1; k < s.length; k++) {
      if (y <= s[k][1]) {
        const t = (y - s[k - 1][1]) / (s[k][1] - s[k - 1][1] || 1);
        return new Vector3(x, y, s[k - 1][2] + (s[k][2] - s[k - 1][2]) * t);
      }
    }
    return new Vector3(x, y, s[s.length - 1][2]);
  }

  return { mesh, surface, top: topFn, windowTop };
}
