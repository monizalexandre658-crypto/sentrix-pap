import { buildShape, eraOf, type BodyType, type Era, type ShapeOptions, type VehicleShape } from "./vehicleShape.ts";

export type { BodyType } from "./vehicleShape.ts";

export interface VehicleModelInfo {
  // Modelo próprio em ficheiro (só quando existe); senão o veículo é construído a partir de `shape`.
  url?: string;
  shape?: VehicleShape;
  label: string;
  note: string;
  // exact: modelo próprio; model: proporções do modelo real; body: tipo de carroçaria; generic: sem correspondência.
  match: "exact" | "model" | "body" | "generic";
  bodyType: BodyType | null;
}

// Com o artigo certo para cada nome ("uma berlina", "um SUV").
const BODY_NAMES: Record<BodyType, string> = {
  sedan: "uma berlina",
  hatchback: "um hatchback",
  estate: "uma carrinha",
  coupe: "um coupé",
  suv: "um SUV",
  van: "um monovolume",
  pickup: "uma pick-up",
};

const MERCEDES_G63: VehicleModelInfo = {
  url: "/models/mercedes-g63.glb",
  label: "Representação 3D do Mercedes-AMG G63",
  note: "Representação simplificada do Mercedes-AMG G63.",
  match: "exact",
  bodyType: "suv",
};

// Minúsculas, sem acentos e com qualquer separador trocado por um espaço: "Classe-A 180d" → "classe a 180d".
function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Uma geração: até que ano (inclusive) vale, com o tipo e as medidas dessa época.
interface Generation {
  until?: number;
  body?: BodyType;
  opts?: ShapeOptions;
}

// [padrão do modelo, tipo, medidas e particularidades, gerações (da mais antiga para a atual)]
type Rule = [RegExp, BodyType, ShapeOptions?, Generation[]?];

const d = (length: number, width: number, height: number, extra: Omit<ShapeOptions, "dims"> = {}): ShapeOptions => ({ dims: [length, width, height], ...extra });

