import {
  AdditiveBlending,
  Box3,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  CustomBlending,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  Euler,
  Group,
  LinearFilter,
  Matrix4,
  Mesh,
  NormalBlending,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PlaneGeometry,
  Quaternion,
  RGBAFormat,
  RingGeometry,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  TorusGeometry,
  TubeGeometry,
  Vector3,
  type Material,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { VehicleShape } from "./vehicleShape.ts";

// Transforma o carro 3D num raio-X de estúdio: carroçaria de vidro, mecânica à vista e as peças da SentriX a laranja.
// O interior é ilustrativo e monta-se à medida de cada carro (eixos, capô, habitáculo); serve para o modelo em
// ficheiro e para os construídos no navegador. Eixos: x = comprimento (frente em +x), y = altura, z = largura.

const BODY = "SentrixBody";

type P3 = [number, number, number];

/** Pontos do carro onde estão as peças da SentriX, nas coordenadas do modelo. */
export interface XrayParts {
  device: Vector3;
  power: Vector3;
  relay: Vector3;
  radar: Vector3;
}

interface Frame {
  front: number;
  width: number;
  floor: number;
  belt: number;
  hood: number;
  roof: number;
  cowl: number;
  cabinRear: number;
  /** Comprimento em que o tejadilho desce até à traseira do habitáculo. */
  rearRun: number;
  frontAxle: number;
  rearAxle: number;
  wheel: number;
}

/** Cor do esqueleto: a cor do carro, só ajustada o suficiente para se ver no fundo escuro (preto) ou no claro (branco). */
export function xrayTint(color: string, light = false): Color {
  const paint = new Color(color);
  const { h, s, l } = paint.getHSL({ h: 0, s: 0, l: 0 }, SRGBColorSpace);
  // Pretos e cinzentos quase neutros ficam neutros: ao clareá-los, o resto de azul da tinta notar-se-ia.
  const chroma = s * (1 - Math.abs(2 * l - 1));
  const keep = Math.min(1, Math.max(0, (chroma - 0.04) / 0.08));
  return paint.setHSL(h, s * keep, light ? Math.min(l, 0.6) : Math.max(l, 0.46), SRGBColorSpace);
}

// Cada material do esqueleto é um tom da mesma cor: mais claro nos vidros, mais escuro nos bancos e nas juntas.
const SHADES: Record<string, (tint: Color, light: boolean) => Color> = {
  [BODY]: (tint) => tint.clone(),
  XrayGlass: (tint) => tint.clone().lerp(new Color(0xffffff), 0.45),
  XrayTrim: (tint) => tint.clone().multiplyScalar(0.8),
  XrayLines: (tint, light) => tint.clone().multiplyScalar(light ? 0.7 : 1.15),
  XraySeat: (tint) => tint.clone().multiplyScalar(0.5),
  XraySeatLight: (tint) => tint.clone().multiplyScalar(0.8),
  XrayFloor: (tint) => tint.clone(),
};

function shell(name: string, color: Color, base: number, edge: number, power: number, gloss: number, light: boolean, veil: number): ShaderMaterial {
  return new ShaderMaterial({
    name,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    uniforms: { uColor: { value: color }, uBase: { value: base }, uEdge: { value: edge }, uPower: { value: power }, uGloss: { value: gloss }, uFade: { value: 1 }, uLight: { value: light ? 1 : 0 }, uVeil: { value: veil } },
    vertexShader: `varying vec3 vN; varying vec3 vV;
      void main() {
        vec4 m = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-m.xyz);
        gl_Position = projectionMatrix * m;
      }`,
    fragmentShader: `uniform vec3 uColor; uniform float uBase; uniform float uEdge; uniform float uPower; uniform float uGloss; uniform float uFade; uniform float uLight; uniform float uVeil;
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec3 N = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
        vec3 V = normalize(vV);
        float f = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), uPower);
        vec3 R = reflect(-V, N);
        float strip = smoothstep(0.55, 0.75, R.y) * (1.0 - smoothstep(0.8, 0.96, R.y));
        float side = smoothstep(0.2, 0.9, R.x) * 0.25;
        vec3 col = mix(uColor, mix(uColor, vec3(1.0), 0.45), f * 0.7) * (uBase + uEdge * f) + vec3(0.92) * uGloss * (strip + side * 0.5);
        float alpha = uBase * 0.4 + f * 0.25;
        // Em fundo claro a luz não se soma: o vidro é um véu de cor, com o contorno mais escuro.
        if (uLight > 0.5) {
          col = mix(uColor, uColor * 0.3, f) + vec3(uGloss * 2.0 * strip);
          alpha = min(1.0, uVeil * (1.0 + 3.0 * f));
        }
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        if (uLight > 0.5) gl_FragColor.rgb *= alpha;
        gl_FragColor *= uFade;
      }`,
  });
}

// Ponto de luz redondo e suave, calculado em vez de vir de um ficheiro.
function glowTexture(): DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.min(1, Math.hypot(x - 31.5, y - 31.5) / 31.5);
      data.set([255, 255, 255, Math.round(255 * (1 - d) ** 2.4)], (y * size + x) * 4);
    }
  }
  const texture = new DataTexture(data, size, size, RGBAFormat);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function measure(model: Group, shape?: VehicleShape): Frame {
  const bounds = new Box3().setFromObject(model);
  const axles: number[] = [];
  let wheel = 0;
  const box = new Box3();
  model.traverse((node) => {
    if (!(node instanceof Mesh) || !/^Wheel.*Tyre$/.test(node.name)) return;
    box.setFromObject(node);
    axles.push((box.min.x + box.max.x) / 2);
    wheel = (box.max.y - box.min.y) / 2;
  });
  const length = bounds.max.x - bounds.min.x;
  const height = bounds.max.y;
  const base = {
    frontAxle: axles.length ? Math.max(...axles) : bounds.max.x - length * 0.19,
    rearAxle: axles.length ? Math.min(...axles) : bounds.min.x + length * 0.21,
    wheel: wheel || height * 0.22,
  };
  if (shape) {
    const front = shape.length / 2;
    const rear = -front;
    const cowl = front - shape.hoodLength;
    return {
      ...base,
      front,
      width: shape.width,
      floor: shape.clearance,
      belt: shape.beltline,
      hood: shape.hoodHeight,
      roof: shape.height,
      cowl,
      cabinRear: shape.body === "pickup" ? base.rearAxle + shape.wheelbase * 0.38 : shape.trunkLength > 0 ? rear + shape.trunkLength : rear + 0.08,
      rearRun: shape.rearRun,
    };
  }
  // Modelo em ficheiro: as medidas vêm das próprias peças da carroçaria.
  const lower = model.getObjectByName("LowerBody");
  const cabin = model.getObjectByName("Cabin");
  const low = lower ? new Box3().setFromObject(lower) : bounds;
  const cab = cabin ? new Box3().setFromObject(cabin) : null;
  const belt = lower ? low.max.y : height * 0.66;
  return {
    ...base,
    front: low.max.x,
    width: low.max.z - low.min.z,
    floor: lower ? low.min.y : height * 0.12,
    belt,
    hood: lower ? belt - 0.06 : belt - 0.1,
    roof: cab ? cab.max.y : height,
    cowl: cab ? cab.max.x - 0.1 : bounds.max.x - length * 0.31,
    cabinRear: cab ? cab.min.x : bounds.min.x + 0.1,
    rearRun: cab ? 0.1 : 0.5,
  };
}

