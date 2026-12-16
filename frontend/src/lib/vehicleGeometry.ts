import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  CapsuleGeometry,
  CircleGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  LatheGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  type Material,
  type Vector3,
} from "three";
import { buildLoft, type LoftPoint } from "./vehicleLoft.ts";
import type { VehicleShape } from "./vehicleShape.ts";

// Constrói no navegador um veículo 3D a partir das proporções do modelo real (sem ficheiros por modelo).
// Eixos: x = comprimento (frente em +x), y = altura (chão em 0), z = largura.
// A carroçaria é contínua e esculpida (vehicleLoft.ts); a pintura usa o material "SentrixBody", que o
// visualizador recolore com a cor do veículo.

function materials() {
  const standard = (name: string, color: number, metalness: number, roughness: number, extra = {}) =>
    new MeshStandardMaterial({ name, color, metalness, roughness, ...extra });
  return {
    // Pintura metalizada com verniz: o reflexo nítido do estúdio por cima da cor.
    body: new MeshPhysicalMaterial({ name: "SentrixBody", color: 0x8a94a6, metalness: 0.62, roughness: 0.26, clearcoat: 1, clearcoatRoughness: 0.04 }),
    glass: new MeshPhysicalMaterial({ name: "Glass", color: 0x05080d, metalness: 0.1, roughness: 0.04, clearcoat: 0.6, clearcoatRoughness: 0.05, envMapIntensity: 0.55 }),
    seal: standard("WindowSeal", 0x050608, 0.1, 0.5),
    pillar: new MeshPhysicalMaterial({ name: "PillarGloss", color: 0x07090c, metalness: 0.2, roughness: 0.12, clearcoat: 1 }),
    trim: standard("Trim", 0x0e1014, 0.25, 0.55),
    grille: standard("Grille", 0x07080a, 0.4, 0.45),
    chrome: standard("Chrome", 0xeef2f7, 1, 0.08),
    gap: standard("Gap", 0x030405, 0, 1),
    arch: standard("WheelArch", 0x030405, 0, 1, { side: DoubleSide }),
    tyre: standard("Tyre", 0x0c0d10, 0, 0.9),
    rim: standard("Rim", 0x9aa2ad, 1, 0.22),
    rimDark: standard("RimDark", 0x1c2026, 0.85, 0.35),
    brake: standard("BrakeDisc", 0x6b7079, 0.9, 0.38),
    caliper: standard("Caliper", 0x8c1219, 0.3, 0.4),
    head: standard("Headlight", 0xeaf6ff, 0.3, 0.08, { emissive: 0xcfeaff, emissiveIntensity: 1.6 }),
    drl: standard("DaytimeLED", 0xffffff, 0, 0.2, { emissive: 0xe6f3ff, emissiveIntensity: 3.2 }),
    housing: new MeshPhysicalMaterial({ name: "HeadlightHousing", color: 0x0b0f16, metalness: 0.9, roughness: 0.08, clearcoat: 1 }),
    rimFace: standard("RimMachined", 0xf4f7fb, 1, 0.06),
    tail: standard("Taillight", 0xff2a3a, 0.2, 0.18, { emissive: 0xff1426, emissiveIntensity: 1.1 }),
    plate: standard("Plate", 0xeef1f5, 0, 0.6),
  };
}
type Materials = ReturnType<typeof materials>;

function box(size: [number, number, number], position: [number, number, number], material: Material, name: string): Mesh {
  const mesh = new Mesh(new BoxGeometry(...size), material);
  mesh.position.set(...position);
  mesh.name = name;
  return mesh;
}

