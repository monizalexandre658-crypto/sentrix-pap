// Kit partilhado dos modelos 3D do SentriX: materiais, rodas e carroçaria "esculpida" (lofted).
// Tudo é geometria original deste projeto: sem marcas, logótipos nem modelos de terceiros.
// A pintura usa o material "SentrixBody", que o visualizador recolore com a cor do veículo.
import * as THREE from "three";

// O GLTFExporter usa FileReader, que só existe no navegador.
export function installFileReaderShim() {
  globalThis.FileReader = class {
    readAsArrayBuffer(blob) {
      blob.arrayBuffer().then((buffer) => {
        this.result = buffer;
        this.onloadend?.();
      });
    }
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buffer) => {
        this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`;
        this.onloadend?.();
      });
    }
  };
}

function std(name, color, metalness, roughness, extra = {}) {
  return new THREE.MeshStandardMaterial({ name, color, metalness, roughness, ...extra });
}

// ── Materiais ─────────────────────────────────────────────────────────────────
export function createMaterials(bodyColor = 0x8a94a6) {
  return {
    // Pintura metalizada com verniz (o verniz dá o reflexo nítido do estúdio por cima da cor).
    body: new THREE.MeshPhysicalMaterial({
      name: "SentrixBody", color: bodyColor, metalness: 0.62, roughness: 0.26, clearcoat: 1, clearcoatRoughness: 0.04,
    }),
    // Vidro escuro: quase preto, com o reflexo do verniz.
    glass: new THREE.MeshPhysicalMaterial({
      name: "Glass", color: 0x070b12, metalness: 0.05, roughness: 0.02, clearcoat: 1, clearcoatRoughness: 0.02,
    }),
    trim: std("Trim", 0x0d0f13, 0.25, 0.55),           // plásticos pretos (embaladeiras, para-choques)
    pillar: new THREE.MeshPhysicalMaterial({ name: "PillarGloss", color: 0x07090c, metalness: 0.2, roughness: 0.12, clearcoat: 1 }),
    grille: std("Grille", 0x07080a, 0.4, 0.45),
    chrome: std("Chrome", 0xeef2f7, 1, 0.08),
    tyre: std("Tyre", 0x0c0d10, 0, 0.9),
    tyreWall: std("TyreWall", 0x141519, 0, 0.78),
    rim: std("Rim", 0xc4cbd5, 1, 0.18),
    rimDark: std("RimDark", 0x1c2026, 0.85, 0.35),
    brake: std("BrakeDisc", 0x6b7079, 0.9, 0.38),
    caliper: std("Caliper", 0xb3121c, 0.3, 0.35),
    arch: new THREE.MeshStandardMaterial({ name: "WheelArch", color: 0x030405, metalness: 0, roughness: 1, side: THREE.DoubleSide }),
    headlight: std("Headlight", 0xeaf6ff, 0.3, 0.08, { emissive: 0xcfeaff, emissiveIntensity: 1.6 }),
    headlightHousing: std("HeadlightHousing", 0x1a1f27, 0.9, 0.12),
    taillight: std("Taillight", 0xff2a3a, 0.2, 0.18, { emissive: 0xff1426, emissiveIntensity: 1.1 }),
    indicator: std("Indicator", 0xffa640, 0.2, 0.3, { emissive: 0xff8a20, emissiveIntensity: 0.6 }),
    plate: std("Plate", 0xeef1f5, 0, 0.6),
  };
}

// ── Rodas ─────────────────────────────────────────────────────────────────────
// Pneu com flancos arredondados e banda de rolamento (perfil rodado à volta do eixo).
function tyreGeometry(radius, width) {
  const inner = radius * 0.66;
  const half = width / 2;
  const bulge = radius * 0.12;
  const points = [new THREE.Vector2(inner, -half * 0.92)];
  for (let step = 0; step <= 16; step++) {
    const angle = -Math.PI / 2 + (step / 16) * Math.PI;
    points.push(new THREE.Vector2(radius - bulge + Math.cos(angle) * bulge, Math.sin(angle) * half));
  }
  points.push(new THREE.Vector2(inner, half * 0.92));
  const geometry = new THREE.LatheGeometry(points, 56);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

/**
 * Roda completa virada para fora (side = ±1): pneu, jante de 10 raios côncava, disco de travão e pinça.
 * (x, y, z) é o centro da roda; z já é a posição do plano médio do pneu.
 */
export function addWheel(group, m, { radius, width, x, y = radius, z, side, name, spokes = 10, caliper = true }) {
  const tyre = new THREE.Mesh(tyreGeometry(radius, width), m.tyre);
  tyre.position.set(x, y, z);
  tyre.name = `${name}Tyre`;
  group.add(tyre);

  const rimRadius = radius * 0.66;
  const face = z + side * (width / 2 - 0.015);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius, rimRadius, width * 0.86, 40, 1, true), m.rimDark);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(x, y, z);
  barrel.name = `${name}Barrel`;
  group.add(barrel);

  // Disco de travão e pinça, visíveis entre os raios.
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius * 0.78, rimRadius * 0.78, 0.025, 36), m.brake);
  disc.rotation.x = Math.PI / 2;
  disc.position.set(x, y, face - side * 0.09);
  disc.name = `${name}Disc`;
  group.add(disc);
  if (caliper) {
    const cal = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.16, 0.05), m.caliper);
    cal.position.set(x - 0.02, y + rimRadius * 0.55, face - side * 0.075);
    cal.rotation.z = -0.35;
    cal.name = `${name}Caliper`;
    group.add(cal);
  }

  // Aro exterior polido.
  const lip = new THREE.Mesh(new THREE.TorusGeometry(rimRadius - 0.01, 0.016, 8, 48), m.rim);
  lip.position.set(x, y, face);
  lip.name = `${name}Lip`;
  group.add(lip);

  // Cubo com tampa.
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius * 0.2, rimRadius * 0.26, 0.05, 24), m.rim);
  hub.rotation.x = Math.PI / 2;
  hub.position.set(x, y, face - side * 0.035);
  hub.name = `${name}Hub`;
  group.add(hub);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius * 0.11, rimRadius * 0.11, 0.012, 20), m.rimDark);
  cap.rotation.x = Math.PI / 2;
  cap.position.set(x, y, face - side * 0.006);
  cap.name = `${name}Cap`;
  group.add(cap);

  // Raios inclinados para dentro (jante côncava): mais finos junto ao aro.
  const length = rimRadius * 0.8;
  for (let index = 0; index < spokes; index++) {
    const angle = (index / spokes) * Math.PI * 2;
    const geometry = new THREE.CylinderGeometry(0.014, 0.024, length, 6);
    const spoke = new THREE.Mesh(geometry, m.rim);
    const middle = rimRadius * 0.22 + length / 2 - 0.02;
    spoke.position.set(x + Math.sin(angle) * middle, y + Math.cos(angle) * middle, face - side * 0.03);
    spoke.rotation.z = -angle;
    spoke.rotation.x = side * 0.18;          // concavidade
    spoke.name = `${name}Spoke${index}`;
    group.add(spoke);
  }
}

// ── Carroçaria esculpida ──────────────────────────────────────────────────────
const smoothstep = (a, b, v) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Interpolação suave (Catmull-Rom) de uma linha y(x) dada por pontos [x, y], com x crescente ou decrescente. */
function curveFn(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  const curve = new THREE.SplineCurve(sorted.map(([x, y]) => new THREE.Vector2(x, y)));
  const samples = curve.getSpacedPoints(400).sort((a, b) => a.x - b.x);
  return (x) => {
    if (x <= samples[0].x) return samples[0].y;
    if (x >= samples[samples.length - 1].x) return samples[samples.length - 1].y;
    let lo = 0;
    let hi = samples.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].x <= x) lo = mid; else hi = mid;
    }
    const a = samples[lo];
    const b = samples[hi];
    const t = (x - a.x) / (b.x - a.x || 1);
    return a.y + (b.y - a.y) * t;
  };
}

/**
 * Constrói uma carroçaria contínua secção a secção ao longo do comprimento (x; frente em +x).
 * Cada secção é um retângulo arredondado (superelipse) entre o fundo e a linha do tejadilho, mais estreito
 * em cima (tumblehome), com a frente e a traseira arredondadas em planta. Depois "pinta" cada face pela zona:
 * vidros, pilares, tejadilho, faróis, farolins, grelha, embaladeiras e cavas das rodas (abertas).
 */
export function buildLoftedBody(spec, m) {
  const {
    front, rear, width, floor, top, belt, greenhouse, roof, tumble = 0.17, nLower = 5, nUpper = 3.2,
    wheels, wheelRadius, lights, grille, pillars = [], tonneau = null, stations = 140, ring = 84,
  } = spec;
  const topFn = curveFn(top);
  const beltFn = typeof belt === "number" ? () => belt : curveFn(belt);
  const half = width / 2;
  const mid = (front + rear) / 2;
  const halfLen = (front - rear) / 2;
  const roofMax = Math.max(...top.map(([, y]) => y));

  // Pontos de uma secção (sem tampas): devolve [x, y, z] em volta, começando em baixo ao centro.
  function section(x) {
    const u = (x - mid) / halfLen;                           // -1 traseira, +1 frente
    const au = Math.abs(u);
    const end = smoothstep(0.9, 1, au);                      // arredondamento das pontas
    const yb = floor + 0.1 * smoothstep(0.8, 1, au) + 0.05 * end;
    const yt = topFn(x) - 0.06 * end * end;
    const plan = (1 - 0.09 * smoothstep(0.62, 1, au)) * Math.sqrt(Math.max(0.15, 1 - (0.62 * end) ** 2));
    const a = half * plan;
    const cy = (yb + yt) / 2;
    const b = (yt - yb) / 2;
    const beltY = beltFn(x);
    const pts = [];
    for (let j = 0; j < ring; j++) {
      const th = -Math.PI / 2 + (j / ring) * Math.PI * 2;
      const c = Math.cos(th);
      const s = Math.sin(th);
      const yN = Math.sign(s) * Math.abs(s) ** (2 / (s > 0 ? nUpper : nLower));
      const zN = Math.sign(c) * Math.abs(c) ** (2 / (s > 0 ? nUpper : nLower));
      const y = cy + b * yN;
      // Tumblehome: acima da cintura, os lados recolhem até ao tejadilho.
      const up = y > beltY ? Math.min(1, (y - beltY) / Math.max(0.05, roofMax - beltY)) : 0;
      // Abaixo da cintura, um ligeiro "ombro" (o lado é mais largo a meio do que em baixo).
      const low = y <= beltY ? 0.965 + 0.035 * Math.sin(Math.PI * Math.min(1, Math.max(0, (y - yb) / Math.max(0.05, beltY - yb)))) : 1;
      const z = a * zN * (1 - tumble * up ** 1.25) * low;
      pts.push([x, y, z]);
    }
    return { pts, beltY, yt, yb };
  }

  const xs = [];
  for (let i = 0; i <= stations; i++) {
    // Mais secções junto às pontas (onde a forma muda depressa).
    const t = i / stations;
    const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
    xs.push(rear + (front - rear) * (0.35 * t + 0.65 * eased));
  }
  const sections = xs.map(section);

  const positions = [];
  for (const s of sections) for (const p of s.pts) positions.push(...p);
  // Centros das tampas (traseira e frente).
  const capIndex = (s) => {
    const n = s.pts.length;
    let cy = 0;
    for (const p of s.pts) cy += p[1];
    positions.push(s.pts[0][0], cy / n, 0);
    return positions.length / 3 - 1;
  };
  const rearCap = capIndex(sections[0]);
  const frontCap = capIndex(sections[sections.length - 1]);

  const groups = new Map();                                    // material -> índices
  const v = (i, j) => i * ring + (j % ring);
  const P = (k) => new THREE.Vector3(positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]);

  function classify(a, b, c) {
    const pa = P(a);
    const pb = P(b);
    const pc = P(c);
    const center = pa.clone().add(pb).add(pc).multiplyScalar(1 / 3);
    const n = pb.clone().sub(pa).cross(pc.clone().sub(pa)).normalize();
    const { x, y, z } = center;
    const az = Math.abs(z);
    const anz = Math.abs(n.z);
    const beltY = beltFn(x);

    // Cavas das rodas: os lados abrem à volta de cada roda (dentro fica a cava escura).
    for (const wx of wheels) {
      if (Math.hypot(x - wx, y - wheelRadius) < wheelRadius + 0.075 && anz > 0.25 && az > half * 0.55) return null;
    }
    if (n.y < -0.55) return m.trim;                                                        // fundo
    // Frente: faróis nas esquinas, grelha ao centro, entrada de ar em baixo.
    if (x > front - 0.32 && n.x > 0.3) {
      if (y > lights.front[0] && y < lights.front[1] && az > half * lights.front[2] && az < half * 0.97) return m.headlight;
      if (y > grille[0] && y < grille[1] && az < half * grille[2]) return m.grille;
      if (y < floor + 0.2 && az < half * 0.78) return m.grille;
    }
    // Traseira: farolins nas esquinas (contornam um pouco para os lados).
    if (x < rear + 0.3 && n.x < -0.25) {
      if (y > lights.rear[0] && y < lights.rear[1] && az > half * lights.rear[2]) return m.taillight;
      if (y < floor + 0.16) return m.trim;
    }
    // Caixa de carga (pick-up): tampa preta.
    if (tonneau && x > tonneau[0] && x < tonneau[1] && n.y > 0.6) return m.trim;
    // Embaladeiras pretas, junto ao fundo.
    if (y < floor + 0.11 && anz > 0.45) return m.trim;
    // Habitáculo: vidros, pilares e tejadilho.
    if (y > beltY + 0.015 && x > greenhouse[0] && x < greenhouse[1]) {
      const onRoof = x > roof[0] && x < roof[1] && n.y > 0.72;
      if (onRoof) return m.body;
      for (const p of pillars) {
        if (Math.abs(x - p.x) < p.w && anz > 0.45) return p.gloss ? m.pillar : m.body;
      }
      // Arestas entre o para-brisas (ou o óculo) e os vidros laterais: pilares A e C.
      if (anz > 0.32 && anz < 0.74 && (x > roof[1] - 0.05 || x < roof[0] + 0.05)) return m.body;
      return m.glass;
    }
    if (Math.abs(y - beltY) < 0.016 && anz > 0.55 && x > greenhouse[0] && x < greenhouse[1]) return m.chrome;  // friso da cintura
    return m.body;
  }

  function face(a, b, c) {
    const mat = classify(a, b, c);
    if (!mat) return;
    if (!groups.has(mat)) groups.set(mat, []);
    groups.get(mat).push(a, b, c);
  }

  for (let i = 0; i < sections.length - 1; i++) {
    for (let j = 0; j < ring; j++) {
      const a = v(i, j);
      const b = v(i + 1, j);
      const c = v(i + 1, j + 1);
      const d = v(i, j + 1);
      // Ordem (a, b, d): normal para fora (x ao longo do carro, j à volta da secção).
      face(a, b, d);
      face(b, c, d);
    }
  }
  // Tampas: em leque a partir do centro.
  const last = sections.length - 1;
  for (let j = 0; j < ring; j++) {
    face(rearCap, v(0, j), v(0, j + 1));          // normal para trás (-x)
    face(frontCap, v(last, j + 1), v(last, j));   // normal para a frente (+x)
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  const index = [];
  const materials = [];
  for (const [mat, ids] of groups) {
    geometry.addGroup(index.length, ids.length, materials.length);
    index.push(...ids);
    materials.push(mat);
  }
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, materials);
  mesh.name = "Body";

  /** Ponto na superfície lateral (lado side) à altura y, na secção x: para pôr puxadores, juntas e espelhos. */
  function surface(x, y, side) {
    const s = section(x);
    let best = s.pts[0];
    for (const p of s.pts) {
      if (Math.sign(p[2]) !== side) continue;
      if (Math.abs(p[1] - y) < Math.abs(best[1] - y) || Math.sign(best[2]) !== side) best = p;
    }
    return new THREE.Vector3(best[0], y, best[2]);
  }

  return { mesh, surface, section, beltFn, topFn };
}

/** Linha fina que segue a superfície lateral, de y0 a y1, na posição x (juntas das portas). */
export function surfaceLine(surface, x, y0, y1, side, mat, name, thickness = 0.008) {
  const steps = 14;
  const positions = [];
  const index = [];
  for (let k = 0; k <= steps; k++) {
    const y = y0 + ((y1 - y0) * k) / steps;
    const p = surface(x, y, side);
    const z = p.z + side * 0.0035;
    positions.push(x - thickness / 2, y, z, x + thickness / 2, y, z);
    if (k > 0) {
      const o = (k - 1) * 2;
      if (side > 0) index.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
      else index.push(o, o + 2, o + 1, o + 1, o + 2, o + 3);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = name;
  return mesh;
}

/** Cava escura atrás de cada roda (o interior visto pela abertura da carroçaria). */
export function addWheelArch(group, m, { x, radius, z, depth, name }) {
  const geometry = new THREE.CylinderGeometry(radius, radius, depth, 40, 1, true, -Math.PI / 2 - 1.25, 2.5 + Math.PI);
  const arch = new THREE.Mesh(geometry, m.arch);
  arch.rotation.x = Math.PI / 2;
  arch.position.set(x, radius - 0.06, z);
  arch.name = name;
  group.add(arch);
}

/** Espelho retrovisor arredondado, num braço curto, colado à superfície. */
export function addMirror(group, m, anchor, side, name) {
  const shell = new THREE.Mesh(new THREE.SphereGeometry(0.1, 20, 14), m.body);
  shell.scale.set(0.75, 0.62, 1.25);
  shell.position.set(anchor.x - 0.02, anchor.y + 0.07, anchor.z + side * 0.15);
  shell.name = `${name}Shell`;
  group.add(shell);
  const glass = new THREE.Mesh(new THREE.CircleGeometry(0.075, 20), m.glass);
  glass.scale.set(1, 0.66, 1);
  glass.rotation.y = -Math.PI / 2;
  glass.position.set(anchor.x - 0.095, anchor.y + 0.07, anchor.z + side * 0.15);
  glass.name = `${name}Glass`;
  group.add(glass);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.03, 0.12), m.trim);
  arm.position.set(anchor.x, anchor.y + 0.04, anchor.z + side * 0.06);
  arm.name = `${name}Arm`;
  group.add(arm);
}

/** Puxador da porta: barra cromada fina, colada à superfície. */
export function addHandle(group, m, anchor, side, name) {
  const handle = new THREE.Mesh(new THREE.CapsuleGeometry(0.014, 0.12, 4, 8), m.chrome);
  handle.rotation.z = Math.PI / 2;
  handle.position.set(anchor.x, anchor.y, anchor.z + side * 0.012);
  handle.name = name;
  group.add(handle);
}

/** Exporta a cena para .glb. */
export async function exportGlb(GLTFExporter, object) {
  const scene = new THREE.Scene();
  scene.add(object);
  const result = await new GLTFExporter().parseAsync(scene, { binary: true });
  return Buffer.from(result);
}