// Junta as peças por material: muitas peças pequenas passam a poucas chamadas de desenho.
class Batch {
  private groups = new Map<Material, BufferGeometry[]>();

  add(geometry: BufferGeometry, material: Material, matrix: Matrix4) {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    for (const name of Object.keys(flat.attributes)) if (name !== "position" && name !== "normal") flat.deleteAttribute(name);
    flat.clearGroups();
    flat.applyMatrix4(matrix);
    const list = this.groups.get(material);
    if (list) list.push(flat);
    else this.groups.set(material, [flat]);
  }

  build(parent: Group) {
    for (const [material, list] of this.groups) {
      const merged = mergeGeometries(list);
      list.forEach((geometry) => geometry.dispose());
      if (merged) parent.add(new Mesh(merged, material));
    }
  }
}

function addInterior(car: Group, f: Frame, light: boolean): XrayParts {
  const standard = (color: number, metalness: number, roughness: number) => new MeshStandardMaterial({ color, metalness, roughness });
  const steel = standard(0x8a9ab0, 0.7, 0.55);
  const steelDark = standard(0x4a586c, 0.8, 0.45);
  const dark = standard(0x18212e, 0.5, 0.5);
  const seat = standard(0xffffff, 0.05, 0.6);
  seat.name = "XraySeat";
  const seatLight = standard(0xffffff, 0.05, 0.55);
  seatLight.name = "XraySeatLight";
  const copper = standard(0xb98a5c, 0.9, 0.35);
  const coil = standard(0xe04848, 0.5, 0.35);
  const screen = new MeshBasicMaterial({ color: 0x3f8fe8 });
  // Sempre à vista, desenhadas por cima do vidro: são o que a imagem quer mostrar.
  const sentrix = new MeshBasicMaterial({ name: "SentrixPart", color: 0xff8a1e, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });

  const batch = new Batch();
  const put = (geometry: BufferGeometry, material: Material, at: P3, rotation: P3 = [0, 0, 0], parent?: Matrix4) => {
    const matrix = new Matrix4().compose(new Vector3(...at), new Quaternion().setFromEuler(new Euler(...rotation)), new Vector3(1, 1, 1));
    if (parent) matrix.premultiply(parent);
    batch.add(geometry, material, matrix);
    geometry.dispose();
  };
  const box = (x: number, y: number, z: number, r = 0.04) => new RoundedBoxGeometry(x, y, z, 2, Math.min(r, x / 2.1, y / 2.1, z / 2.1));
  const rod = (a: number, b: number, length: number) => new CylinderGeometry(a, b, length, 18);
  const tube = (points: P3[], radius: number, material: Material, steps = 48, parent?: Matrix4) =>
    put(new TubeGeometry(new CatmullRomCurve3(points.map((p) => new Vector3(...p))), steps, radius, 8), material, [0, 0, 0], [0, 0, 0], parent);

  const { frontAxle: fa, rearAxle: ra, wheel } = f;
  const side = f.width / 1.88;
  const track = f.width / 2 - 0.2;
  const quarter = Math.PI / 2;

  // Chassis, eixos e transmissão.
  const rail = f.floor + 0.1;
  const over = wheel + 0.1;
  for (const z of [-0.46 * side, 0.46 * side]) {
    tube([[f.front - 0.32, over, z], [fa - 0.1, over, z], [fa - 0.5, rail, z], [ra + 0.5, rail, z], [ra, over, z], [ra - 0.5, over, z]], 0.034, steelDark, 80);
  }
  for (const x of [fa - 0.6, (fa + ra) / 2, ra + 0.6]) put(box(0.07, 0.05, 0.92 * side, 0.02), steelDark, [x, rail, 0]);
  const panFront = Math.min(f.cowl, fa - wheel);
  const panRear = Math.max(f.cabinRear, ra + wheel);
  if (panFront - panRear > 0.4) put(box(panFront - panRear, 0.025, f.width - 0.42, 0.01), standard(0x16243a, 0.5, 0.5), [(panFront + panRear) / 2, rail - 0.03, 0]);
  for (const x of [fa, ra]) put(rod(0.026, 0.026, track * 2), steel, [x, wheel, 0], [quarter, 0, 0]);
  put(rod(0.032, 0.032, fa - ra - 0.6), steel, [(fa + ra) / 2 - 0.3, wheel + 0.02, 0], [0, 0, quarter]);
  put(new SphereGeometry(0.12, 20, 14), steelDark, [ra, wheel + 0.02, 0]);
  tube([[fa - 0.1, rail + 0.09, -0.28], [fa - 0.8, rail - 0.01, -0.2], [ra + 0.9, rail - 0.01, -0.2], [ra + 0.3, rail + 0.05, -0.3], [ra - 0.4, rail + 0.08, -0.42]], 0.03, copper, 80);

  // Molas e amortecedores.
  for (const x of [fa, ra]) {
    for (const z of [-track + 0.14, track - 0.14]) {
      const spiral: P3[] = [];
      for (let i = 0; i <= 84; i++) {
        const angle = (i / 84) * Math.PI * 14;
        spiral.push([x + Math.cos(angle) * 0.06, wheel + 0.11 + (i / 84) * 0.26, z + Math.sin(angle) * 0.06]);
      }
      tube(spiral, 0.011, coil, 168);
      put(rod(0.02, 0.02, 0.36), steel, [x, wheel + 0.25, z]);
    }
  }

  // Motor, caixa, radiador e bateria: encolhem nos capôs curtos. y = 0 é o topo do capô.
  const bay = f.front - f.cowl;
  const k = Math.max(0.45, Math.min(1, bay / 1.45));
  const engine = new Matrix4().compose(new Vector3((f.front + f.cowl) / 2, f.hood, 0), new Quaternion(), new Vector3(k, Math.min(1, 0.55 + k * 0.45), side));
  const inBay = (at: P3) => new Vector3(...at).applyMatrix4(engine);
  put(box(0.5, 0.3, 0.46, 0.05), dark, [0, -0.35, 0], [0, 0, 0], engine);
  put(box(0.44, 0.13, 0.36), steel, [0, -0.18, 0], [0, 0, 0], engine);
  for (let i = 0; i < 4; i++) {
    put(rod(0.036, 0.036, 0.06), copper, [-0.17 + i * 0.115, -0.1, 0.06], [0, 0, 0], engine);
    tube([[-0.17 + i * 0.115, -0.21, -0.18], [-0.17 + i * 0.115, -0.23, -0.28], [-0.12 + i * 0.09, -0.31, -0.33]], 0.022, steel, 14, engine);
  }
  put(rod(0.05, 0.05, 0.5), steel, [0.01, -0.32, -0.34], [0, 0, quarter], engine);
  put(rod(0.085, 0.085, 0.04), steel, [0.28, -0.42, 0.06], [0, 0, quarter], engine);
  put(rod(0.055, 0.055, 0.04), steel, [0.28, -0.25, 0.06], [0, 0, quarter], engine);
  put(rod(0.13, 0.19, 0.4), steel, [-0.46, -0.4, 0], [0, 0, quarter], engine);
  put(box(0.05, 0.36, 0.95, 0.015), dark, [0.46, -0.35, 0], [0, 0, 0], engine);
  for (let i = 0; i < 15; i++) put(box(0.012, 0.31, 0.012, 0.004), steel, [0.492, -0.35, -0.42 + i * 0.06], [0, 0, 0], engine);
  put(box(0.24, 0.19, 0.19, 0.02), dark, [-0.3, -0.25, 0.5], [0, 0, 0], engine);
  put(box(0.25, 0.025, 0.2, 0.01), steelDark, [-0.3, -0.145, 0.5], [0, 0, 0], engine);

  // Habitáculo: x a partir da base do para-brisas, y a partir da linha das janelas.
  const at = (x: number, y: number, z: number): P3 => [f.cowl + x, f.belt + y, z * side];
  const row = (x: number, z: number, w: number, heads: number[]) => {
    const g = new Matrix4().makeTranslation(...at(x, 0, z));
    put(box(0.5, 0.13, w, 0.06), seat, [0, -0.54, 0], [0, 0, 0.06], g);
    put(box(0.12, 0.6, w * 0.92, 0.06), seat, [-0.31, -0.21, 0], [0, 0, 0.26], g);
    for (const q of [-1, 1]) {
      put(box(0.48, 0.1, 0.07, 0.03), seatLight, [0, -0.46, q * (w / 2 - 0.03)], [0, 0, 0.06], g);
      put(box(0.1, 0.5, 0.07, 0.03), seatLight, [-0.27, -0.2, q * (w / 2 - 0.03)], [0, 0, 0.26], g);
    }
    for (const h of heads) {
      put(box(0.09, 0.15, 0.24, 0.05), seatLight, [-0.4, 0.15, h], [0, 0, 0.22], g);
      for (const q of [-0.05, 0.05]) put(rod(0.008, 0.008, 0.12), steel, [-0.39, 0.06, h + q], [0, 0, 0.22], g);
    }
  };
  // Os encostos de cabeça têm de caber por baixo do vidro traseiro inclinado.
  const limit = f.cabinRear - f.cowl + 0.5 + f.rearRun * Math.min(1, 0.3 / (f.roof - f.belt));
  const firstRow = -0.79;
  for (const z of [-0.36, 0.36]) row(firstRow, z, 0.46, [0]);
  // Fila de trás (e uma terceira nos carros compridos), só se couber.
  for (let x = Math.max(firstRow - 0.9, limit), n = 0; n < 2 && x <= firstRow - 0.68 && x >= limit; x -= 0.95, n++) row(x, 0, 1.16 * side, [-0.36 * side, 0.36 * side]);

  put(box(0.26, 0.2, 1.36 * side, 0.09), seat, at(-0.09, -0.22, 0));
  put(box(0.16, 0.05, 1.3 * side, 0.02), seatLight, at(-0.13, -0.115, 0));
  put(box(0.02, 0.15, 0.34, 0.015), screen, at(-0.23, -0.07, 0), [0, 0, 0.2]);
  put(box(0.9, 0.16, 0.17, 0.05), dark, at(-0.76, -0.58, 0));
  const wheelAt = new Matrix4().compose(new Vector3(...at(-0.33, -0.14, -0.36)), new Quaternion().setFromEuler(new Euler(0, quarter, 0)), new Vector3(1, 1, 1))
    .multiply(new Matrix4().makeRotationX(0.4));
  put(new TorusGeometry(0.165, 0.016, 10, 40), steelDark, [0, 0, 0], [0, 0, 0], wheelAt);
  for (const a of [0, Math.PI * 0.78, Math.PI * 1.22]) put(box(0.15, 0.022, 0.012, 0.005), steelDark, [Math.sin(a) * -0.08, Math.cos(a) * -0.08, 0], [0, 0, a + quarter], wheelAt);
  put(rod(0.045, 0.045, 0.03), dark, [0, 0, 0], [quarter, 0, 0], wheelAt);

  // Peças da SentriX e os fios entre elas.
  const parts: XrayParts = {
    device: new Vector3(...at(-0.04, -0.05, 0.1)),
    power: inBay([-0.3, -0.11, 0.5]),
    relay: inBay([-0.1, -0.31, -0.5]),
    radar: new Vector3(f.cowl + firstRow - 0.05, f.roof - 0.11, 0),
  };
  const { device, power, relay, radar } = parts;
  put(box(0.15, 0.07, 0.22, 0.02), sentrix, device.toArray());
  put(box(0.1, 0.1, 0.09, 0.015), sentrix, relay.toArray());
  for (const z of [-0.05, 0.05]) put(rod(0.018, 0.018, 0.05), sentrix, [power.x, power.y, power.z + z]);
  put(box(0.11, 0.03, 0.11, 0.014), sentrix, radar.toArray());
  const wire = (points: P3[]) => tube(points, 0.009, sentrix);
  wire([power.toArray(), [(power.x + device.x) / 2, Math.max(power.y, device.y) + 0.02, power.z * 0.75], [device.x + 0.08, device.y, device.z + 0.06], device.toArray()]);
  wire([relay.toArray(), [(relay.x + device.x) / 2, (relay.y + device.y) / 2 + 0.06, relay.z * 0.8], [device.x + 0.08, device.y, device.z - 0.12], device.toArray()]);
  const pillarZ = f.width / 2 - 0.3;
  wire([device.toArray(), [device.x - 0.02, device.y + 0.02, pillarZ * 0.8], [(device.x + radar.x) / 2 + 0.05, (device.y + radar.y) / 2 + 0.05, pillarZ], [radar.x + 0.2, radar.y, pillarZ * 0.7], radar.toArray()]);

  batch.build(car);
  for (const node of car.children) if (node instanceof Mesh && node.material === sentrix) node.renderOrder = 12;

  const texture = glowTexture();
  const glow = new SpriteMaterial({ map: texture, color: 0xff6a00, transparent: true, opacity: 0.4, toneMapped: false, blending: light ? NormalBlending : AdditiveBlending, depthTest: false, depthWrite: false });
  for (const [point, size] of [[device, 0.6], [power, 0.4], [relay, 0.4], [radar, 0.42]] as const) {
    const sprite = new Sprite(glow);
    sprite.position.copy(point);
    sprite.scale.setScalar(size);
    sprite.renderOrder = 13;
    car.add(sprite);
  }
  return parts;
}

