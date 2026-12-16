// Gera um modelo 3D por tipo de carroçaria em public/models/body-<tipo>.glb.
// Nota: a app não usa estes ficheiros (os carros são construídos no navegador, em src/lib/vehicleGeometry.ts);
// ficam como peças de referência.
// São peças originais deste projeto, sem marca nem logótipo: representam o tipo de veículo, não um modelo exato.
// Carroçaria esculpida secção a secção (scripts/lib/car-kit.mjs): lados abaulados, tejadilho mais estreito do que
// a cintura, vidros com pilares, faróis e farolins que acompanham as esquinas, cavas das rodas abertas.
// A pintura usa o material "SentrixBody", que o visualizador recolore com a cor do veículo.
// Uso: node scripts/generate-body-models.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import {
  addHandle, addMirror, addWheel, addWheelArch, buildLoftedBody, createMaterials, exportGlb, installFileReaderShim,
  surfaceLine,
} from "./lib/car-kit.mjs";

installFileReaderShim();

// Medidas aproximadas (metros). x: comprimento (frente em +x); y: altura. top: linha de cima (capô, tejadilho,
// mala); belt: linha de cintura (base dos vidros); greenhouse/roof: zona dos vidros e do tejadilho em x.
// lights.front/rear: [y de baixo, y de cima, fração da meia-largura a partir da qual há farol].
// grille: [y de baixo, y de cima, fração da meia-largura]. doors/handles: posições x.
export const BODY_TYPES = {
  sedan: {
    front: 2.3, rear: -2.26, width: 1.82, floor: 0.34, wheels: [1.38, -1.38], wheelRadius: 0.34, tyreWidth: 0.25,
    top: [[2.3, 0.7], [2.05, 0.86], [1.3, 0.97], [1.0, 1.01], [0.35, 1.43], [-0.45, 1.46], [-1.12, 1.12], [-1.7, 1.03], [-2.26, 0.94]],
    belt: [[2.3, 0.86], [1.0, 0.99], [-1.2, 1.05], [-2.26, 0.99]],
    greenhouse: [-1.24, 1.02], roof: [-0.42, 0.3],
    pillars: [{ x: -0.12, w: 0.05, gloss: true }],
    lights: { front: [0.68, 0.84, 0.48], rear: [0.84, 0.97, 0.42] }, grille: [0.44, 0.66, 0.44],
    doors: [0.92, -0.12, -1.1], handles: [0.42, -0.62],
  },
  hatchback: {
    front: 2.02, rear: -2.04, width: 1.78, floor: 0.34, wheels: [1.28, -1.3], wheelRadius: 0.32, tyreWidth: 0.23,
    top: [[2.02, 0.7], [1.75, 0.85], [1.05, 0.96], [0.82, 1.0], [0.22, 1.43], [-1.2, 1.47], [-1.82, 1.36], [-2.04, 1.02]],
    belt: [[2.02, 0.85], [0.82, 0.98], [-1.6, 1.06], [-2.04, 1.03]],
    greenhouse: [-1.94, 0.86], roof: [-1.28, 0.18],
    pillars: [{ x: -0.24, w: 0.05, gloss: true }],
    lights: { front: [0.68, 0.84, 0.48], rear: [0.86, 1.08, 0.5] }, grille: [0.44, 0.66, 0.44],
    doors: [0.8, -0.24, -1.2], handles: [0.36, -0.72],
  },
  estate: {
    front: 2.34, rear: -2.38, width: 1.84, floor: 0.34, wheels: [1.42, -1.46], wheelRadius: 0.34, tyreWidth: 0.25,
    top: [[2.34, 0.7], [2.05, 0.86], [1.3, 0.97], [1.02, 1.01], [0.4, 1.44], [-1.9, 1.46], [-2.28, 1.34], [-2.38, 1.02]],
    belt: [[2.34, 0.86], [1.02, 0.99], [-2.38, 1.06]],
    greenhouse: [-2.26, 1.04], roof: [-1.92, 0.35],
    pillars: [{ x: -0.1, w: 0.05, gloss: true }, { x: -1.28, w: 0.06 }],
    lights: { front: [0.68, 0.84, 0.48], rear: [0.86, 1.06, 0.5] }, grille: [0.44, 0.66, 0.44],
    doors: [0.92, -0.1, -1.18], handles: [0.42, -0.62],
  },
  coupe: {
    front: 2.32, rear: -2.22, width: 1.86, floor: 0.31, wheels: [1.4, -1.36], wheelRadius: 0.34, tyreWidth: 0.27,
    top: [[2.32, 0.64], [2.05, 0.8], [1.3, 0.91], [1.02, 0.95], [0.25, 1.27], [-0.35, 1.29], [-1.15, 1.02], [-1.8, 0.94], [-2.22, 0.86]],
    belt: [[2.32, 0.8], [1.02, 0.92], [-1.4, 0.97], [-2.22, 0.92]],
    greenhouse: [-1.3, 1.04], roof: [-0.4, 0.18],
    pillars: [],
    lights: { front: [0.62, 0.77, 0.5], rear: [0.78, 0.9, 0.4] }, grille: [0.4, 0.6, 0.42],
    doors: [0.98, -0.66], handles: [-0.4],
  },
  suv: {
    front: 2.38, rear: -2.36, width: 1.92, floor: 0.48, wheels: [1.46, -1.46], wheelRadius: 0.4, tyreWidth: 0.28,
    nLower: 6, nUpper: 4, tumble: 0.14,
    top: [[2.38, 1.02], [2.05, 1.18], [1.3, 1.28], [1.02, 1.32], [0.45, 1.78], [-1.98, 1.81], [-2.28, 1.66], [-2.36, 1.22]],
    belt: [[2.38, 1.18], [1.02, 1.3], [-2.36, 1.37]],
    greenhouse: [-2.22, 1.06], roof: [-2.0, 0.42],
    pillars: [{ x: -0.12, w: 0.06, gloss: true }, { x: -1.36, w: 0.07 }],
    lights: { front: [0.98, 1.14, 0.46], rear: [1.08, 1.3, 0.6] }, grille: [0.64, 0.98, 0.5],
    doors: [0.96, -0.14, -1.24], handles: [0.5, -0.64],
  },
  van: {
    front: 2.46, rear: -2.44, width: 1.94, floor: 0.42, wheels: [1.56, -1.62], wheelRadius: 0.36, tyreWidth: 0.25,
    nLower: 7, nUpper: 5, tumble: 0.06,
    top: [[2.46, 1.02], [2.2, 1.17], [1.62, 1.34], [1.45, 1.4], [0.65, 1.99], [-2.3, 2.02], [-2.44, 1.9]],
    belt: [[2.46, 1.17], [1.4, 1.36], [-2.44, 1.4]],
    greenhouse: [-2.32, 1.5], roof: [-2.3, 0.6],
    pillars: [{ x: 0.3, w: 0.06, gloss: true }, { x: -1.0, w: 0.5 }, { x: -2.05, w: 0.22 }],
    lights: { front: [0.96, 1.12, 0.5], rear: [1.0, 1.5, 0.74] }, grille: [0.62, 0.95, 0.52],
    doors: [1.4, 0.28, -0.9], handles: [0.98, -0.2],
  },
  pickup: {
    front: 2.68, rear: -2.62, width: 1.92, floor: 0.48, wheels: [1.7, -1.75], wheelRadius: 0.4, tyreWidth: 0.28,
    nLower: 6, nUpper: 4, tumble: 0.12, tonneau: [-2.5, -0.74],
    top: [[2.68, 1.02], [2.2, 1.2], [1.3, 1.3], [1.15, 1.34], [0.5, 1.84], [-0.45, 1.86], [-0.6, 1.7], [-0.68, 1.22], [-2.62, 1.2]],
    belt: [[2.68, 1.2], [1.1, 1.32], [-0.6, 1.36], [-2.62, 1.36]],
    greenhouse: [-0.6, 1.16], roof: [-0.45, 0.48],
    pillars: [{ x: 0.3, w: 0.06, gloss: true }],
    lights: { front: [0.98, 1.14, 0.5], rear: [0.84, 1.14, 0.7] }, grille: [0.62, 0.98, 0.55],
    doors: [1.08, 0.28, -0.5], handles: [0.72, -0.1],
  },
};

