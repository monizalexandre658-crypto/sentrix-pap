export interface ExtractedVehicleDocumentData {
  plate: string | null;
  brand: string | null;
  model: string | null;
  color: string | null;
  country: string | null;
}

// missing: o documento não tem este campo. unreadable: tem a etiqueta, mas o valor não se consegue ler.
// invalid: o valor foi lido, mas não tem um formato aceite (por exemplo, uma matrícula que não existe em Portugal).
export type DocumentFieldStatus = "identified" | "uncertain" | "ambiguous" | "invalid" | "unreadable" | "missing";

// Palavras lidas pelo OCR, com a confiança e a posição horizontal de cada uma.
export interface OcrWord {
  text: string;
  confidence: number;
  x0: number;
  x1: number;
}

export interface OcrLine {
  words: OcrWord[];
  // Altura da linha na imagem, para medir o espaço entre palavras.
  height: number;
}

export interface DocumentField {
  value: string | null;
  status: DocumentFieldStatus;
  // Valores diferentes encontrados no documento, quando o campo é ambíguo.
  alternatives: string[];
  note: string | null;
}

export interface VehicleDocumentFields {
  plate: DocumentField;
  brand: DocumentField;
  model: DocumentField;
  color: DocumentField;
  year: DocumentField;
  vin: DocumentField;
  firstRegistrationDate: DocumentField;
  country: DocumentField;
}

type LabelKey = "plate" | "brand" | "model" | "color" | "year" | "vin" | "firstRegistrationDate" | "country" | "other";

interface Candidate {
  value: string;
  certain: boolean;
  note?: string;
  // invalid: lido mas com formato não aceite; unreadable: etiqueta encontrada, valor ilegível.
  kind?: "invalid" | "unreadable";
  // Confiança mais baixa das palavras do valor, quando o OCR a fornece.
  wordConfidence?: number;
}

// Linha de texto, com as palavras do OCR e a posição de cada uma no texto da linha.
interface Line {
  text: string;
  words?: { start: number; end: number; confidence: number; x0: number; x1: number }[];
  height?: number;
}

// A ordem conta: as etiquetas mais longas vêm primeiro, para "Data da Matrícula" não contar como "Matrícula".
// "other" marca onde termina o valor anterior e nunca é devolvido, o que inclui os dados do proprietário.
const LABELS: [LabelKey, string][] = [
  ["firstRegistrationDate", "data\\s+d[aoe]\\s+(?:1\\s*[.ªa°º]*\\s*|primeira\\s+)?matr[ií]cula"],
  ["firstRegistrationDate", "(?:1\\s*[.ªa°º]+|primeira)\\s*matr[ií]cula"],
  ["other", "certificado\\s+de\\s+matr[ií]cula"],
  ["other", "matr[ií]cula\\s+anterior"],
  ["other", "data\\s+d[oe]\\s+documento"],
  ["other", "data\\s+de\\s+emiss[aã]o"],
  ["plate", "n\\.?\\s*[ºo°]?\\s*d[ea]\\s+matr[ií]cula"],
  ["plate", "matr[ií]cula"],
  ["brand", "marca"],
  ["brand", "d\\.1"],
  ["model", "denomina[cç][aã]o\\s+comercial"],
  ["model", "modelo"],
  ["model", "d\\.3"],
  ["color", "cor"],
  ["year", "ano\\s+de\\s+fabric(?:o|a[cç][aã]o)"],
  ["year", "ano\\s+d[oe]\\s+modelo"],
  ["year", "ano"],
  ["country", "pa[ií]s(?:\\s+de\\s+matr[ií]cula)?"],
  ["country", "nacionalidade"],
  ["vin", "n\\.?\\s*[ºo°]?\\s*d[oe]\\s+quadro"],
  ["vin", "n[uú]mero\\s+de\\s+identifica[cç][aã]o(?:\\s+do\\s+ve[ií]culo)?"],
  ["vin", "quadro"],
  ["vin", "vin"],
  ["vin", "chassis?"],
  ["other", "n\\.?\\s*[ºo°]?\\s*de\\s+(?:lugares|portas|eixos|s[eé]rie)"],
  ["other", "cilindrada|categoria|combust[ií]vel|tipo|lugares|lota[cç][aã]o|pot[eê]ncia|peso"],
  ["other", "nome|morada|propriet[aá]rio|titular|locat[aá]rio|nif"],
];

