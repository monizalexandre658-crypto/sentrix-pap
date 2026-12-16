// Gera public/models/mercedes-g63.glb: representação simplificada, feita neste projeto, sem logótipos nem modelos de terceiros.
// Mantém o material "SentrixBody", para o visualizador aplicar a cor registada. Uso: npm run generate:g63-model
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { addWheel, createMaterials, installFileReaderShim } from "./lib/car-kit.mjs";

installFileReaderShim();

const WIDTH = 1.92;
const CABIN_WIDTH = 1.78;
const WHEEL_RADIUS = 0.43;
const WHEEL_X = 1.42;
const SIDES = [-1, 1];

// Materiais do kit (os mesmos dos outros modelos): pintura com verniz, vidro escuro, cromados, borracha.
const m = createMaterials(0x1b1f27);
const { body, glass, trim, chrome, tyre, arch, indicator } = m;
const headlight = m.headlight;
const taillight = m.taillight;

const vehicle = new THREE.Group();
vehicle.name = "MercedesG63";

function add(mesh, name, position = [0, 0, 0], rotation = [0, 0, 0]) {
  mesh.name = name;
  mesh.position.set(...position);
  mesh.rotation.set(...rotation);
  vehicle.add(mesh);
  return mesh;
}

function box(size, position, mat, name, rotation) {
  return add(new THREE.Mesh(new THREE.BoxGeometry(...size), mat), name, position, rotation);
}


// Peça com perfil lateral (x = comprimento, y = altura), com a frente em +x.
function profile(points, depth, mat, name, bevel = 0.045) {
  const shape = new THREE.Shape();
  points.forEach(([x, y], index) => (index === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: depth - bevel * 2,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 4,
  });
  geometry.translate(0, 0, -(depth - bevel * 2) / 2);
  return add(new THREE.Mesh(geometry, mat), name);
}

// Cilindro deitado, com o eixo na direção indicada.
function disc(radius, length, position, mat, name, axis = "z") {
  const rotation = axis === "z" ? [Math.PI / 2, 0, 0] : [0, 0, Math.PI / 2];
  return add(new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 36), mat), name, position, rotation);
}

// ── Carroçaria: linhas retas, a imagem de marca deste veículo ──
profile(
  [[-2.32, 0.5], [-2.35, 1.27], [0.98, 1.3], [2.12, 1.25], [2.32, 1.1], [2.34, 0.52]],
  WIDTH,
  body,
  "LowerBody",
);
profile([[-2.32, 1.25], [-2.26, 2.04], [0.62, 2.04], [1.02, 1.28]], CABIN_WIDTH, body, "Cabin");
box([2.9, 0.05, 1.5], [-0.8, 2.08, 0], trim, "RoofPanel");

// Vidros laterais, com pilares sobre eles.
profile([[-2.12, 1.4], [-2.08, 1.92], [0.55, 1.92], [0.83, 1.4]], CABIN_WIDTH + 0.02, glass, "SideWindows", 0);
for (const side of SIDES) {
  const z = side * (CABIN_WIDTH / 2 + 0.02);
  box([0.1, 0.56, 0.02], [-0.72, 1.66, z], body, `PillarB${side}`);
  box([0.1, 0.56, 0.02], [-1.5, 1.66, z], body, `PillarC${side}`);
  // Friso e puxadores das portas.
  box([3.9, 0.035, 0.02], [-0.1, 1.33, side * (WIDTH / 2 + 0.005)], chrome, `Strip${side}`);
  box([0.16, 0.04, 0.03], [0.1, 1.2, side * (WIDTH / 2 + 0.015)], chrome, `HandleFront${side}`);
  box([0.16, 0.04, 0.03], [-0.95, 1.2, side * (WIDTH / 2 + 0.015)], chrome, `HandleRear${side}`);
  // Espelhos.
  box([0.14, 0.17, 0.2], [0.66, 1.5, side * (CABIN_WIDTH / 2 + 0.13)], body, `Mirror${side}`);
  // Estribos e saídas de escape laterais.
  box([2.3, 0.05, 0.2], [-0.02, 0.54, side * (WIDTH / 2 + 0.08)], trim, `Step${side}`);
  disc(0.045, 0.18, [-0.72, 0.46, side * (WIDTH / 2 + 0.03)], chrome, `ExhaustA${side}`, "x");
  disc(0.045, 0.18, [-0.72, 0.36, side * (WIDTH / 2 + 0.03)], chrome, `ExhaustB${side}`, "x");
}

