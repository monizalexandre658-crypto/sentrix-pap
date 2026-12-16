// Descrição de um veículo para o modelo 3D: medidas reais aproximadas, tipo de carroçaria e estilo da época.
// Não contém nenhum desenho de marca (logótipos, grelhas próprias, assinaturas de luz): só proporções e estilo geral.

export type BodyType = "sedan" | "hatchback" | "estate" | "coupe" | "suv" | "van" | "pickup";
export type Era = "classic" | "eighties" | "nineties" | "modern" | "current";
export type LightStyle = "round" | "rect" | "swept" | "slim";

export interface VehicleShape {
  body: BodyType;
  era: Era;
  length: number;
  width: number;
  height: number;
  wheelbase: number;
  wheelRadius: number;
  rimRatio: number;
  clearance: number;
  beltline: number;
  hoodHeight: number;
  hoodLength: number;
  windshieldRun: number;
  rearRun: number;
  trunkLength: number;
  roundness: number;
  cabinWidth: number;
  lights: LightStyle;
  bumpers: "chrome" | "black" | "body";
  // Detalhes opcionais que mudam muito o aspeto de certos veículos.
  spareWheel: boolean;
  roofRails: boolean;
  flares: boolean;
  slats: boolean;
  sideSteps: boolean;
  lightBar: boolean;
  doors: 2 | 4;
}

// Opções de catálogo: medidas reais (comprimento, largura, altura) e particularidades.
export interface ShapeOptions {
  dims?: [number, number, number];
  boxy?: boolean;
  round?: boolean;
  spare?: boolean;
  rails?: boolean;
  flares?: boolean;
  slats?: boolean;
  steps?: boolean;
  twoDoor?: boolean;
  fastRoof?: boolean;
  wedge?: boolean;
  era?: Era;
  // Fração da altura (acima do chão do carro) onde começam as janelas; maior = janelas mais baixas.
  belt?: number;
  // Altura livre ao solo, em metros (todo-o-terreno militares e afins).
  clearance?: number;
}

export function eraOf(year: number | null): Era | null {
  if (year === null || !Number.isFinite(year)) return null;
  if (year < 1980) return "classic";
  if (year < 1994) return "eighties";
  if (year < 2005) return "nineties";
  if (year < 2017) return "modern";
  return "current";
}

const ERA_STYLE: Record<Era, { roundness: number; lights: LightStyle; bumpers: VehicleShape["bumpers"]; rimRatio: number; wheelScale: number }> = {
  classic: { roundness: 0.3, lights: "round", bumpers: "chrome", rimRatio: 0.52, wheelScale: 0.9 },
  eighties: { roundness: 0.1, lights: "rect", bumpers: "black", rimRatio: 0.56, wheelScale: 0.92 },
  nineties: { roundness: 0.55, lights: "swept", bumpers: "body", rimRatio: 0.6, wheelScale: 0.96 },
  modern: { roundness: 0.48, lights: "swept", bumpers: "body", rimRatio: 0.7, wheelScale: 1 },
  current: { roundness: 0.42, lights: "slim", bumpers: "body", rimRatio: 0.77, wheelScale: 1.04 },
};

// Medidas típicas de cada tipo nos dias de hoje, usadas quando o modelo não está no catálogo.
const TYPICAL: Record<BodyType, [number, number, number]> = {
  sedan: [4.7, 1.83, 1.45],
  hatchback: [4.1, 1.77, 1.47],
  estate: [4.75, 1.83, 1.48],
  coupe: [4.5, 1.85, 1.33],
  suv: [4.6, 1.87, 1.66],
  van: [4.9, 1.92, 1.9],
  pickup: [5.3, 1.9, 1.85],
};

// Carros antigos eram mais pequenos, sobretudo mais estreitos.
const ERA_SIZE: Record<Era, [number, number]> = {
  classic: [0.9, 0.86],
  eighties: [0.93, 0.9],
  nineties: [0.96, 0.94],
  modern: [0.99, 0.98],
  current: [1, 1],
};

export function buildShape(body: BodyType, era: Era, options: ShapeOptions = {}, scaleTypical = true): VehicleShape {
  const style = ERA_STYLE[era];
  let [length, width, height] = options.dims ?? TYPICAL[body];
  if (!options.dims && scaleTypical) {
    const [lengthFactor, widthFactor] = ERA_SIZE[era];
    length *= lengthFactor;
    width *= widthFactor;
  }

  const offroad = body === "suv" || body === "pickup";
  const tall = body === "van";
  const clearance = options.clearance ?? (offroad ? Math.max(0.2, Math.min(0.32, height * 0.13)) : tall ? 0.18 : body === "coupe" ? 0.12 : 0.15);
  const wheelRadius = Math.min(0.46, Math.max(0.28, (offroad ? height * 0.21 : height * 0.22) * style.wheelScale));
  const wheelbase = length * (body === "pickup" ? 0.6 : body === "van" ? 0.62 : body === "hatchback" ? 0.63 : 0.6);

  // Altura da linha das janelas: nos carros atuais é mais alta (janelas mais baixas).
  const beltRatio = era === "current" ? 0.66 : era === "modern" ? 0.63 : 0.58;
  const beltline = clearance + (height - clearance) * (options.belt ?? (tall ? 0.46 : offroad ? beltRatio - 0.04 : beltRatio));
  const hoodHeight = beltline - (body === "van" ? 0.12 : offroad ? 0.06 : 0.14);
  const hoodLength =
    body === "van" ? length * 0.14 : body === "coupe" ? length * 0.36 : offroad ? length * 0.3 : length * 0.31;

  const boxy = options.boxy ?? false;
  const windshieldRun = boxy ? 0.3 : body === "van" ? 0.9 : body === "coupe" ? 1.0 : offroad ? 0.6 : 0.82;
  const rearRun =
    body === "sedan" ? 0.6 :
    body === "coupe" || options.fastRoof ? 1.15 :
    body === "hatchback" ? (boxy ? 0.25 : 0.62) :
    boxy ? 0.08 : 0.2;
  const trunkLength = body === "sedan" ? length * 0.17 : body === "coupe" ? length * 0.1 : 0;

  return {
    body,
    era,
    length,
    width,
    height,
    wheelbase,
    wheelRadius,
    rimRatio: style.rimRatio,
    clearance,
    beltline,
    hoodHeight,
    hoodLength,
    windshieldRun: options.wedge ? 1.6 : windshieldRun,
    rearRun: options.wedge ? 1.8 : rearRun,
    trunkLength,
    roundness: options.wedge ? 0.02 : boxy ? 0.06 : options.round ? Math.max(style.roundness, 0.7) : style.roundness,
    cabinWidth: width * (boxy ? 0.92 : era === "classic" ? 0.9 : 0.84),
    lights: options.round ? "round" : boxy && era !== "current" ? "round" : style.lights,
    bumpers: style.bumpers,
    spareWheel: options.spare ?? false,
    roofRails: options.rails ?? (body === "estate" || (body === "suv" && era !== "current")),
    flares: options.flares ?? false,
    slats: options.slats ?? false,
    sideSteps: options.steps ?? false,
    lightBar: era === "current" && !options.round,
    doors: options.twoDoor || body === "coupe" ? 2 : 4,
  };
}
