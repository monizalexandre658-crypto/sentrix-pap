// Gera public/models/generic-car.glb: um automóvel genérico, sem marca nem logótipo.
// É uma peça original deste projeto e provisória: pode ser substituída por um modelo melhor com o mesmo material "SentrixBody".
// Uso: node scripts/generate-car-model.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";

// O GLTFExporter usa FileReader, que só existe no navegador.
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

const LENGTH_SCALE = 1;
const WIDTH = 1.75;

function material(name, color, metalness, roughness, extra = {}) {
  return new THREE.MeshStandardMaterial({ name, color, metalness, roughness, ...extra });
}

// Pintura metalizada com verniz: o visualizador dá-lhe reflexos de um estúdio virtual.
const bodyMaterial = new THREE.MeshPhysicalMaterial({
  name: "SentrixBody",
  color: 0x8a94a6,
  metalness: 0.55,
  roughness: 0.3,
  clearcoat: 1,
  clearcoatRoughness: 0.06,
});
const glassMaterial = new THREE.MeshPhysicalMaterial({ name: "Glass", color: 0x05080e, metalness: 0.1, roughness: 0.04, clearcoat: 1 });
const trimMaterial = material("Trim", 0x101318, 0.2, 0.62);
const chromeMaterial = material("Chrome", 0xe8edf3, 1, 0.12);
const tyreMaterial = material("Tyre", 0x101114, 0, 0.86);
const rimMaterial = material("Rim", 0xb9c1cc, 0.95, 0.22);
const rimDarkMaterial = material("RimDark", 0x24282f, 0.8, 0.4);
const archMaterial = material("WheelArch", 0x030405, 0, 1);
const headlightMaterial = material("Headlight", 0xdff3ff, 0.2, 0.15, { emissive: 0xbfe6ff, emissiveIntensity: 1.3 });
const taillightMaterial = material("Taillight", 0xff3b4a, 0.2, 0.3, { emissive: 0xff2030, emissiveIntensity: 0.9 });

// Perfil curvo: a linha passa suavemente por todos os pontos, como uma carroçaria real.
function curved(points, depth, mat, name, bevel = 0.08) {
  const shape = new THREE.Shape();
  shape.moveTo(...points[0]);
  shape.splineThru(points.slice(1).map(([x, y]) => new THREE.Vector2(x, y)));
  shape.closePath();

  const inner = depth - bevel * 2;
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: inner,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 5,
    curveSegments: 14,
  });
  geometry.translate(0, 0, -inner / 2);

  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = name;
  return mesh;
}

function box(size, position, mat, name) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), mat);
  mesh.position.set(...position);
  mesh.name = name;
  return mesh;
}

// Pneu com flancos arredondados (perfil rodado à volta do eixo), em vez de um cilindro reto.
function tyreGeometry(radius, width) {
  const inner = radius * 0.64;
  const half = width / 2;
  const points = [];
  points.push(new THREE.Vector2(inner, -half));
  for (let step = 0; step <= 12; step++) {
    const angle = -Math.PI / 2 + (step / 12) * Math.PI;
    const bulge = radius * 0.13;
    points.push(new THREE.Vector2(radius - bulge + Math.cos(angle) * bulge, Math.sin(angle) * half));
  }
  points.push(new THREE.Vector2(inner, half));
  const geometry = new THREE.LatheGeometry(points, 48);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

// Jante: aro, cubo e raios duplos, virada para fora do lado indicado.
function wheel(group, radius, width, x, y, z, side, mats, name) {
  const tyreMesh = new THREE.Mesh(tyreGeometry(radius, width), mats.tyre);
  tyreMesh.position.set(x, y, z);
  tyreMesh.name = `${name}Tyre`;
  group.add(tyreMesh);

  const rimRadius = radius * 0.64;
  const face = z + side * (width / 2 - 0.02);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius, rimRadius, width * 0.9, 40, 1, true), mats.rimDark);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(x, y, z);
  barrel.name = `${name}Barrel`;
  group.add(barrel);

  const lip = new THREE.Mesh(new THREE.TorusGeometry(rimRadius - 0.012, 0.018, 8, 40), mats.rim);
  lip.position.set(x, y, face);
  lip.name = `${name}Lip`;
  group.add(lip);

  const dish = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius - 0.02, rimRadius - 0.02, 0.01, 40), mats.rimDark);
  dish.rotation.x = Math.PI / 2;
  dish.position.set(x, y, face - side * 0.06);
  dish.name = `${name}Dish`;
  group.add(dish);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius * 0.24, rimRadius * 0.28, 0.06, 24), mats.rim);
  hub.rotation.x = Math.PI / 2;
  hub.position.set(x, y, face - side * 0.01);
  hub.name = `${name}Hub`;
  group.add(hub);

  const spokes = 5;
  for (let index = 0; index < spokes * 2; index++) {
    const angle = (Math.floor(index / 2) / spokes) * Math.PI * 2 + (index % 2 === 0 ? -0.09 : 0.09);
    const length = rimRadius * 0.78;
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.035, length, 0.03), mats.rim);
    const middle = rimRadius * 0.24 + length / 2 - 0.02;
    spoke.position.set(x + Math.sin(angle) * middle, y + Math.cos(angle) * middle, face - side * 0.02);
    spoke.rotation.z = -angle;
    spoke.name = `${name}Spoke${index}`;
    group.add(spoke);
  }
}


