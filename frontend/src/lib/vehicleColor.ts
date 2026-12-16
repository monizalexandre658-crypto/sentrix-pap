// Nomes de cores escritos pelo utilizador (português de Portugal e do Brasil, e inglês), sem acentos.
// A ordem conta: os nomes compostos vêm antes do nome base ("rosa choque" antes de "rosa", "verde agua" antes de "verde").
const NAMED_COLORS: Array<[RegExp, string]> = [
  // Compostos e tons específicos.
  [/azul.*marinh|navy/, "#1c3a6e"],
  [/azul.*(petrol|petrole)|petrol/, "#1d4e5f"],
  [/azul.*(celest|ceu|bebe)|sky ?blue|baby ?blue/, "#7fb8e6"],
  [/turquesa|ciano|cyan|teal|azul.*turq|verde.*(agua|turq)|aqua/, "#1fa5a5"],
  [/verde.*(tropa|militar|oliva|azeitona)|oliva|olive|army/, "#56653a"],
  [/verde.*(lima|limao|fluo)|lima|lime/, "#8cc63f"],
  [/verde.*(menta)|menta|mint/, "#8fd6b4"],
  [/rosa.*(choque|forte|shock)|magenta|fucsia|fuchsia|hot ?pink/, "#d6338a"],
  [/rosa.*(bebe|claro)|baby ?pink/, "#f4b6cf"],
  [/salmao|salmon/, "#f08c74"],
  [/(bord[oe]|bordeaux|vinho|grena|burgundy|maroon|cereja|cherry)/, "#6d1a2b"],
  [/branc.*(perol|perl|gelo)|perol|pearl|marfim|ivory/, "#efe9dc"],
  [/cinz.*chumbo|chumbo|grafit|antracit|graphite|anthracite|gunmetal/, "#3b4048"],
  [/champanh|champagne/, "#d8c49a"],
  [/(bege|beige|areia|sand|creme|cream|camel)/, "#d6c4a1"],
  [/caqui|khaki/, "#a89a6a"],

  // Metais.
  [/dourad|ouro|gold/, "#c9a44c"],
  [/bronze/, "#8c6a3f"],
  [/cobre|copper/, "#b06b3d"],
  [/prat|silver|aluminio|titanio|titanium/, "#b8c0cc"],

  // Cores base.
  [/pret|negr|black|onix|onyx/, "#1b1f27"],
  [/branc|white/, "#e6e9ef"],
  [/cinz|grey|gray/, "#6b7482"],
  [/lilas|lavanda|lavender|lilac/, "#b39ddb"],
  [/rox|purpur|violet|purple|ameixa|beringela|plum/, "#6b3fa0"],
  [/rosa|pink/, "#e889b3"],
  [/azul|blue/, "#2a6fdb"],
  [/vermelh|encarnad|red|rubi|ruby/, "#c0303a"],
  [/verde|green|esmeralda|emerald/, "#2f8f5b"],
  [/amarel|yellow|mostarda|mustard/, "#e0b52c"],
  [/laranja|orange|tangerina|coral/, "#e0772c"],
  [/castanh|marrom|brown|chocolate|cafe|coffee|terra/, "#6b4a32"],
];

const DEFAULT_COLOR = "#8a94a6";

function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

// Mistura a cor com preto (escurecer) ou branco (clarear). amount entre 0 e 1.
function mix(hex: string, target: number, amount: number): string {
  const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
  return `#${channels.map((value) => Math.round(value + (target - value) * amount).toString(16).padStart(2, "0")).join("")}`;
}

// A cor é texto livre escrito pelo utilizador; sem correspondência usa-se um cinzento neutro.
// "claro" e "escuro" ajustam a cor base (ex.: "verde escuro", "cinzento claro").
export function resolveVehicleColor(color?: string | null): string {
  const raw = color?.trim().toLowerCase();
  if (!raw) return DEFAULT_COLOR;
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;

  const text = normalize(raw);
  const match = NAMED_COLORS.find(([pattern]) => pattern.test(text));
  if (!match) return DEFAULT_COLOR;

  const [pattern, hex] = match;
  // Tons que já são claros ou escuros por natureza não voltam a ser ajustados.
  const alreadyShaded = /marinh|petrol|celest|bebe|chumbo|grafit|antracit|bord|vinho|grena/.test(pattern.source);
  if (!alreadyShaded && /escur|dark|fechad/.test(text)) return mix(hex, 0, 0.4);
  if (!alreadyShaded && /clar|light|pastel/.test(text)) return mix(hex, 255, 0.4);
  return hex;
}