/**
 * Troca os materiais do carro por vidro, junta-lhe a mecânica e devolve onde estão as peças da SentriX.
 * O vidro é desenhado em duas passagens (primeiro só a profundidade), para não se verem as faces de trás umas sobre as outras.
 * Com light, o vidro e as luzes são os do estúdio claro.
 */
export function applyXray(model: Group, color: string, shape?: VehicleShape, light = false): XrayParts {
  model.updateMatrixWorld(true);
  const frame = measure(model, shape);
  const originals = new Set<Material>();
  const body = shell(BODY, new Color(), 0.03, 0.9, 3.4, 0.06, light, 0.27);
  const glass = shell("XrayGlass", new Color(), 0.02, 0.55, 3, 0.14, light, 0.1);
  const trim = shell("XrayTrim", new Color(), 0.03, 0.22, 3, 0.01, light, 0.24);
  const lines = new MeshBasicMaterial({ name: "XrayLines", transparent: true, opacity: light ? 0.45 : 0.25, depthWrite: false });
  const lamp = new MeshBasicMaterial({ color: 0xcfe9ff });
  const tail = new MeshBasicMaterial({ color: 0xff3344 });
  const depth = new MeshBasicMaterial({ colorWrite: false });
  const tyre = new MeshStandardMaterial({ color: 0x10151d, metalness: 0.1, roughness: 0.75 });
  // Jantes, discos e pinças ficam como são.
  const kept = new Map<string, Material>();

  const swap = (material: Material): Material | null => {
    const { name } = material;
    if (name === BODY) return body;
    if (name === "Glass") return glass;
    if (/Arch|Plate/.test(name)) return null;
    if (/Gap|Seal/.test(name)) return lines;
    if (/^(Headlight|DaytimeLED)$/.test(name)) return lamp;
    if (/Taillight/.test(name)) return tail;
    if (name === "Tyre") return tyre;
    if (/Rim|Brake|Caliper/.test(name)) {
      if (!kept.has(name)) kept.set(name, material.clone());
      return kept.get(name)!;
    }
    return trim;
  };

  const meshes: Mesh[] = [];
  model.traverse((node) => { if (node instanceof Mesh) meshes.push(node); });
  const inverse = new Matrix4().copy(model.matrixWorld).invert();
  const batch = new Batch();
  const outer = new Group();
  for (const mesh of meshes) {
    const list: Material[] = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    list.forEach((material) => originals.add(material));
    const matrix = new Matrix4().multiplyMatrices(inverse, mesh.matrixWorld);
    if (!Array.isArray(mesh.material)) {
      const next = swap(mesh.material);
      // As juntas do ficheiro do G63 usam o material das cavas: distinguem-se pelo nome da peça.
      const gap = /Gap/.test(mesh.name) ? lines : next;
      if (gap) batch.add(mesh.geometry, gap, matrix);
      mesh.geometry.dispose();
      continue;
    }
    // Peça com vários materiais (a carroçaria construída no navegador): cada grupo segue para o seu material.
    const source = mesh.geometry as BufferGeometry;
    for (const group of source.groups) {
      const next = swap(list[group.materialIndex ?? 0]);
      if (!next) continue;
      const piece = source.index ? source.toNonIndexed() : source.clone();
      const cut = new BufferGeometry();
      for (const name of ["position", "normal"]) {
        const attribute = piece.getAttribute(name);
        const array = attribute.array.slice(group.start * 3, (group.start + group.count) * 3);
        const copy = attribute.clone();
        copy.array = array as typeof copy.array;
        (copy as { count: number }).count = group.count;
        cut.setAttribute(name, copy);
      }
      batch.add(cut, next, matrix);
      piece.dispose();
      cut.dispose();
    }
    source.dispose();
  }
  model.clear();
  batch.build(outer);
  originals.forEach((material) => material.dispose());

  for (const mesh of [...outer.children] as Mesh[]) {
    if (mesh.material === body || mesh.material === glass) {
      const first = new Mesh(mesh.geometry, depth);
      first.name = "DepthPass";
      first.renderOrder = 8;
      outer.add(first);
    }
    mesh.renderOrder = mesh.material === lines ? 11 : mesh.material instanceof ShaderMaterial ? 10 : 0;
  }
  model.add(outer);
  const inner = new Group();
  const parts = addInterior(inner, frame, light);
  model.add(inner);
  tintXray(model, color, light);
  return parts;
}