const LABEL_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${LABELS.map(([, pattern]) => `(${pattern})`).join("|")})(?![\\p{L}\\p{N}])`,
  "giu",
);

// Um valor que começa assim é prosa ("a marca do carro"), não o conteúdo de um campo.
const PROSE_WORDS = new Set(["de", "do", "da", "dos", "das", "e", "o", "a", "os", "as", "que", "é", "em", "no", "na", "para", "por", "com", "um", "uma"]);

const TO_DIGIT: Record<string, string> = { O: "0", Q: "0", D: "0", I: "1", L: "1", Z: "2", S: "5", G: "6", B: "8" };
const TO_LETTER: Record<string, string> = { "0": "O", "1": "I", "2": "Z", "5": "S", "6": "G", "8": "B" };

const LOW_CONFIDENCE = 70;
// Uma palavra abaixo disto não é usada: é ruído (selo, carimbo, fundo) ou está ilegível.
const WORD_MIN_CONFIDENCE = 50;
// Um espaço maior do que isto (em alturas de linha) separa o valor de outra coluna ou de ruído.
const MAX_WORD_GAP = 1.5;

// Avisos de marca de água ("modelo ilustrativo", "sem validade") nunca contêm campos do veículo.
const DISCLAIMER_LINE =
  /ilustrativ|sem\s+validade|n[aã]o\s+[ée]\s+(?:um\s+)?documento\s+oficial|\bspecimen\b|esp[eé]cime/i;

function missing(): DocumentField {
  return { value: null, status: "missing", alternatives: [], note: null };
}

function comparable(value: string): string {
  return value.toUpperCase().replace(/[\s-]/g, "");
}

function cleanValue(raw: string): string {
  return raw.replace(/^[\s:.\-–—=|]+/, "").replace(/[\s:;,.|]+$/, "");
}

// Os formatos válidos em Portugal têm pares só de letras ou só de algarismos, com letras e algarismos.
function isPortugueseFormat(pairs: string[]): boolean {
  const shape = pairs.map((pair) => (/^\d{2}$/.test(pair) ? "9" : /^[A-Z]{2}$/.test(pair) ? "A" : "?")).join("");
  return ["99A", "9A9", "A99", "A9A"].includes(shape);
}

function fixPair(pair: string): string | null {
  if (/^(\d{2}|[A-Z]{2})$/.test(pair)) return pair;
  const digits = [...pair].map((char) => (/\d/.test(char) ? char : TO_DIGIT[char])).join("");
  if (/^\d{2}$/.test(digits)) return digits;
  const letters = [...pair].map((char) => (/[A-Z]/.test(char) ? char : TO_LETTER[char])).join("");
  return /^[A-Z]{2}$/.test(letters) ? letters : null;
}

function parsePlate(raw: string): Candidate | null {
  const text = raw.toUpperCase();
  const match = text.match(/^([A-Z0-9]{2})[\s\-·.–]*([A-Z0-9]{2})[\s\-·.–]*([A-Z0-9]{2})(?![A-Z0-9])/);

  if (match) {
    const pairs = match.slice(1, 4);
    if (isPortugueseFormat(pairs)) return { value: pairs.join("-"), certain: true };

    const fixed = pairs.map(fixPair);
    if (fixed.every((pair): pair is string => pair !== null) && isPortugueseFormat(fixed)) {
      return {
        value: fixed.join("-"),
        certain: false,
        note: `Lido como "${pairs.join("-")}". Confirme os caracteres parecidos, como I e 1.`,
      };
    }
  }

  // Formato estrangeiro ou leitura imperfeita: mostra o que foi lido, sem o dar por certo.
  const generic = text.match(/^[A-Z0-9]+(?:[ -][A-Z0-9]+){0,3}/)?.[0];
  if (generic && /\d/.test(generic) && generic.length >= 4 && generic.length <= 16) {
    return { value: generic, certain: false, note: "Formato de matrícula não reconhecido. Confirme o valor." };
  }
  // Três pares sem nenhum algarismo (ex.: AA-CC-MC): foi lido, mas não é uma matrícula portuguesa.
  // Fica visível para o utilizador perceber o que foi lido, sem nunca contar como confirmado.
  if (match) {
    return {
      value: match.slice(1, 4).join("-"),
      certain: false,
      kind: "invalid",
      note: "Lido no documento, mas não é um formato de matrícula português. Não pode ser confirmado.",
    };
  }
  return null;
}

function parseCountry(raw: string): Candidate | null {
  const candidate = parseText(raw, 3);
  if (!candidate) return null;
  if (/^(?:PT|P|PORTUGAL|PORTUGUESA)$/i.test(candidate.value)) return { value: "PT", certain: candidate.certain, note: candidate.note };
  // Outros países ficam como lidos, sem os converter num código que o documento não indica.
  return { value: candidate.value.toUpperCase(), certain: false, note: "País lido no documento. Confirme o valor." };
}

function parseText(raw: string, maxWords: number): Candidate | null {
  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length === 0 || PROSE_WORDS.has(words[0].toLowerCase())) return null;

  const clean = raw.match(/^[\p{L}\p{N}][\p{L}\p{N} .\-/+&']*/u)?.[0].trim();
  if (!clean) return null;

  const kept = clean.split(/\s+/);
  if (kept.length > maxWords) {
    return { value: kept.slice(0, maxWords).join(" "), certain: false, note: "Leitura pouco clara. Confirme o valor." };
  }
  return clean === raw ? { value: clean, certain: true } : { value: clean, certain: false, note: "Leitura pouco clara. Confirme o valor." };
}

function parseColor(raw: string): Candidate | null {
  const candidate = parseText(raw, 3);
  if (!candidate) return null;
  // Uma cor não tem algarismos: é sinal de que o OCR juntou outra coisa.
  return /\d/.test(candidate.value) ? { ...candidate, certain: false, note: "Leitura pouco clara. Confirme o valor." } : candidate;
}

function parseYear(raw: string): Candidate | null {
  const match = raw.match(/^(\d{4})(?!\d)/);
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 1900 && year <= new Date().getUTCFullYear() + 1 ? { value: match[1], certain: true } : null;
}

function parseVin(raw: string): Candidate | null {
  const compact = raw.toUpperCase().replace(/[\s-]/g, "").match(/^[A-Z0-9]+/)?.[0] ?? "";
  if (compact.length < 11 || compact.length > 17 || !/\d/.test(compact)) return null;
  if (compact.length === 17 && !/[IOQ]/.test(compact)) return { value: compact, certain: true };
  return { value: compact, certain: false, note: "Confirme o número de quadro: o OCR pode confundir caracteres." };
}

function parseDate(raw: string): Candidate | null {
  const dayFirst = raw.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})(?!\d)/);
  const yearFirst = raw.match(/^(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})(?!\d)/);
  const parts = dayFirst
    ? { day: dayFirst[1], month: dayFirst[2], year: dayFirst[3] }
    : yearFirst
      ? { day: yearFirst[3], month: yearFirst[2], year: yearFirst[1] }
      : null;
  if (!parts) return null;

  const iso = `${parts.year}-${parts.month.padStart(2, "0")}-${parts.day.padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  // Rejeita datas impossíveis, como 31/02, que o construtor de Date desloca para outro dia.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return null;
  if (Number(parts.year) < 1900 || date.getTime() > Date.now()) return null;
  return { value: iso, certain: true };
}