export function buildCar(type, spec) {
  const m = createMaterials();
  const car = new THREE.Group();
  car.name = `SentrixBody_${type}`;
  const half = spec.width / 2;
  const body = buildLoftedBody(spec, m);
  car.add(body.mesh);

  for (const side of [-1, 1]) {
    // Juntas das portas (da embaladeira à cintura), puxadores e espelho.
    for (const [index, x] of spec.doors.entries()) {
      const top = body.beltFn(x) - 0.01;
      car.add(surfaceLine(body.surface, x, spec.floor + 0.12, top, side, m.grille, `DoorGap${index}${side}`));
    }
    for (const [index, x] of spec.handles.entries()) {
      addHandle(car, m, body.surface(x, body.beltFn(x) - 0.12, side), side, `Handle${index}${side}`);
    }
    const mx = spec.greenhouse[1] - 0.14;
    addMirror(car, m, body.surface(mx, body.beltFn(mx) + 0.02, side), side, `Mirror${side}`);

    // Rodas e cavas.
    for (const x of spec.wheels) {
      const z = side * (half - spec.tyreWidth / 2 - 0.035);
      addWheelArch(car, m, { x, radius: spec.wheelRadius + 0.075, z: side * (half - 0.22), depth: 0.44, name: `Arch${x}${side}` });
      addWheel(car, m, { radius: spec.wheelRadius, width: spec.tyreWidth, x, z, side, name: `Wheel${x}${side}` });
    }
  }

  // Matrículas (sem texto): dão escala e "realidade" à frente e à traseira.
  const plateFront = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.11, 0.52), m.plate);
  plateFront.position.set(spec.front + 0.005, spec.grille[0] - 0.04, 0);
  plateFront.name = "PlateFront";
  car.add(plateFront);
  const plateRear = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.11, 0.52), m.plate);
  plateRear.position.set(spec.rear - 0.005, spec.lights.rear[0] - 0.12, 0);
  plateRear.name = "PlateRear";
  car.add(plateRear);
  return car;
}

const outputDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "models");
mkdirSync(outputDir, { recursive: true });
const only = process.argv[2];
for (const [type, spec] of Object.entries(BODY_TYPES)) {
  if (only && only !== type) continue;
  const data = await exportGlb(GLTFExporter, buildCar(type, spec));
  const output = join(outputDir, `body-${type}.glb`);
  writeFileSync(output, data);
  console.log(`Modelo gerado: ${output} (${data.length} bytes)`);
}