function tyreGeometry(radius: number, width: number, rimRatio: number): BufferGeometry {
  const inner = radius * rimRatio;
  const half = width / 2;
  const bulge = Math.min(radius * 0.13, (radius - inner) * 0.45);
  const points = [new Vector2(inner, -half * 0.92)];
  for (let step = 0; step <= 14; step++) {
    const angle = -Math.PI / 2 + (step / 14) * Math.PI;
    points.push(new Vector2(radius - bulge + Math.cos(angle) * bulge, Math.sin(angle) * half));
  }
  points.push(new Vector2(inner, half * 0.92));
  const geometry = new LatheGeometry(points, 44);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

// Roda: pneu com flanco, jante côncava com raios (menos e mais largos nos carros antigos), disco e pinça.
function addWheel(group: Group, shape: VehicleShape, m: Materials, x: number, side: number, name: string) {
  const radius = shape.wheelRadius;
  const width = Math.min(0.32, 0.18 + radius * 0.22);
  // O pneu fica à face da carroçaria, como num carro real.
  const z = side * (shape.width / 2 - width / 2 + 0.03);
  const tyre = new Mesh(tyreGeometry(radius, width, shape.rimRatio), m.tyre);
  tyre.position.set(x, radius, z);
  tyre.name = `${name}Tyre`;
  group.add(tyre);

  const rimRadius = radius * shape.rimRatio;
  const face = z + side * (width / 2 - 0.012);
  const barrel = new Mesh(new CylinderGeometry(rimRadius, rimRadius, width * 0.85, 32, 1, true), m.rimDark);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(x, radius, z);
  group.add(barrel);

  const disc = new Mesh(new CylinderGeometry(rimRadius * 0.78, rimRadius * 0.78, 0.022, 28), m.brake);
  disc.rotation.x = Math.PI / 2;
  disc.position.set(x, radius, face - side * 0.085);
  group.add(disc);
  const caliper = box([0.09, 0.15, 0.045], [x - 0.02, radius + rimRadius * 0.55, face - side * 0.07], m.caliper, `${name}Caliper`);
  caliper.rotation.z = -0.35;
  group.add(caliper);

  const lip = new Mesh(new TorusGeometry(rimRadius - 0.01, 0.016, 8, 36), m.rim);
  lip.position.set(x, radius, face);
  group.add(lip);

  const hub = new Mesh(new CylinderGeometry(rimRadius * 0.2, rimRadius * 0.26, 0.05, 18), m.rim);
  hub.rotation.x = Math.PI / 2;
  hub.position.set(x, radius, face - side * 0.03);
  group.add(hub);

  const spokes = shape.era === "classic" || shape.era === "eighties" ? 5 : shape.era === "current" ? 10 : 7;
  const thick = spokes <= 5 ? 0.04 : spokes >= 10 ? 0.018 : 0.028;
  const length = rimRadius * 0.8;
  for (let index = 0; index < spokes; index++) {
    const angle = (index / spokes) * Math.PI * 2;
    const spoke = new Mesh(new CylinderGeometry(thick * 0.6, thick, length, 6), m.rim);
    const middle = rimRadius * 0.22 + length / 2 - 0.02;
    spoke.position.set(x + Math.sin(angle) * middle, radius + Math.cos(angle) * middle, face - side * 0.028);
    spoke.rotation.z = -angle;
    spoke.rotation.x = side * 0.18;            // jante côncava
    spoke.name = `${name}Spoke${index}`;
    group.add(spoke);
    if (shape.era === "current" || shape.era === "modern") {
      const face2 = new Mesh(new BoxGeometry(thick * 1.1, length * 0.92, 0.005), m.rimFace);
      face2.position.set(x + Math.sin(angle) * middle, radius + Math.cos(angle) * middle, face - side * 0.012);
      face2.rotation.z = -angle;
      face2.name = `${name}SpokeFace${index}`;
      group.add(face2);
    }
  }
}

// Cava escura atrás de cada roda (o interior visto pela abertura da carroçaria).
function addArch(group: Group, m: Materials, x: number, radius: number, z: number, depth: number) {
  const geometry = new CylinderGeometry(radius, radius, depth, 36, 1, true, -Math.PI / 2 - 1.25, 2.5 + Math.PI);
  const arch = new Mesh(geometry, m.arch);
  arch.rotation.x = Math.PI / 2;
  arch.position.set(x, radius - 0.075, z);
  group.add(arch);
}

// Junta de porta: tira fina e escura, contínua, colada à superfície lateral.
function addGap(group: Group, m: Materials, surface: (x: number, y: number, side: number) => Vector3, x: number, y0: number, y1: number, side: number, name: string) {
  const steps = 24;
  const halfW = 0.0045;
  const positions: number[] = [];
  const index: number[] = [];
  for (let k = 0; k <= steps; k++) {
    const y = y0 + ((y1 - y0) * k) / steps;
    const zz = surface(x, y, side).z + side * 0.0025;
    positions.push(x - halfW, y, zz, x + halfW, y, zz);
    if (k > 0) {
      const o = (k - 1) * 2;
      if (side > 0) index.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
      else index.push(o, o + 2, o + 1, o + 1, o + 2, o + 3);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const strip = new Mesh(geometry, m.gap);
  strip.name = name;
  group.add(strip);
}

export function buildVehicle(shape: VehicleShape): Group {
  const m = materials();
  const car = new Group();
  car.name = `SentrixVehicle_${shape.body}`;

  const front = shape.length / 2;
  const rear = -shape.length / 2;
  const overhangFront = (shape.length - shape.wheelbase) * (shape.body === "van" ? 0.38 : shape.body === "coupe" ? 0.47 : 0.46);
  const frontAxle = front - overhangFront;
  const rearAxle = frontAxle - shape.wheelbase;
  const cowl = front - shape.hoodLength;
  const roofFront = cowl - shape.windshieldRun;
  const { beltline, height, clearance, hoodHeight, width, roundness } = shape;
  const half = width / 2;
  const boxy = roundness < 0.1;
  const offroad = shape.body === "suv" || shape.body === "pickup";

  const pickupCabRear = rearAxle + shape.wheelbase * 0.38;
  const cabinRearBase =
    shape.body === "pickup" ? pickupCabRear + 0.03 :
    shape.trunkLength > 0 ? rear + shape.trunkLength :
    shape.body === "hatchback" ? rear + 0.1 :
    rear + 0.05;
  const roofRear = Math.min(roofFront - 0.35, cabinRearBase + shape.rearRun);
  const roofDrop = boxy ? 0.01 : shape.body === "hatchback" ? 0.09 : shape.body === "suv" || shape.body === "van" ? 0.04 : 0.05;
  const roofRearY = height - roofDrop;

  // Linha de cima, da frente para trás: ponta do capô, capô, para-brisas, tejadilho, óculo/mala, traseira.
  const nose = roundness * 0.18;
  const top: LoftPoint[] = [
    [front, hoodHeight - 0.05 - nose * 0.5],
    [front - 0.1 - nose, hoodHeight],
    [cowl, beltline + 0.01],
    [roofFront, height],
    [roofRear, roofRearY],
    [cabinRearBase, beltline + (shape.trunkLength > 0 ? 0.02 : 0)],
  ];
  if (shape.body === "pickup") {
    top.push([pickupCabRear - 0.03, beltline + 0.01], [rear + 0.04, beltline], [rear, beltline - 0.02]);
  } else if (shape.trunkLength > 0) {
    top.push([rear + 0.12, beltline + 0.02], [rear, beltline - 0.12]);
  } else {
    top.push([rear, beltline - 0.12]);
  }

  // Faixas das luzes e da grelha, a partir da ponta do capô.
  const noseTop = hoodHeight - 0.05 - nose * 0.5;
  const headBand: Record<VehicleShape["lights"], number> = { round: 0, rect: 0.15, swept: 0.12, slim: 0.06 };
  const headH = headBand[shape.lights];
  const grilleH = offroad ? 0.26 : shape.era === "current" ? 0.12 : 0.16;
  const headTop = noseTop - 0.03;
  const grilleTop = headTop - (shape.lights === "slim" ? 0.04 : 0.02);
  const tailY = shape.body === "sedan" || shape.body === "coupe" ? beltline - 0.1 : beltline - 0.03;
  const bumperFront: [number, number] = [clearance + 0.05, clearance + 0.2];
  const bumperRear: [number, number] = [clearance + 0.05, clearance + 0.2];

  // Pilares: B (preto brilhante) e C nas carroçarias compridas.
  const doorSpan = cowl - cabinRearBase;
  const bPillar = cowl - doorSpan * (shape.doors === 2 ? 0.62 : shape.body === "pickup" ? 0.5 : 0.44);
  const longCabin = shape.body === "estate" || shape.body === "suv" || shape.body === "van";
  const cPillar = longCabin ? cabinRearBase + Math.max(0.35, doorSpan * 0.16) : null;
  const pillars = [{ x: bPillar, w: 0.045, gloss: true }];
  if (cPillar !== null) pillars.push({ x: cPillar, w: 0.06, gloss: false });

  const bumperMaterial = shape.bumpers === "chrome" ? m.chrome : shape.bumpers === "black" || offroad ? m.trim : m.body;
  // Escultura da chapa: forte nos carros atuais, suave nos anos 90/2000, nenhuma nos clássicos e quadrados.
  const sculptLevel = boxy ? 0.25 : shape.era === "current" ? 1 : shape.era === "modern" ? 0.8 : shape.era === "nineties" ? 0.5 : 0.15;
  const sculpt = {
    crease: 0.012 * sculptLevel,
    haunch: (offroad ? 0.022 : 0.03) * sculptLevel,
    scoop: 0.012 * sculptLevel,
    hoodRibs: boxy ? 0 : 0.012 * sculptLevel,
  };
  const premiumTrim = shape.era === "current" || shape.era === "modern";
  const loft = buildLoft(
    {
      front, rear, width, floor: clearance, top,
      smooth: boxy ? 0.02 : 0.05 + roundness * 0.22,
      belt: (x) => beltline + (shape.era === "current" ? 0.025 : 0.01) * ((front - x) / shape.length),
      windowTopGap: boxy ? 0.06 : 0.075,
      greenhouse: [cabinRearBase, cowl],
      roof: [roofRear, roofFront],
      tumble: Math.max(0.04, Math.min(0.2, (1 - shape.cabinWidth / width) * 1.05)),
      nLower: 3.6 + (1 - roundness) * 4.5,
      nUpper: 3 + (1 - roundness) * 3.5,
      endRound: boxy ? 0.18 : 0.28 + roundness * 0.5,
      endZone: boxy ? 0.05 : 0.1 + roundness * 0.06,
      wheels: [frontAxle, rearAxle],
      wheelRadius: shape.wheelRadius,
      headlights: shape.lights === "round" ? null : [headTop - headH, headTop, shape.lightBar ? 0.42 : 0.5, 0.97],
      taillights: shape.lightBar ? [tailY - 0.03, tailY + 0.03, 0, 1] : [tailY - 0.07, tailY + 0.07, 0.48, 1],
      grille: [grilleTop - grilleH - (shape.lights === "round" ? 0.05 : 0), grilleTop - (shape.lights === "round" ? 0.05 : 0), shape.lights === "round" && offroad ? 0.62 : 0.44],
      bumperFront: shape.bumpers === "body" ? null : bumperFront,
      bumperRear: shape.bumpers === "body" ? null : bumperRear,
      pillars,
      bed: shape.body === "pickup" ? [rear + 0.06, pickupCabRear - 0.06] : null,
      sculpt,
      drlBand: shape.lights === "slim" || shape.lights === "swept",
      grilleFrame: premiumTrim && !offroad,
    },
    { body: m.body, glass: m.glass, pillar: m.pillar, trim: m.trim, grille: m.grille, chrome: m.chrome, headlight: m.head, taillight: m.tail, bumper: bumperMaterial, seal: shape.era === "classic" || premiumTrim ? m.chrome : m.seal, drl: m.drl, housing: m.housing },
  );
  car.add(loft.mesh);

  for (const side of [-1, 1]) {
    // Juntas das portas, puxadores e espelho, sobre a superfície curva.
    const doorBottom = clearance + 0.12;
    const doorFront = Math.min(cowl - 0.04, frontAxle - shape.wheelRadius - 0.08);
    const gaps = [doorFront, bPillar - 0.02];
    if (shape.doors === 4 && shape.body !== "pickup") gaps.push(Math.max(rearAxle + shape.wheelRadius + 0.06, cabinRearBase + 0.25));
    gaps.forEach((x, index) => addGap(car, m, loft.surface, x, doorBottom, beltline - 0.03, side, `DoorGap${index}${side}`));

    const handleY = beltline - 0.13;
    const handleMaterial = shape.era === "current" ? m.body : m.chrome;
    const handleXs = [bPillar + 0.18];
    if (shape.doors === 4 && shape.body !== "pickup") handleXs.push(bPillar - 0.42);
    handleXs.forEach((x, index) => {
      const p = loft.surface(x, handleY, side);
      const handle = new Mesh(new CapsuleGeometry(0.013, 0.11, 4, 8), handleMaterial);
      handle.rotation.z = Math.PI / 2;
      handle.position.set(x, handleY, p.z + side * 0.012);
      handle.name = `Handle${index}${side}`;
      car.add(handle);
    });

    const mirrorX = cowl - 0.16;
    const anchor = loft.surface(mirrorX, beltline + 0.02, side);
    const shell = new Mesh(new SphereGeometry(0.1, 18, 12), m.body);
    shell.scale.set(0.78, 0.62, 1.2);
    shell.position.set(mirrorX - 0.02, beltline + 0.09, anchor.z + side * 0.15);
    shell.name = `Mirror${side}`;
    car.add(shell);
    const mirrorGlass = new Mesh(new CircleGeometry(0.075, 18), m.glass);
    mirrorGlass.scale.set(1, 0.66, 1);
    mirrorGlass.rotation.y = -Math.PI / 2;
    mirrorGlass.position.set(mirrorX - 0.098, beltline + 0.09, anchor.z + side * 0.15);
    car.add(mirrorGlass);
    car.add(box([0.06, 0.03, 0.12], [mirrorX, beltline + 0.05, anchor.z + side * 0.06], m.trim, `MirrorArm${side}`));

    if (shape.sideSteps) car.add(box([shape.wheelbase - shape.wheelRadius * 2.4, 0.05, 0.16], [(frontAxle + rearAxle) / 2, clearance - 0.02, side * (half + 0.04)], m.trim, `Step${side}`));

    // Faróis redondos (clássicos e todo-o-terreno quadrados): peças próprias, com aro cromado.
    if (shape.lights === "round") {
      const lightZ = side * (half - 0.22);
      const y = noseTop - 0.13;
      const lamp = new Mesh(new CylinderGeometry(0.085, 0.085, 0.06, 24), m.head);
      lamp.rotation.z = Math.PI / 2;
      lamp.position.set(front + 0.01, y, lightZ);
      lamp.name = `Headlight${side}`;
      car.add(lamp);
      const ring = new Mesh(new TorusGeometry(0.092, 0.015, 8, 28), m.chrome);
      ring.rotation.y = Math.PI / 2;
      ring.position.set(front + 0.04, y, lightZ);
      car.add(ring);
    }

    // Cavas e rodas.
    for (const x of [frontAxle, rearAxle]) {
      addArch(car, m, x, shape.wheelRadius + 0.075, side * (half - 0.2), 0.42);
      if (shape.flares) {
        const flare = new Mesh(new TorusGeometry(shape.wheelRadius + 0.085, 0.045, 8, 28, Math.PI), m.trim);
        flare.position.set(x, shape.wheelRadius, side * (half + 0.005));
        car.add(flare);
      }
      addWheel(car, shape, m, x, side, `Wheel${x > 0 ? "F" : "R"}${side}`);
    }
  }

  // Barras horizontais na grelha (todo-o-terreno e clássicos).
  if (shape.slats) {
    const grilleW = width * (shape.lights === "round" && offroad ? 0.58 : 0.42);
    const y0 = grilleTop - grilleH - (shape.lights === "round" ? 0.05 : 0);
    for (let index = 0; index < 4; index++) {
      car.add(box([0.025, 0.018, grilleW], [front + 0.012, y0 + 0.05 + index * ((grilleH - 0.08) / 3), 0], m.chrome, `Slat${index}`));
    }
  } else if (shape.era === "classic" || shape.era === "eighties") {
    car.add(box([0.025, 0.02, width * 0.42], [front + 0.012, grilleTop - grilleH / 2, 0], m.chrome, "GrilleBar"));
  }

  // Matrículas (sem texto): dão escala à frente e à traseira.
  car.add(box([0.015, 0.11, 0.52], [front + 0.006, clearance + 0.24, 0], m.plate, "PlateFront"));
  car.add(box([0.015, 0.11, 0.52], [rear - 0.006, tailY - 0.2, 0], m.plate, "PlateRear"));

  // Barras no tejadilho.
  if (shape.roofRails) {
    for (const side of [-1, 1]) {
      car.add(box([(roofFront - roofRear) * 0.86, 0.03, 0.035], [(roofFront + roofRear) / 2, height + 0.045 - roofDrop / 2, side * (shape.cabinWidth / 2 - 0.1)], m.trim, `Rail${side}`));
    }
  }

  // Pneu suplente na traseira (todo-o-terreno clássicos).
  if (shape.spareWheel) {
    const spareRadius = shape.wheelRadius * 0.92;
    const spare = new Mesh(tyreGeometry(spareRadius, 0.24, shape.rimRatio), m.tyre);
    spare.rotation.y = Math.PI / 2;
    spare.position.set(rear - 0.13, clearance + (beltline - clearance) * 0.62 + 0.05, 0);
    car.add(spare);
    const cover = new Mesh(new CylinderGeometry(spareRadius * 0.95, spareRadius * 0.95, 0.04, 28), m.body);
    cover.rotation.z = Math.PI / 2;
    cover.position.set(rear - 0.26, spare.position.y, 0);
    car.add(cover);
  }

  return car;
}