const PARSERS: Record<Exclude<LabelKey, "other">, (raw: string) => Candidate | null> = {
  plate: parsePlate,
  brand: (raw) => parseText(raw, 3),
  model: (raw) => parseText(raw, 6),
  color: parseColor,
  year: parseYear,
  vin: parseVin,
  firstRegistrationDate: parseDate,
  country: parseCountry,
};

// Junta as palavras do OCR numa linha de texto, guardando onde começa e acaba cada uma.
function toLine(ocrLine: OcrLine): Line {
  let text = "";
  const words: NonNullable<Line["words"]> = [];
  for (const word of ocrLine.words) {
    const value = word.text.trim();
    if (!value) continue;
    if (text) text += " ";
    words.push({ start: text.length, end: text.length + value.length, confidence: word.confidence, x0: word.x0, x1: word.x1 });
    text += value;
  }
  return { text, words, height: ocrLine.height };
}

type Hit = { key: LabelKey; start: number; end: number };

function findHits(text: string): Hit[] {
  return [...text.matchAll(LABEL_PATTERN)].map((match) => ({
    key: LABELS[match.slice(1).findIndex((group) => group !== undefined)][0],
    start: match.index,
    end: match.index + match[0].length,
  }));
}

// Valor entre `from` e `to`. Com as palavras do OCR, pára no ruído: numa palavra quase ilegível ou num
// espaço grande (outra coluna, um selo). O primeiro espaço, entre a etiqueta e o valor, não conta.
function readSpan(line: Line, from: number, to: number): { raw: string; wordConfidence?: number; illegible: boolean } {
  if (!line.words) return { raw: cleanValue(line.text.slice(from, to)), illegible: false };

  const inside = line.words.filter((word) => word.end > from && word.start < to);
  const kept: typeof inside = [];
  for (const word of inside) {
    const piece = cleanValue(line.text.slice(Math.max(word.start, from), Math.min(word.end, to)));
    if (!piece) continue;
    const previous = kept[kept.length - 1];
    if (previous && line.height && word.x0 - previous.x1 > MAX_WORD_GAP * line.height) break;
    if (word.confidence < WORD_MIN_CONFIDENCE) break;
    kept.push(word);
  }

  if (kept.length === 0) {
    const hadWords = inside.some((word) => cleanValue(line.text.slice(Math.max(word.start, from), Math.min(word.end, to))));
    return { raw: "", illegible: hadWords };
  }
  const raw = cleanValue(line.text.slice(Math.max(kept[0].start, from), Math.min(kept[kept.length - 1].end, to)));
  return { raw, wordConfidence: Math.min(...kept.map((word) => word.confidence)), illegible: false };
}