/** Pinta o esqueleto todo com a cor do carro (o reflexo e o chão incluídos). */
export function tintXray(model: Group, color: string, light = false) {
  const tint = xrayTint(color, light);
  model.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const material = node.material as Material;
    const shade = SHADES[material.name]?.(tint, light);
    if (!shade) return;
    if (material instanceof ShaderMaterial) material.uniforms.uColor.value = shade;
    else if (material instanceof MeshBasicMaterial || material instanceof MeshStandardMaterial) material.color.copy(shade);
  });
}

/** Chão do estúdio: reflexo do carro, luz da cor do carro por baixo e dois anéis. */
export function createXrayFloor(model: Group, floorY: number, length: number, light = false): Group {
  const floor = new Group();
  const mirror = model.clone(true);
  mirror.position.set(0, 2 * floorY, 0);
  mirror.scale.y = -1;
  const copies = new Map<Material, Material>();
  const drop: (Mesh | Sprite)[] = [];
  mirror.traverse((node) => {
    if (node instanceof Sprite || node.name === "DepthPass") drop.push(node as Mesh | Sprite);
    else if (node instanceof Mesh) {
      const original = node.material as Material;
      let copy = copies.get(original);
      if (!copy) {
        copy = original.clone();
        copy.transparent = true;
        copy.depthWrite = false;
        if (copy instanceof ShaderMaterial) copy.uniforms.uFade.value = 0.22;
        else copy.opacity = original.opacity * 0.1;
        copies.set(original, copy);
      }
      node.material = copy;
      node.renderOrder = -2;
    }
  });
  drop.forEach((node) => node.removeFromParent());
  floor.add(mirror);

  const pool = new Mesh(
    new PlaneGeometry(length * 1.7, length * 0.95),
    new MeshBasicMaterial({ name: "XrayFloor", map: glowTexture(), transparent: true, opacity: 0.5, blending: light ? NormalBlending : AdditiveBlending, depthWrite: false }),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.y = floorY + 0.004;
  pool.renderOrder = -1;
  floor.add(pool);
  for (const [radius, opacity] of [[0.58, 0.55], [0.64, 0.22]]) {
    const ring = new Mesh(
      new RingGeometry(length * radius, length * radius + 0.018, 128),
      new MeshBasicMaterial({ name: "XrayFloor", transparent: true, opacity, side: DoubleSide, depthWrite: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = floorY + 0.006;
    ring.renderOrder = -1;
    floor.add(ring);
  }
  return floor;
}