for (const side of SIDES) {
  const z = side * (CABIN_WIDTH / 2 + 0.025);
  box([2.95, 0.04, 0.02], [-0.78, 1.41, z], trim, `WindowSill${side}`);
  box([2.75, 0.035, 0.02], [-0.78, 1.93, z], trim, `WindowTop${side}`);
  // Juntas das portas: linhas finas e escuras, como num carro real.
  const zBody = side * (WIDTH / 2 + 0.006);
  for (const [x, name] of [[0.62, "Front"], [-0.68, "Middle"], [-1.55, "Rear"]]) {
    box([0.012, 0.74, 0.012], [x, 0.92, zBody], arch, `DoorGap${name}${side}`);
  }
}

// Para-brisas, quase vertical.
const windscreenTilt = Math.atan2(1.02 - 0.62, 2.04 - 1.28);
// Inclinado para trás, a acompanhar a cabine (do pé, à frente, ao topo, atrás).
box([0.02, 0.84, 1.56], [0.83, 1.66, 0], glass, "Windscreen", [0, 0, windscreenTilt]);
box([0.02, 0.5, 1.46], [-2.3, 1.68, 0], glass, "RearWindow");

// ── Frente: grelha de barras verticais e faróis redondos ──
box([0.03, 0.42, 1.12], [2.35, 0.96, 0], trim, "Grille");
for (let index = 0; index < 11; index++) {
  box([0.025, 0.36, 0.018], [2.37, 0.96, -0.45 + index * 0.09], chrome, `GrilleBar${index}`);
}
for (const side of SIDES) {
  const z = side * 0.72;
  disc(0.165, 0.05, [2.33, 1.0, z], chrome, `HeadlightRing${side}`, "x");
  disc(0.135, 0.06, [2.345, 1.0, z], headlight, `Headlight${side}`, "x");
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.012, 8, 36), headlight);
  add(ring, `DaytimeRing${side}`, [2.375, 1.0, z], [0, Math.PI / 2, 0]);
  disc(0.055, 0.04, [2.47, 0.58, side * 0.7], headlight, `FogLight${side}`, "x");
  // Piscas sobre os guarda-lamas, um detalhe típico deste modelo.
  box([0.12, 0.06, 0.1], [2.05, 1.3, side * 0.84], indicator, `Indicator${side}`);
}
box([0.2, 0.26, WIDTH + 0.04], [2.38, 0.58, 0], trim, "FrontBumper");
box([0.04, 0.06, 1.3], [2.48, 0.6, 0], chrome, "FrontBumperStrip");

// ── Traseira: roda de reserva na porta ──
box([0.18, 0.24, WIDTH + 0.04], [-2.4, 0.58, 0], trim, "RearBumper");
for (const side of SIDES) {
  box([0.04, 0.42, 0.14], [-2.37, 1.08, side * 0.82], taillight, `Taillight${side}`);
}
disc(0.4, 0.2, [-2.47, 1.28, 0], tyre, "SpareTyre", "x");
disc(0.27, 0.22, [-2.48, 1.28, 0], body, "SpareCover", "x");
disc(0.06, 0.24, [-2.48, 1.28, 0], chrome, "SpareHub", "x");

// ── Rodas, com guarda-lamas salientes ──
for (const x of [WHEEL_X, -WHEEL_X]) {
  for (const side of SIDES) {
    const z = side * (WIDTH / 2 - 0.08);
    disc(WHEEL_RADIUS + 0.05, 0.02, [x, WHEEL_RADIUS + 0.02, side * (WIDTH / 2 - 0.36)], arch, `Arch${x}${side}`);
    addWheel(vehicle, m, { radius: WHEEL_RADIUS, width: 0.32, x, z, side, name: `Wheel${x}${side}` });

    const flare = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_RADIUS + 0.06, 0.05, 10, 28, Math.PI), trim);
    flare.scale.z = 1.6;
    add(flare, `Flare${x}${side}`, [x, WHEEL_RADIUS, side * (WIDTH / 2 + 0.01)]);
  }
}

const scene = new THREE.Scene();
scene.add(vehicle);

const output = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "models", "mercedes-g63.glb");
mkdirSync(dirname(output), { recursive: true });

new GLTFExporter().parse(
  scene,
  (result) => {
    writeFileSync(output, Buffer.from(result));
    console.log(`Modelo gerado: ${output} (${Buffer.from(result).length} bytes)`);
  },
  (error) => {
    console.error("Falha ao gerar o modelo:", error);
    process.exit(1);
  },
  { binary: true },
);