function collectLabelled(lines: Line[]): Map<LabelKey, Candidate[]> {
  const found = new Map<LabelKey, Candidate[]>();
  const add = (key: LabelKey, candidate: Candidate) => found.set(key, [...(found.get(key) ?? []), candidate]);

  const hitsByLine = lines.map((line) => (DISCLAIMER_LINE.test(line.text) ? [] : findHits(line.text)));
  // Linha só com etiquetas, sem nenhum valor a seguir.
  const labelOnly = lines.map((line, index) => {
    const hits = hitsByLine[index];
    return hits.length > 0 && hits.every((hit, position) => !cleanValue(line.text.slice(hit.end, hits[position + 1]?.start ?? line.text.length)));
  });

  lines.forEach((line, index) => {
    const hits = hitsByLine[index];

    hits.forEach((hit, position) => {
      if (hit.key === "other") return;

      let span = readSpan(line, hit.end, hits[position + 1]?.start ?? line.text.length);
      // Etiqueta sozinha na linha: o valor pode estar na linha seguinte. Numa sequência de etiquetas
      // sem valores (tabela em colunas), a linha seguinte pode ser o valor de outra etiqueta: não se usa.
      if (!span.raw && !span.illegible && hits.length === 1 && !labelOnly[index - 1]) {
        const next = lines[index + 1];
        if (next && !DISCLAIMER_LINE.test(next.text) && !new RegExp(LABEL_PATTERN.source, "iu").test(next.text)) {
          span = readSpan(next, 0, next.text.length);
        }
      }

      if (span.illegible) {
        add(hit.key, { value: "", certain: false, kind: "unreadable" });
        return;
      }
      if (!span.raw) return;

      const candidate = PARSERS[hit.key](span.raw);
      if (candidate) {
        if (span.wordConfidence !== undefined) {
          candidate.wordConfidence = span.wordConfidence;
          if (span.wordConfidence < LOW_CONFIDENCE && candidate.certain) {
            candidate.certain = false;
            candidate.note = "Leitura com pouca confiança. Confirme o valor.";
          }
        }
        add(hit.key, candidate);
      } else if (!PROSE_WORDS.has(span.raw.split(/\s+/)[0].toLowerCase())) {
        // A etiqueta está lá, mas o que vem a seguir não é um valor possível para este campo.
        add(hit.key, { value: "", certain: false, kind: "unreadable" });
      }
    });
  });

  return found;
}

function toField(all: Candidate[] | undefined): DocumentField {
  if (!all?.length) return missing();

  // Um valor válido tem sempre prioridade sobre leituras inválidas ou ilegíveis do mesmo campo.
  const valid = all.filter((candidate) => !candidate.kind);
  const invalid = all.filter((candidate) => candidate.kind === "invalid");
  const candidates = valid.length > 0 ? valid : invalid;

  if (candidates.length === 0) {
    return { value: null, status: "unreadable", alternatives: [], note: "O campo está no documento, mas o valor não se consegue ler." };
  }

  const distinct = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const key = comparable(candidate.value);
    if (!distinct.has(key)) distinct.set(key, candidate);
  }
  const unique = [...distinct.values()];

  if (valid.length === 0) {
    return {
      value: unique[0].value,
      status: "invalid",
      alternatives: unique.length > 1 ? unique.map((candidate) => candidate.value) : [],
      note: unique[0].note ?? "O valor lido não tem um formato aceite.",
    };
  }

  if (unique.length > 1) {
    return {
      value: unique[0].value,
      status: "ambiguous",
      alternatives: unique.map((candidate) => candidate.value),
      note: "O documento tem valores diferentes para este campo. Escolha o correto.",
    };
  }

  const [candidate] = unique;
  return {
    value: candidate.value,
    status: candidate.certain ? "identified" : "uncertain",
    alternatives: [],
    note: candidate.note ?? null,
  };
}