const car = new THREE.Group();
car.name = "GenericCar";

const WHEEL_RADIUS = 0.34;
const WHEEL_X = 1.34;
const SIDES = [-1, 1];

// Perfil lateral da carroçaria (x = comprimento, y = altura), com a frente em +x.
car.add(
  curved(
    [
      [2.2, 0.36], [-2.16, 0.36], [-2.24, 0.6], [-2.18, 0.9], [-1.7, 1.0], [-1.1, 1.08],
      [-0.55, 1.44], [0.3, 1.48], [0.95, 1.12], [1.7, 0.98], [2.2, 0.84], [2.28, 0.58],
    ],
    WIDTH,
    bodyMaterial,
    "Body",
  ),
);

// Vidros: ligeiramente mais largos do que a carroçaria para ficarem visíveis.
car.add(
  curved(
    [[0.86, 1.1], [-1.0, 1.1], [-0.56, 1.4], [0.27, 1.43]],
    WIDTH + 0.02,
    glassMaterial,
    "Windows",
    0,
  ),
);

for (const side of SIDES) {
  const z = side * (WIDTH / 2 + 0.012);
  // Pilar central, juntas das portas, puxadores e friso inferior.
  car.add(box([0.08, 0.36, 0.012], [-0.12, 1.25, z], trimMaterial, `Pillar${side}`));
  car.add(box([0.012, 0.6, 0.012], [0.82, 0.78, z], archMaterial, `DoorGapFront${side}`));
  car.add(box([0.012, 0.66, 0.012], [-0.14, 0.78, z], archMaterial, `DoorGapMiddle${side}`));
  car.add(box([0.012, 0.6, 0.012], [-1.08, 0.82, z], archMaterial, `DoorGapRear${side}`));
  car.add(box([0.15, 0.03, 0.02], [0.45, 0.98, z], chromeMaterial, `HandleFront${side}`));
  car.add(box([0.15, 0.03, 0.02], [-0.5, 0.98, z], chromeMaterial, `HandleRear${side}`));
  car.add(box([2.1, 0.08, 0.04], [-0.05, 0.42, z], trimMaterial, `SideSkirt${side}`));
  // Espelho retrovisor.
  car.add(box([0.16, 0.1, 0.16], [0.78, 1.14, side * (WIDTH / 2 + 0.1)], bodyMaterial, `Mirror${side}`));

  // Faróis afilados e farolins.
  car.add(box([0.1, 0.07, 0.46], [2.2, 0.8, side * 0.56], headlightMaterial, `Headlight${side}`));
  car.add(box([0.06, 0.1, 0.5], [-2.21, 0.86, side * 0.56], taillightMaterial, `Taillight${side}`));
}

// Grelha e para-choques.
car.add(box([0.06, 0.16, 0.8], [2.27, 0.6, 0], trimMaterial, "Grille"));
car.add(box([0.06, 0.012, 0.8], [2.3, 0.63, 0], chromeMaterial, "GrilleStrip"));
car.add(box([0.1, 0.1, WIDTH - 0.2], [2.24, 0.4, 0], trimMaterial, "FrontLip"));
car.add(box([0.1, 0.1, WIDTH - 0.2], [-2.2, 0.42, 0], trimMaterial, "RearDiffuser"));
car.add(box([4.3, 0.1, WIDTH - 0.1], [0, 0.32, 0], trimMaterial, "Underbody"));

// Rodas, com cavas escuras à volta, como nos carros reais.
for (const x of [WHEEL_X, -WHEEL_X]) {
  for (const side of SIDES) {
    const arch = new THREE.Mesh(new THREE.CircleGeometry(WHEEL_RADIUS + 0.07, 40), archMaterial);
    arch.position.set(x, WHEEL_RADIUS + 0.03, side * (WIDTH / 2 + 0.004));
    if (side < 0) arch.rotation.y = Math.PI;
    arch.name = `Arch${x}${side}`;
    car.add(arch);
    wheel(car, WHEEL_RADIUS, 0.24, x, WHEEL_RADIUS, side * (WIDTH / 2 - 0.06), side,
      { tyre: tyreMaterial, rim: rimMaterial, rimDark: rimDarkMaterial }, `Wheel${x}${side}`);
  }
}

car.scale.setScalar(LENGTH_SCALE);

const scene = new THREE.Scene();
scene.add(car);

const output = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "models", "generic-car.glb");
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