// Por marca: a primeira regra que corresponder ao modelo ganha, por isso as variantes vêm antes do modelo base
// (ex.: "yaris cross" antes de "yaris", "golf variant" antes de "golf"). Medidas aproximadas da geração atual.
const BRANDS: { brand: RegExp; rules: Rule[]; fallback?: [BodyType, ShapeOptions?] }[] = [
  {
    brand: /^toyota$/,
    rules: [
      [/\byaris cross\b/, "suv", d(4.18, 1.77, 1.59)],
      [/\bc hr\b|\bchr\b/, "suv", d(4.36, 1.8, 1.56)],
      [/\brav ?4\b/, "suv", d(4.6, 1.85, 1.69)],
      [/\bland cruiser\b/, "suv", d(4.92, 1.98, 1.88, { boxy: true }), [{ until: 1997, opts: d(4.6, 1.8, 1.85, { boxy: true, round: true, spare: true }) }, {}]],
      [/\bhighlander\b/, "suv", d(4.95, 1.93, 1.73)],
      [/\bbz4x\b/, "suv", d(4.69, 1.86, 1.65)],
      [/\bcorolla cross\b/, "suv", d(4.46, 1.83, 1.62)],
      [/\bhilux\b/, "pickup", d(5.33, 1.86, 1.82)],
      [/\btundra\b/, "pickup", d(5.93, 2.04, 1.98)],
      [/\bproace\b/, "van", d(4.96, 1.92, 1.9)],
      [/\bcorolla (ts|touring|sports)\b/, "estate", d(4.65, 1.79, 1.46)],
      [/\bcorolla sedan\b/, "sedan", d(4.63, 1.78, 1.44)],
      [/\bcamry\b/, "sedan", d(4.88, 1.84, 1.45)],
      [/\bmirai\b/, "sedan", d(4.98, 1.89, 1.47)],
      [/\bsupra\b/, "coupe", d(4.38, 1.85, 1.29)],
      [/\bgr ?86\b|\bgt86\b/, "coupe", d(4.27, 1.78, 1.31)],
      [/\byaris\b/, "hatchback", d(3.94, 1.75, 1.5)],
      [/\baygo\b/, "hatchback", d(3.7, 1.74, 1.51)],
      [/\bcorolla\b|\bauris\b/, "hatchback", d(4.37, 1.79, 1.44)],
      [/\bprius\b/, "hatchback", d(4.6, 1.78, 1.43)],
    ],
  },
  {
    brand: /^renault$/,
    rules: [
      [/\bcaptur\b/, "suv", d(4.23, 1.8, 1.58)],
      [/\bkadjar\b/, "suv", d(4.49, 1.84, 1.61)],
      [/\barkana\b/, "suv", d(4.57, 1.82, 1.57, { fastRoof: true })],
      [/\baustral\b/, "suv", d(4.51, 1.83, 1.65)],
      [/\bkoleos\b|\bsymbioz\b|\brafale\b/, "suv", d(4.67, 1.84, 1.68)],
      [/\bmegane e tech\b/, "suv", d(4.2, 1.77, 1.5)],
      [/\bkangoo\b/, "van", d(4.49, 1.86, 1.84)],
      [/\btrafic\b/, "van", d(5.08, 1.96, 1.97)],
      [/\bmaster\b/, "van", d(5.57, 2.07, 2.5)],
      [/\bespace\b/, "suv", d(4.72, 1.84, 1.65), [{ until: 2022, body: "van", opts: d(4.86, 1.89, 1.68) }, {}]],
      [/\bscenic\b/, "suv", d(4.47, 1.86, 1.57), [{ until: 2023, body: "van", opts: d(4.63, 1.87, 1.65) }, {}]],
      [/\b(megane|clio) (sport tourer|st|estate|grandtour)\b/, "estate", d(4.63, 1.81, 1.46)],
      [/\btalisman\b/, "sedan", d(4.85, 1.87, 1.46)],
      [/\bclio\b/, "hatchback", d(4.05, 1.8, 1.44)],
      [/\bmegane\b/, "hatchback", d(4.36, 1.81, 1.45)],
      [/\bzoe\b/, "hatchback", d(4.09, 1.73, 1.56)],
      [/\btwingo\b/, "hatchback", d(3.6, 1.65, 1.55)],
      [/\b5\b|\br5\b/, "hatchback", d(3.92, 1.77, 1.5), [{ until: 1996, opts: d(3.6, 1.59, 1.4, { twoDoor: true }) }, {}]],
    ],
  },
  {
    brand: /^peugeot$/,
    rules: [
      [/\b2008\b/, "suv", d(4.3, 1.77, 1.55)],
      [/\b3008\b/, "suv", d(4.54, 1.9, 1.64)],
      [/\b5008\b/, "suv", d(4.79, 1.9, 1.69)],
      [/\b(308|508) sw\b/, "estate", d(4.64, 1.85, 1.44)],
      [/\bpartner\b|\brifter\b/, "van", d(4.4, 1.85, 1.88)],
      [/\btraveller\b|\bexpert\b/, "van", d(4.96, 1.92, 1.9)],
      [/\bboxer\b/, "van", d(5.41, 2.05, 2.25)],
      [/\b508\b/, "sedan", d(4.75, 1.86, 1.4, { fastRoof: true })],
      [/\b408\b/, "sedan", d(4.69, 1.85, 1.48, { fastRoof: true })],
      [/\b205\b/, "hatchback", d(3.7, 1.57, 1.37, { twoDoor: true })],
      [/\b(106|107|108)\b/, "hatchback", d(3.5, 1.62, 1.46)],
      [/\b(206|207|208)\b/, "hatchback", d(4.06, 1.75, 1.43)],
      [/\b(306|307|308)\b/, "hatchback", d(4.37, 1.85, 1.44)],
    ],
  },
  {
    brand: /^citroen$/,
    rules: [
      [/\bc3 aircross\b/, "suv", d(4.16, 1.76, 1.64)],
      [/\bc5 aircross\b/, "suv", d(4.5, 1.86, 1.67)],
      [/\bc5 x\b/, "estate", d(4.8, 1.86, 1.49)],
      [/\bc4 x\b/, "sedan", d(4.6, 1.8, 1.52)],
      [/\bberlingo\b/, "van", d(4.4, 1.85, 1.84)],
      [/\bspacetourer\b|\bjumpy\b/, "van", d(4.96, 1.92, 1.9)],
      [/\bjumper\b/, "van", d(5.41, 2.05, 2.25)],
      [/\bpicasso\b/, "van", d(4.43, 1.83, 1.64)],
      [/\b2cv\b/, "sedan", d(3.83, 1.48, 1.6, { round: true, era: "classic" })],
      [/\bami\b/, "hatchback", d(2.41, 1.39, 1.52, { boxy: true, twoDoor: true })],
      [/\bc1\b/, "hatchback", d(3.47, 1.62, 1.46)],
      [/\bc3\b/, "hatchback", d(4.0, 1.75, 1.47)],
      [/\bc4\b/, "hatchback", d(4.36, 1.8, 1.52)],
      [/\bc5\b/, "sedan", d(4.78, 1.86, 1.47)],
    ],
  },
  {
    brand: /^(vw|volkswagen)$/,
    rules: [
      [/\bt roc\b/, "suv", d(4.23, 1.82, 1.57)],
      [/\bt cross\b/, "suv", d(4.11, 1.76, 1.58)],
      [/\btiguan\b/, "suv", d(4.54, 1.84, 1.64)],
      [/\btouareg\b/, "suv", d(4.88, 1.98, 1.72)],
      [/\btaigo\b/, "suv", d(4.27, 1.76, 1.52, { fastRoof: true })],
      [/\bid ?5\b/, "suv", d(4.6, 1.85, 1.61, { fastRoof: true })],
      [/\bid ?4\b/, "suv", d(4.58, 1.85, 1.63)],
      [/\bamarok\b/, "pickup", d(5.35, 1.91, 1.88)],
      [/\btouran\b/, "van", d(4.53, 1.83, 1.66)],
      [/\bsharan\b/, "van", d(4.85, 1.9, 1.72)],
      [/\bcaddy\b/, "van", d(4.5, 1.86, 1.86)],
      [/\bid buzz\b/, "van", d(4.71, 1.99, 1.94, { round: true })],
      [/\btransporter\b|\bmultivan\b|\bcaravelle\b|\bpao de forma\b|\bkombi\b/, "van", d(4.9, 1.94, 1.97), [{ until: 1979, opts: d(4.5, 1.72, 1.95, { round: true }) }, {}]],
      [/\bcrafter\b/, "van", d(5.99, 2.04, 2.36)],
      [/\b(golf|passat|arteon) (variant|sw|shooting brake)\b/, "estate", d(4.77, 1.83, 1.48)],
      [/\bpassat\b/, "sedan", d(4.92, 1.85, 1.5)],
      [/\barteon\b/, "sedan", d(4.87, 1.87, 1.45, { fastRoof: true })],
      [/\bjetta\b/, "sedan", d(4.7, 1.8, 1.46)],
      [/\bid ?7\b/, "sedan", d(4.96, 1.86, 1.54, { fastRoof: true })],
      [/\bscirocco\b/, "coupe", d(4.26, 1.81, 1.4)],
      [/\bnew beetle\b/, "hatchback", d(4.28, 1.81, 1.49, { round: true, twoDoor: true, fastRoof: true })],
      [/\bbeetle\b|\bcarocha\b|\bfusca\b/, "hatchback", d(4.28, 1.81, 1.49, { round: true, twoDoor: true, fastRoof: true }), [{ until: 2003, opts: d(4.08, 1.54, 1.5, { round: true, twoDoor: true, fastRoof: true }) }, {}]],
      [/\bpolo\b/, "hatchback", d(4.07, 1.75, 1.45)],
      [
        /\bgolf\b/,
        "hatchback",
        d(4.28, 1.79, 1.46),
        [
          { until: 1983, opts: d(3.7, 1.61, 1.4, { boxy: true }) },
          { until: 1991, opts: d(3.98, 1.67, 1.41) },
          { until: 1997, opts: d(4.02, 1.7, 1.42) },
          { until: 2003, opts: d(4.15, 1.73, 1.44) },
          { until: 2012, opts: d(4.2, 1.78, 1.48) },
          {},
        ],
      ],
      [/\bup\b|\blupo\b/, "hatchback", d(3.6, 1.65, 1.5)],
      [/\bid ?3\b/, "hatchback", d(4.26, 1.81, 1.56)],
    ],
  },
  {
    brand: /^bmw$/,
    rules: [
      [/^x ?[46]\b/, "suv", d(4.94, 2.0, 1.7, { fastRoof: true })],
      [/^x ?7\b|^xm\b/, "suv", d(5.17, 2.0, 1.83)],
      [/^x ?5\b|^ix\b/, "suv", d(4.92, 2.0, 1.75)],
      [/^x ?3\b|^ix3\b/, "suv", d(4.75, 1.92, 1.66)],
      [/^x ?[12]\b|^ix[12]\b/, "suv", d(4.5, 1.85, 1.64)],
      [/\btouring\b/, "estate", d(4.71, 1.83, 1.45)],
      [/active tourer|gran tourer/, "van", d(4.39, 1.82, 1.58)],
      [/^z ?[348]\b/, "coupe", d(4.32, 1.86, 1.3)],
      [/^m[248]\b|^[248] ?\d{2}|^(serie|series) [248]\b|^i4\b/, "coupe", d(4.77, 1.85, 1.38)],
      [/^1 ?\d{2}|^(serie|series) 1\b/, "hatchback", d(4.36, 1.8, 1.46)],
      [/^i3\b/, "hatchback", d(4.0, 1.78, 1.6)],
      [/^7 ?\d{2}|^(serie|series) 7\b|^i7\b/, "sedan", d(5.39, 1.95, 1.54)],
      [/^5 ?\d{2}|^(serie|series) 5\b|^m5\b|^i5\b/, "sedan", d(5.06, 1.9, 1.52)],
      [/^3 ?\d{2}|^(serie|series) 3\b|^m3\b/, "sedan", d(4.71, 1.83, 1.44), [{ until: 1994, opts: d(4.32, 1.65, 1.38, { boxy: true }) }, {}]],
    ],
  },
  {
    brand: /^(mercedes|mercedes benz|mercedes amg|mb)$/,
    rules: [
      [/^(classe |class )?g ?\d{2,3}\b|^classe g\b|^g class\b|^g\b/, "suv", d(4.82, 1.93, 1.97, { boxy: true, round: true, spare: true, flares: true, steps: true })],
      [/^gls\b|^gls ?\d{3}/, "suv", d(5.21, 2.03, 1.82)],
      [/^gle\b|^gle ?\d{2,3}|^ml\b/, "suv", d(4.92, 2.02, 1.77)],
      [/^glc\b|^glc ?\d{2,3}|^eqc\b/, "suv", d(4.72, 1.89, 1.64)],
      [/^glb\b|^glb ?\d{3}|^eqb\b/, "suv", d(4.63, 1.83, 1.66, { boxy: true })],
      [/^gla\b|^gla ?\d{2,3}|^eqa\b/, "suv", d(4.41, 1.83, 1.61)],
      [/^eqe suv\b|^eqs suv\b/, "suv", d(4.86, 2.03, 1.68)],
      [/^x ?\d{3}\b|^classe x\b|^x class\b/, "pickup", d(5.34, 1.92, 1.82)],
      [/^sprinter\b/, "van", d(5.93, 2.02, 2.36)],
      [/^v ?\d{3}\b|^classe v\b|^v class\b|^vito\b|^eqv\b/, "van", d(5.14, 1.93, 1.91)],
      [/^citan\b|^classe t\b/, "van", d(4.5, 1.86, 1.81)],
      [/^classe b\b|^b ?\d{3}\b/, "van", d(4.42, 1.8, 1.56)],
      [/\b(estate|station|break|shooting brake)\b/, "estate", d(4.95, 1.88, 1.48)],
      [/^amg gt\b|^gt ?\d{2}\b/, "coupe", d(4.55, 1.94, 1.29)],
      [/^cls\b/, "coupe", d(5.0, 1.89, 1.43, { fastRoof: true })],
      [/^sl[ck]?\b|^slk\b|^cle\b/, "coupe", d(4.7, 1.92, 1.36)],
      [/^(classe |class )?a ?\d{2,3}\b|^classe a\b|^a class\b/, "hatchback", d(4.42, 1.8, 1.44)],
      [/^cla\b|^cla ?\d{2,3}/, "sedan", d(4.69, 1.83, 1.44, { fastRoof: true })],
      [/^(classe |class )?s ?\d{2,3}\b|^classe s\b|^s class\b|^eqs\b/, "sedan", d(5.18, 1.95, 1.5)],
      [/^(classe |class )?e ?\d{2,3}\b|^classe e\b|^e class\b|^eqe\b/, "sedan", d(4.95, 1.88, 1.47), [{ until: 1995, opts: d(4.74, 1.74, 1.44, { boxy: true }) }, {}]],
      [/^(classe |class )?c ?\d{2,3}\b|^classe c\b|^c class\b|^190\b/, "sedan", d(4.75, 1.82, 1.44)],
    ],
  },
  {
    brand: /^audi$/,
    rules: [
      [/^(sq|q) ?8\b|^q8 e tron\b/, "suv", d(4.99, 2.0, 1.71, { fastRoof: true })],
      [/^(sq|q) ?7\b/, "suv", d(5.06, 1.97, 1.74)],
      [/^(sq|q) ?6\b/, "suv", d(4.77, 1.94, 1.65)],
      [/^(sq|q) ?5\b/, "suv", d(4.68, 1.89, 1.66)],
      [/^q ?4\b/, "suv", d(4.59, 1.86, 1.63)],
      [/^(rs ?)?q ?3\b/, "suv", d(4.48, 1.85, 1.6)],
      [/^q ?2\b/, "suv", d(4.21, 1.79, 1.51)],
      [/^e tron gt\b/, "coupe", d(4.99, 1.96, 1.4, { fastRoof: true })],
      [/^e tron\b/, "suv", d(4.9, 1.94, 1.63)],
      [/\b(avant|allroad)\b/, "estate", d(4.94, 1.89, 1.47)],
      [/^quattro\b|^ur quattro\b/, "coupe", d(4.4, 1.72, 1.34, { boxy: true, era: "eighties" })],
      [/^r8\b/, "coupe", d(4.43, 1.94, 1.24)],
      [/^tt\b|^tts\b|^tt rs\b/, "coupe", d(4.19, 1.83, 1.37, { round: true })],
      [/^(a|s|rs ?)7\b/, "sedan", d(4.97, 1.91, 1.42, { fastRoof: true })],
      [/^(a|s|rs ?)5\b/, "coupe", d(4.7, 1.85, 1.37)],
      [/^(a|s|rs ?)3\b/, "hatchback", d(4.34, 1.82, 1.43)],
      [/^(a|s|rs ?)1\b/, "hatchback", d(4.03, 1.74, 1.41)],
      [/^(a|s|rs ?)8\b/, "sedan", d(5.17, 1.95, 1.47)],
      [/^(a|s|rs ?)6\b|^100\b|^200\b/, "sedan", d(4.94, 1.89, 1.46)],
      [/^(a|s|rs ?)4\b|^80\b|^90\b/, "sedan", d(4.76, 1.85, 1.43), [{ until: 1995, opts: d(4.48, 1.69, 1.39, { boxy: true }) }, {}]],
    ],
  },
  {
    brand: /^(hummer|gmc hummer)$/,
    rules: [
      [/\bh1\b|\balpha\b/, "suv", d(4.69, 2.2, 1.9, { boxy: true, flares: true, slats: true, steps: true, era: "nineties", belt: 0.7, clearance: 0.4 })],
      [/\bh2\b/, "suv", d(5.17, 2.06, 2.01, { boxy: true, spare: true, flares: true, slats: true, steps: true, era: "nineties", belt: 0.6, clearance: 0.3 })],
      [/\bh3\b/, "suv", d(4.74, 1.9, 1.89, { boxy: true, flares: true, slats: true, era: "modern", belt: 0.6 })],
      [/\bev suv\b|\bsuv\b/, "suv", d(5.0, 2.2, 2.0, { boxy: true, flares: true, steps: true })],
      [/\bev\b|\bsut\b|\bpick ?up\b/, "pickup", d(5.51, 2.2, 2.0, { boxy: true, flares: true, steps: true })],
    ],
    fallback: ["suv", d(5.17, 2.06, 2.01, { boxy: true, spare: true, flares: true, slats: true, steps: true, era: "nineties", belt: 0.6, clearance: 0.3 })],
  },
  {
    brand: /^gmc$/,
    rules: [
      [/\bhummer ev suv\b/, "suv", d(5.0, 2.2, 2.0, { boxy: true, flares: true, steps: true })],
      [/\bhummer\b/, "pickup", d(5.51, 2.2, 2.0, { boxy: true, flares: true, steps: true })],
      [/\bsierra\b|\bcanyon\b/, "pickup", d(5.89, 2.06, 1.95, { boxy: true })],
      [/\byukon\b|\bacadia\b|\bterrain\b/, "suv", d(5.34, 2.06, 1.94, { boxy: true })],
    ],
  },
  {
    brand: /^(chevrolet|chevy)$/,
    rules: [
      [/\bsilverado\b|\bcolorado\b/, "pickup", d(5.89, 2.06, 1.92, { boxy: true })],
      [/\btahoe\b|\bsuburban\b/, "suv", d(5.35, 2.06, 1.93, { boxy: true })],
      [/\bequinox\b|\btrax\b|\bblazer\b|\bcaptiva\b/, "suv", d(4.65, 1.85, 1.66)],
      [/\bcorvette\b|\bcamaro\b/, "coupe", d(4.63, 1.93, 1.24)],
      [/\bspark\b|\baveo\b|\bcruze\b|\bbolt\b/, "hatchback", d(4.1, 1.76, 1.5)],
    ],
  },
  {
    brand: /^skoda$/,
    rules: [
      [/\bkamiq\b/, "suv", d(4.24, 1.79, 1.53)],
      [/\bkaroq\b|\belroq\b/, "suv", d(4.39, 1.84, 1.6)],
      [/\bkodiaq\b/, "suv", d(4.76, 1.86, 1.66)],
      [/\benyaq\b/, "suv", d(4.65, 1.88, 1.62)],
      [/\byeti\b/, "suv", d(4.22, 1.79, 1.69, { boxy: true })],
      [/\bcombi\b/, "estate", d(4.7, 1.83, 1.47)],
      [/\bsuperb\b/, "sedan", d(4.9, 1.85, 1.47)],
      [/\boctavia\b/, "sedan", d(4.69, 1.83, 1.47)],
      [/\bfabia\b/, "hatchback", d(4.11, 1.78, 1.46)],
      [/\bscala\b/, "hatchback", d(4.36, 1.79, 1.47)],
      [/\bcitigo\b/, "hatchback", d(3.6, 1.65, 1.48)],
    ],
  },
  {
    brand: /^(seat|cupra)$/,
    rules: [
      [/\barona\b/, "suv", d(4.14, 1.78, 1.55)],
      [/\bateca\b/, "suv", d(4.38, 1.84, 1.6)],
      [/\btarraco\b|\bterramar\b/, "suv", d(4.73, 1.84, 1.66)],
      [/\bformentor\b|\btavascan\b/, "suv", d(4.45, 1.84, 1.51, { fastRoof: true })],
      [/\b(st|sportstourer|sports tourer)\b/, "estate", d(4.64, 1.8, 1.45)],
      [/\balhambra\b/, "van", d(4.85, 1.9, 1.72)],
      [/\bibiza\b/, "hatchback", d(4.06, 1.78, 1.44)],
      [/\bleon\b/, "hatchback", d(4.37, 1.8, 1.45)],
      [/\bborn\b/, "hatchback", d(4.32, 1.81, 1.54)],
      [/\bmii\b/, "hatchback", d(3.56, 1.64, 1.48)],
    ],
  },
  {
    brand: /^ford$/,
    rules: [
      [/\bmach e\b/, "suv", d(4.71, 1.88, 1.62)],
      [/\bpuma\b/, "suv", d(4.19, 1.8, 1.55)],
      [/\bkuga\b/, "suv", d(4.61, 1.88, 1.67)],
      [/\becosport\b/, "suv", d(4.1, 1.77, 1.65)],
      [/\bexplorer\b|\bedge\b/, "suv", d(5.05, 2.0, 1.78)],
      [/\bbronco\b/, "suv", d(4.81, 1.93, 1.85, { boxy: true, round: true, spare: true, flares: true })],
      [/\branger\b/, "pickup", d(5.37, 1.92, 1.88)],
      [/\bf ?150\b|\bf ?250\b|\blightning\b/, "pickup", d(5.89, 2.03, 1.96, { boxy: true })],
      [/\btransit custom\b|\btourneo custom\b/, "van", d(5.05, 1.99, 1.97)],
      [/\btransit\b/, "van", d(5.53, 2.06, 2.5)],
      [/\btourneo\b|\bgalaxy\b|\bs max\b|\bc max\b/, "van", d(4.8, 1.92, 1.75)],
      [/\b(sw|estate|wagon|clipper)\b/, "estate", d(4.67, 1.83, 1.47)],
      [/\bmustang\b/, "coupe", d(4.79, 1.92, 1.38), [{ until: 1973, opts: d(4.65, 1.8, 1.3, { round: true }) }, {}]],
      [/\bmondeo\b/, "sedan", d(4.87, 1.85, 1.48)],
      [/\bfiesta\b/, "hatchback", d(4.04, 1.73, 1.48)],
      [/\bfocus\b/, "hatchback", d(4.38, 1.83, 1.45)],
      [/\bka\b/, "hatchback", d(3.62, 1.66, 1.5)],
    ],
  },
  {
    brand: /^opel$/,
    rules: [
      [/\bmokka\b/, "suv", d(4.15, 1.79, 1.53)],
      [/\bcrossland\b|\bfrontera\b/, "suv", d(4.22, 1.77, 1.6)],
      [/\bgrandland\b/, "suv", d(4.65, 1.9, 1.66)],
      [/\bcombo\b/, "van", d(4.4, 1.85, 1.84)],
      [/\bvivaro\b|\bzafira\b/, "van", d(4.96, 1.92, 1.9)],
      [/\bmovano\b/, "van", d(5.41, 2.05, 2.25)],
      [/\b(sports tourer|caravan|st)\b/, "estate", d(4.64, 1.86, 1.48)],
      [/\binsignia\b|\bvectra\b/, "sedan", d(4.9, 1.86, 1.46)],
      [/\bcorsa\b/, "hatchback", d(4.06, 1.77, 1.44)],
      [/\bastra\b/, "hatchback", d(4.37, 1.86, 1.44)],
      [/\badam\b|\bkarl\b/, "hatchback", d(3.7, 1.72, 1.48)],
    ],
  },
  {
    brand: /^fiat$/,
    rules: [
      [/\b500x\b/, "suv", d(4.27, 1.8, 1.6)],
      [/\b600\b/, "suv", d(4.17, 1.78, 1.52)],
      [/\b500l\b/, "van", d(4.24, 1.78, 1.66)],
      [/\bdoblo\b|\bqubo\b/, "van", d(4.4, 1.85, 1.84)],
      [/\bducato\b/, "van", d(5.41, 2.05, 2.25)],
      [/\bscudo\b/, "van", d(4.96, 1.92, 1.9)],
      [/\bmultipla\b/, "van", d(4.09, 1.87, 1.67)],
      [/\bfullback\b/, "pickup", d(5.28, 1.82, 1.78)],
      [/\b124\b/, "coupe", d(4.05, 1.74, 1.23)],
      [/\b500\b/, "hatchback", d(3.57, 1.63, 1.49, { round: true, twoDoor: true }), [{ until: 1975, opts: d(2.97, 1.32, 1.32, { round: true, twoDoor: true }) }, {}]],
      [/\bpanda\b/, "hatchback", d(3.69, 1.67, 1.55)],
      [/\bpunto\b|\btipo\b|\bbravo\b/, "hatchback", d(4.07, 1.69, 1.49)],
      [/\buno\b/, "hatchback", d(3.64, 1.55, 1.43, { boxy: true })],
    ],
  },
  {
    brand: /^nissan$/,
    rules: [
      [/\bjuke\b/, "suv", d(4.21, 1.8, 1.6)],
      [/\bqashqai\b/, "suv", d(4.43, 1.84, 1.63)],
      [/\bx trail\b/, "suv", d(4.68, 1.84, 1.72)],
      [/\bariya\b/, "suv", d(4.6, 1.85, 1.66)],
      [/\bpatrol\b|\bpathfinder\b|\bterrano\b/, "suv", d(5.17, 1.99, 1.94, { boxy: true })],
      [/\bnavara\b/, "pickup", d(5.26, 1.85, 1.84)],
      [/\bnv ?200\b|\btownstar\b/, "van", d(4.4, 1.86, 1.81)],
      [/\bprimastar\b|\binterstar\b/, "van", d(5.08, 1.96, 1.97)],
      [/\b370z\b|\bgt r\b|\bz\b/, "coupe", d(4.38, 1.85, 1.31)],
      [/\bmicra\b|\bnote\b/, "hatchback", d(4.0, 1.74, 1.46)],
      [/\bleaf\b/, "hatchback", d(4.49, 1.79, 1.54)],
    ],
  },
  {
    brand: /^hyundai$/,
    rules: [
      [/\bkona\b|\bbayon\b/, "suv", d(4.35, 1.83, 1.58)],
      [/\btucson\b|\bix35\b/, "suv", d(4.5, 1.87, 1.65)],
      [/\bsanta fe\b/, "suv", d(4.83, 1.9, 1.72, { boxy: true })],
      [/\bioniq ?5\b/, "suv", d(4.64, 1.89, 1.61, { boxy: true })],
      [/\bioniq ?9\b/, "suv", d(5.06, 1.98, 1.79)],
      [/\bstaria\b|\bh 1\b/, "van", d(5.25, 2.0, 1.99)],
      [/\b(sw|wagon)\b/, "estate", d(4.59, 1.8, 1.47)],
      [/\bioniq ?6\b/, "sedan", d(4.86, 1.88, 1.5, { fastRoof: true })],
      [/\belantra\b/, "sedan", d(4.68, 1.83, 1.42)],
      [/\bi10\b/, "hatchback", d(3.67, 1.68, 1.48)],
      [/\bi20\b/, "hatchback", d(4.04, 1.78, 1.45)],
      [/\bi30\b|\bioniq\b/, "hatchback", d(4.34, 1.8, 1.45)],
    ],
  },
  {
    brand: /^kia$/,
    rules: [
      [/\bxceed\b|\bstonic\b/, "suv", d(4.4, 1.83, 1.49)],
      [/\bniro\b|\bsoul\b/, "suv", d(4.42, 1.83, 1.57)],
      [/\bsportage\b/, "suv", d(4.52, 1.87, 1.65)],
      [/\bsorento\b|\bev ?9\b/, "suv", d(4.81, 1.9, 1.7, { boxy: true })],
      [/\bev ?6\b/, "suv", d(4.68, 1.88, 1.55, { fastRoof: true })],
      [/\bev ?3\b/, "suv", d(4.3, 1.85, 1.56)],
      [/\b(sw|sportswagon)\b|\bproceed\b/, "estate", d(4.6, 1.8, 1.47)],
      [/\bstinger\b|\bev ?4\b/, "sedan", d(4.83, 1.87, 1.4, { fastRoof: true })],
      [/\bcarens\b|\bcarnival\b/, "van", d(5.16, 1.99, 1.78)],
      [/\bpicanto\b/, "hatchback", d(3.6, 1.6, 1.49)],
      [/\brio\b/, "hatchback", d(4.07, 1.73, 1.45)],
      [/\bceed\b/, "hatchback", d(4.31, 1.8, 1.45)],
    ],
  },
  {
    brand: /^dacia$/,
    rules: [
      [/\bduster\b/, "suv", d(4.34, 1.81, 1.66, { boxy: true })],
      [/\bbigster\b/, "suv", d(4.57, 1.81, 1.71, { boxy: true })],
      [/\bjogger\b|\blodgy\b|\bdokker\b/, "estate", d(4.55, 1.78, 1.63)],
      [/\blogan\b/, "sedan", d(4.4, 1.73, 1.5)],
      [/\bsandero\b/, "hatchback", d(4.09, 1.76, 1.5)],
      [/\bspring\b/, "hatchback", d(3.7, 1.58, 1.52)],
    ],
  },
  {
    brand: /^tesla$/,
    rules: [
      [/\bmodel x\b/, "suv", d(5.04, 2.0, 1.68, { fastRoof: true })],
      [/\bmodel y\b/, "suv", d(4.75, 1.92, 1.62, { fastRoof: true })],
      [/\bcybertruck\b/, "pickup", d(5.68, 2.03, 1.79, { wedge: true })],
      [/\bmodel s\b/, "sedan", d(4.97, 1.96, 1.45, { fastRoof: true })],
      [/\bmodel 3\b/, "sedan", d(4.72, 1.85, 1.44, { fastRoof: true })],
      [/\broadster\b/, "coupe", d(3.95, 1.85, 1.13)],
    ],
  },
  {
    brand: /^volvo$/,
    rules: [
      [/\bxc ?90\b|\bex ?90\b/, "suv", d(4.95, 1.96, 1.78)],
      [/\bxc ?60\b/, "suv", d(4.71, 1.9, 1.66)],
      [/\bxc ?40\b|\bex ?30\b|\bc40\b|\bec40\b/, "suv", d(4.44, 1.87, 1.65)],
      [/\bv40\b/, "hatchback", d(4.37, 1.8, 1.45)],
      [/\b240\b|\b740\b|\b940\b/, "estate", d(4.79, 1.71, 1.43, { boxy: true })],
      [/\bv ?\d{2}\b/, "estate", d(4.76, 1.85, 1.43)],
      [/\bs ?\d{2}\b/, "sedan", d(4.76, 1.85, 1.43)],
    ],
  },
  {
    brand: /^mazda$/,
    rules: [
      [/\bcx ?(60|80|90)\b/, "suv", d(4.75, 1.89, 1.68)],
      [/\bcx ?5\b/, "suv", d(4.58, 1.85, 1.68)],
      [/\bcx ?30\b|\bmx 30\b|\bcx ?3\b/, "suv", d(4.4, 1.8, 1.54)],
      [/\bbt 50\b/, "pickup", d(5.28, 1.87, 1.79)],
      [/\bmx 5\b/, "coupe", d(3.92, 1.74, 1.24), [{ until: 1997, opts: d(3.95, 1.68, 1.23, { round: true }) }, {}]],
      [/\brx ?[78]\b/, "coupe", d(4.47, 1.77, 1.34)],
      [/\b6\b/, "sedan", d(4.87, 1.84, 1.45)],
      [/\b3\b/, "hatchback", d(4.46, 1.8, 1.44)],
      [/\b2\b/, "hatchback", d(4.06, 1.7, 1.5)],
    ],
  },
  {
    brand: /^honda$/,
    rules: [
      [/\bhr v\b/, "suv", d(4.34, 1.79, 1.58)],
      [/\bcr v\b|\bzr v\b/, "suv", d(4.7, 1.87, 1.68)],
      [/\be ny1\b/, "suv", d(4.39, 1.79, 1.58)],
      [/\bnsx\b|\bs2000\b/, "coupe", d(4.49, 1.94, 1.21)],
      [/\bcivic\b/, "hatchback", d(4.55, 1.8, 1.41)],
      [/\bjazz\b/, "hatchback", d(4.04, 1.69, 1.53)],
      [/\be\b/, "hatchback", d(3.89, 1.75, 1.51, { round: true })],
    ],
  },
  {
    brand: /^mitsubishi$/,
    rules: [
      [/\bpajero\b|\bmontero\b/, "suv", d(4.9, 1.88, 1.9, { boxy: true, spare: true })],
      [/\boutlander\b/, "suv", d(4.71, 1.86, 1.75)],
      [/\basx\b|\beclipse cross\b/, "suv", d(4.55, 1.81, 1.69)],
      [/\bl ?200\b/, "pickup", d(5.3, 1.82, 1.78)],
      [/\bspace star\b|\bcolt\b/, "hatchback", d(3.85, 1.67, 1.51)],
    ],
  },
  {
    brand: /^suzuki$/,
    rules: [
      [/\bjimny\b/, "suv", d(3.65, 1.65, 1.72, { boxy: true, round: true, spare: true, twoDoor: true })],
      [/\bvitara\b|\bs cross\b|\bacross\b/, "suv", d(4.18, 1.78, 1.6)],
      [/\bswift\b|\bbaleno\b/, "hatchback", d(3.86, 1.74, 1.5)],
      [/\bignis\b|\bcelerio\b/, "hatchback", d(3.7, 1.69, 1.6, { boxy: true })],
    ],
  },
  {
    brand: /^porsche$/,
    rules: [
      [/\bcayenne\b/, "suv", d(4.93, 1.98, 1.7)],
      [/\bmacan\b/, "suv", d(4.78, 1.92, 1.62, { fastRoof: true })],
      [/\bpanamera\b/, "sedan", d(5.05, 1.94, 1.42, { fastRoof: true })],
      [/\btaycan\b/, "sedan", d(4.96, 1.97, 1.38, { fastRoof: true })],
      [/\b718\b|\bcayman\b|\bboxster\b/, "coupe", d(4.38, 1.8, 1.28)],
      [/\b911\b|\bcarrera\b/, "coupe", d(4.52, 1.85, 1.3, { round: true }), [{ until: 1997, opts: d(4.25, 1.65, 1.31, { round: true }) }, {}]],
    ],
    fallback: ["coupe", d(4.52, 1.85, 1.3, { round: true })],
  },
  {
    brand: /^mini$/,
    rules: [
      [/\bcountryman\b|\baceman\b/, "suv", d(4.43, 1.84, 1.66, { round: true })],
      [/\bclubman\b/, "estate", d(4.27, 1.8, 1.44, { round: true })],
    ],
    fallback: ["hatchback", d(3.88, 1.74, 1.43, { round: true, twoDoor: true })],
  },
  {
    brand: /^smart$/,
    rules: [[/\b#?[135]\b|\bforfour\b/, "suv", d(4.27, 1.82, 1.64)], [/\bfortwo\b/, "hatchback", d(2.7, 1.66, 1.55, { twoDoor: true })]],
    fallback: ["hatchback", d(2.7, 1.66, 1.55, { twoDoor: true })],
  },
  {
    brand: /^byd$/,
    rules: [
      [/\batto ?3\b|\bseal u\b|\bsealion\b/, "suv", d(4.46, 1.88, 1.62)],
      [/\btang\b/, "suv", d(4.97, 1.95, 1.73)],
      [/\bseal\b|\bhan\b/, "sedan", d(4.8, 1.88, 1.46, { fastRoof: true })],
      [/\bdolphin\b/, "hatchback", d(4.29, 1.77, 1.57)],
    ],
  },
  {
    brand: /^mg$/,
    rules: [
      [/\bzs\b/, "suv", d(4.32, 1.81, 1.65)],
      [/\bhs\b|\behs\b/, "suv", d(4.57, 1.88, 1.66)],
      [/\bmg ?5\b|^5\b/, "estate", d(4.6, 1.82, 1.54)],
      [/\bcyberster\b/, "coupe", d(4.54, 1.91, 1.33)],
      [/\bmg ?[34]\b|^[34]\b/, "hatchback", d(4.29, 1.84, 1.5)],
    ],
  },
  {
    brand: /^lexus$/,
    rules: [
      [/\b(lx|gx)\b/, "suv", d(5.1, 1.99, 1.9, { boxy: true })],
      [/\b(rx|rz)\b/, "suv", d(4.89, 1.92, 1.7)],
      [/\b(ux|nx|lbx)\b/, "suv", d(4.66, 1.87, 1.64)],
      [/\b(lc|rc)\b/, "coupe", d(4.77, 1.92, 1.35)],
      [/\b(ls)\b/, "sedan", d(5.24, 1.9, 1.45)],
      [/\b(is|es|gs)\b/, "sedan", d(4.98, 1.87, 1.45)],
      [/\bct\b/, "hatchback", d(4.35, 1.77, 1.45)],
    ],
  },
  {
    brand: /^alfa romeo$/,
    rules: [
      [/\bstelvio\b/, "suv", d(4.69, 1.9, 1.68)],
      [/\btonale\b|\bjunior\b/, "suv", d(4.53, 1.84, 1.6)],
      [/\bgiulia\b|\b159\b|\b156\b/, "sedan", d(4.64, 1.86, 1.44)],
      [/\bmito\b|\bgiulietta\b|\b147\b/, "hatchback", d(4.35, 1.8, 1.47)],
      [/\bspider\b|\bgtv\b|\bbrera\b/, "coupe", d(4.41, 1.83, 1.34)],
    ],
  },
  {
    brand: /^ds$/,
    rules: [[/\b7\b|\bds ?7\b/, "suv", d(4.59, 1.91, 1.62)], [/\b9\b|\bds ?9\b/, "sedan", d(4.93, 1.86, 1.46)], [/\b[34]\b|\bds ?[34]\b/, "hatchback", d(4.4, 1.83, 1.47)]],
  },
  {
    brand: /^jeep$/,
    rules: [
      [/\bgladiator\b/, "pickup", d(5.59, 1.89, 1.85, { boxy: true, round: true, flares: true })],
      [/\bwrangler\b|\bcj\b|\bwilly/, "suv", d(4.33, 1.89, 1.85, { boxy: true, round: true, spare: true, flares: true })],
      [/\bgrand cherokee\b/, "suv", d(4.91, 1.97, 1.79)],
      [/\bcherokee\b/, "suv", d(4.65, 1.86, 1.68), [{ until: 2001, opts: d(4.24, 1.76, 1.64, { boxy: true }) }, {}]],
      [/\bcompass\b/, "suv", d(4.4, 1.82, 1.63)],
      [/\brenegade\b/, "suv", d(4.24, 1.8, 1.69, { boxy: true, round: true })],
      [/\bavenger\b/, "suv", d(4.08, 1.78, 1.53, { boxy: true })],
    ],
    fallback: ["suv", d(4.33, 1.89, 1.85, { boxy: true, round: true, spare: true, flares: true })],
  },
  {
    brand: /^(land rover|range rover)$/,
    rules: [
      [/\bdefender\b/, "suv", d(4.76, 2.0, 1.97, { boxy: true, spare: true }), [{ until: 2016, opts: d(4.6, 1.79, 2.0, { boxy: true, round: true, spare: true }) }, {}]],
      [/\bdiscovery sport\b/, "suv", d(4.6, 1.9, 1.72)],
      [/\bdiscovery\b/, "suv", d(4.96, 2.0, 1.89, { boxy: true })],
      [/\bevoque\b/, "suv", d(4.37, 1.9, 1.65)],
      [/\bvelar\b/, "suv", d(4.8, 1.93, 1.68)],
      [/\bsport\b/, "suv", d(4.95, 1.99, 1.82, { boxy: true })],
      [/\brange rover\b|^$/, "suv", d(5.05, 2.05, 1.87, { boxy: true })],
    ],
    fallback: ["suv", d(5.05, 2.05, 1.87, { boxy: true })],
  },
  {
    brand: /^ineos$/,
    rules: [[/\bquartermaster\b/, "pickup", d(5.44, 1.93, 2.0, { boxy: true, round: true })]],
    fallback: ["suv", d(4.9, 1.93, 2.05, { boxy: true, round: true, spare: true })],
  },
  { brand: /^isuzu$/, rules: [], fallback: ["pickup", d(5.28, 1.87, 1.79)] },
  { brand: /^(ram|dodge ram)$/, rules: [], fallback: ["pickup", d(5.92, 2.08, 1.97, { boxy: true })] },
  { brand: /^dodge$/, rules: [[/\bram\b/, "pickup", d(5.92, 2.08, 1.97, { boxy: true })], [/\bdurango\b/, "suv", d(5.1, 1.92, 1.8)], [/\bchallenger\b|\bcharger\b|\bviper\b/, "coupe", d(5.02, 1.92, 1.45)]] },
  { brand: /^cadillac$/, rules: [[/\bescalade\b/, "suv", d(5.38, 2.06, 1.95, { boxy: true })], [/\blyriq\b|\bxt[456]\b/, "suv", d(4.99, 1.98, 1.7)]], fallback: ["sedan", d(5.1, 1.89, 1.45)] },
  {
    brand: /^(lamborghini|ferrari|mclaren|aston martin|maserati|bugatti|pagani|koenigsegg|lotus)$/,
    rules: [
      [/\burus\b|\bpurosangue\b|\bdbx\b|\bgrecale\b|\blevante\b|\beletre\b/, "suv", d(5.11, 2.02, 1.64, { fastRoof: true })],
      [/\bquattroporte\b|\bghibli\b|\brapide\b/, "sedan", d(5.26, 1.95, 1.48)],
    ],
    fallback: ["coupe", d(4.6, 2.0, 1.15)],
  },
  { brand: /^(bentley|rolls royce)$/, rules: [[/\bbentayga\b|\bcullinan\b/, "suv", d(5.14, 2.0, 1.83, { boxy: true })], [/\bcontinental\b|\bwraith\b|\bdawn\b|\bspectre\b/, "coupe", d(4.85, 1.95, 1.4)]], fallback: ["sedan", d(5.4, 1.98, 1.53, { boxy: true })] },
];

// Palavras que indicam a carroçaria em qualquer marca (ex.: "Corolla Touring Sports", "Leon ST", "Transit").
const KEYWORDS: [RegExp, BodyType][] = [
  [/\b(pick ?up|cabine dupla|double cab)\b/, "pickup"],
  [/\b(suv|crossover|4x4)\b/, "suv"],
  [/\b(van|furgao|monovolume|combi|minibus)\b/, "van"],
  [/\b(break|sw|touring|avant|estate|variant|wagon|sportwagon|kombi|tourer|carrinha|station)\b/, "estate"],
  [/\b(coupe|cabrio|cabriolet|roadster|spider|spyder)\b/, "coupe"],
  [/\b(sedan|berlina|limousine|saloon)\b/, "sedan"],
  [/\b(hatchback|hatch)\b/, "hatchback"],
];

interface Resolved {
  body: BodyType;
  options: ShapeOptions;
  match: "model" | "body";
}

function pickGeneration(options: ShapeOptions | undefined, generations: Generation[] | undefined, year: number | null, body: BodyType) {
  if (!generations?.length) return { body, options: options ?? {} };
  const generation = year === null ? generations[generations.length - 1] : generations.find((candidate) => candidate.until === undefined || year <= candidate.until) ?? generations[generations.length - 1];
  return { body: generation.body ?? body, options: generation.opts ?? options ?? {} };
}

function resolveCatalog(brand: string, model: string, year: number | null): Resolved | null {
  const brandKey = normalize(brand);
  const modelKey = normalize(model);
  const entry = BRANDS.find((candidate) => candidate.brand.test(brandKey));
  if (modelKey) {
    const rule = entry?.rules.find(([pattern]) => pattern.test(modelKey));
    if (rule) {
      const [, body, options, generations] = rule;
      const picked = pickGeneration(options, generations, year, body);
      return { ...picked, match: picked.options.dims ? "model" : "body" };
    }
    const keyword = KEYWORDS.find(([pattern]) => pattern.test(modelKey))?.[1];
    if (keyword) return { body: keyword, options: {}, match: "body" };
  }
  if (entry?.fallback) {
    const [body, options = {}] = entry.fallback;
    return { body, options, match: "model" };
  }
  return null;
}

export function resolveBodyType(brand: string, model: string): BodyType | null {
  return resolveCatalog(brand, model, null)?.body ?? null;
}

function parseYear(year: number | string | null | undefined): number | null {
  if (year === null || year === undefined || year === "") return null;
  const value = typeof year === "number" ? year : Number(year);
  return Number.isInteger(value) && value >= 1900 && value <= 2100 ? value : null;
}

// A marca e o modelo são texto livre, por isso aceita as formas habituais de os escrever.
// O ano, quando existe, escolhe a geração do modelo e o estilo da época (faróis, para-choques, jantes).
export function resolveVehicleModel(brand: string, model: string, year?: number | string | null): VehicleModelInfo {
  const isMercedes = /mercedes|\bamg\b|^mb$/.test(normalize(brand));
  const isG63 = /(^|[^a-z0-9])g[\s-]*63($|[^a-z0-9])/.test(normalize(model).replace(/ /g, "-"));
  if (isMercedes && isG63) return MERCEDES_G63;

  const validYear = parseYear(year);
  const yearEra = eraOf(validYear);
  const name = [brand.trim(), model.trim()].filter(Boolean).join(" ");
  const ofYear = validYear !== null ? ` de ${validYear}` : "";
  const resolved = resolveCatalog(brand, model, validYear);

  if (resolved) {
    const era: Era = yearEra ?? resolved.options.era ?? "current";
    const shape = buildShape(resolved.body, era, resolved.options);
    const body = BODY_NAMES[resolved.body];
    if (resolved.match === "model") {
      return {
        shape,
        label: `Representação 3D do ${name}${ofYear}`,
        note: `Representação com as proporções do ${name}${ofYear}. Não é o modelo oficial da marca.`,
        match: "model",
        bodyType: resolved.body,
      };
    }
    return {
      shape,
      label: `Representação 3D de ${body}`,
      note: `Representa ${body}${ofYear}, como o ${name}. Não é o modelo exato.`,
      match: "body",
      bodyType: resolved.body,
    };
  }

  return {
    shape: buildShape("sedan", yearEra ?? "current"),
    label: "Modelo 3D genérico do veículo",
    note: model.trim()
      ? "Modelo não reconhecido: representação genérica de um automóvel."
      : "Escreva o modelo para ver um veículo semelhante.",
    match: "generic",
    bodyType: null,
  };
}