// Procura sem etiqueta: pode apanhar outro número do documento, por isso nunca fica como certo.
function findUnlabelled(text: string, pattern: RegExp, note: string, normalize = (value: string) => value): DocumentField {
  const values = [...new Set([...text.toUpperCase().matchAll(pattern)].map((match) => normalize(match[0])))];
  if (values.length === 0) return missing();
  if (values.length > 1) {
    return { value: values[0], status: "ambiguous", alternatives: values, note: "Foram encontrados vários valores possíveis. Escolha o correto." };
  }
  return { value: values[0], status: "uncertain", alternatives: [], note };
}

function normalizePlate(value: string): string {
  return value.replace(/[\s·.–]+/g, "-").replace(/-+/g, "-");
}

const UNLABELLED_PLATE =
  /(?<![A-Z0-9])(?:[A-Z]{2}[-\s·.]\d{2}[-\s·.][A-Z]{2}|\d{2}[-\s·.][A-Z]{2}[-\s·.]\d{2}|\d{2}[-\s·.]\d{2}[-\s·.][A-Z]{2}|[A-Z]{2}[-\s·.]\d{2}[-\s·.]\d{2})(?![A-Z0-9])/g;
const UNLABELLED_VIN = /(?<![A-Z0-9])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-HJ-NPR-Z0-9]{17}(?![A-Z0-9])/g;

export class VehicleDocumentExtractorService {
  // `ocrLines`, quando existe, traz a confiança de cada palavra: assim só o campo mal lido fica com dúvida,
  // em vez de a média da página (baixada por selos ou fundos) pôr todos os campos em dúvida.
  extractFields(text: string, confidence: number | null = null, ocrLines?: OcrLine[]): VehicleDocumentFields {
    const lines: Line[] = ocrLines?.length
      ? ocrLines.map(toLine).filter((line) => line.text)
      : text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => ({ text: line }));
    const labelled = collectLabelled(lines);
    // Campos cuja confiança já foi medida palavra a palavra.
    const scored = new Set(
      [...labelled.entries()]
        .filter(([, candidates]) => candidates.some((candidate) => !candidate.kind) && candidates.every((candidate) => candidate.kind || candidate.wordConfidence !== undefined))
        .map(([key]) => key),
    );

    const plate = labelled.has("plate")
      ? toField(labelled.get("plate"))
      : findUnlabelled(text, UNLABELLED_PLATE, "Encontrada sem a etiqueta \"Matrícula\". Confirme o valor.", normalizePlate);
    const vin = labelled.has("vin")
      ? toField(labelled.get("vin"))
      : findUnlabelled(text, UNLABELLED_VIN, "Encontrado sem a etiqueta do número de quadro. Confirme o valor.");

    const firstRegistrationDate = toField(labelled.get("firstRegistrationDate"));
    let year = toField(labelled.get("year"));
    if (year.status === "missing" && firstRegistrationDate.value) {
      year = {
        value: firstRegistrationDate.value.slice(0, 4),
        status: "uncertain",
        alternatives: [],
        note: "Ano da 1.ª matrícula, que pode ser diferente do ano de fabrico.",
      };
    }

    const fields: VehicleDocumentFields = {
      plate,
      brand: toField(labelled.get("brand")),
      model: toField(labelled.get("model")),
      color: toField(labelled.get("color")),
      year,
      vin,
      firstRegistrationDate,
      country: labelled.has("country")
        ? toField(labelled.get("country"))
        : /REP[UÚ]BLICA\s+PORTUGUESA|PORTUGUESA/i.test(text)
          ? { value: "PT", status: "identified", alternatives: [], note: null }
          : missing(),
    };

    if (confidence !== null && confidence < LOW_CONFIDENCE) {
      for (const [key, field] of Object.entries(fields) as [keyof VehicleDocumentFields, DocumentField][]) {
        if (scored.has(key as LabelKey)) continue;
        if (field.status === "identified") {
          field.status = "uncertain";
          field.note = "A digitalização tem pouca qualidade. Confirme o valor.";
        }
      }
    }

    return fields;
  }

  // Formato usado pela verificação de veículos já registados.
  // Uma matrícula incerta não conta: sem ela a verificação rejeita, em vez de aprovar com base num palpite.
  extract(text: string): ExtractedVehicleDocumentData {
    if (!text || !text.trim()) {
      throw new Error("Texto do documento não fornecido.");
    }

    const fields = this.extractFields(text);

    return {
      plate: fields.plate.status === "identified" || fields.plate.status === "ambiguous" ? fields.plate.value : null,
      brand: fields.brand.value,
      model: fields.model.value,
      color: fields.color.value,
      country: fields.country.value,
    };
  }
}
