import { ValidationError } from "../../errors/validation-error";
import { SENTRIX_SYSTEM_PROMPT } from "./sentrix-knowledge";

const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const REQUEST_TIMEOUT_MS = 25_000;
const MAX_QUESTION_CHARS = 500;
const MAX_HISTORY_CHARS = 1_500;
const MAX_HISTORY_MESSAGES = 6;
const MAX_OUTPUT_TOKENS = 400;
const MAX_ANSWER_CHARS = 2_500;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export type AssistantErrorCode = "ASSISTANT_NOT_CONFIGURED" | "ASSISTANT_QUOTA" | "ASSISTANT_UNAVAILABLE";

const ERROR_DETAILS: Record<AssistantErrorCode, { status: number; message: string }> = {
  ASSISTANT_NOT_CONFIGURED: { status: 503, message: "O SENTRIX IA ainda não está disponível." },
  ASSISTANT_QUOTA: { status: 503, message: "O SENTRIX IA atingiu o limite de utilização de hoje. Tente novamente mais tarde." },
  ASSISTANT_UNAVAILABLE: { status: 503, message: "O SENTRIX IA não conseguiu responder. Tente novamente dentro de instantes." },
};

export class AssistantError extends Error {
  readonly status: number;

  constructor(readonly code: AssistantErrorCode) {
    super(ERROR_DETAILS[code].message);
    this.name = "AssistantError";
    this.status = ERROR_DETAILS[code].status;
  }
}

// Só "user" e "assistant" são aceites: o cliente nunca consegue enviar instruções de sistema.
export function parseChatMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError("Escreva uma pergunta.");
  }

  const messages = value.slice(-MAX_HISTORY_MESSAGES).map((item): ChatMessage => {
    const { role, content } = (item ?? {}) as { role?: unknown; content?: unknown };
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") {
      throw new ValidationError("Mensagem inválida.");
    }
    return { role, content: content.trim().slice(0, MAX_HISTORY_CHARS) };
  });

  const last = messages[messages.length - 1];
  if (last.role !== "user" || last.content.length === 0) {
    throw new ValidationError("Escreva uma pergunta.");
  }
  if (last.content.length > MAX_QUESTION_CHARS) {
    throw new ValidationError(`A pergunta não pode ter mais de ${MAX_QUESTION_CHARS} caracteres.`);
  }

  return messages;
}

function extractAnswer(data: unknown): string | null {
  const result = (data as { result?: { response?: unknown; choices?: { message?: { content?: unknown } }[] } })?.result;
  // Alguns modelos respondem no formato de "chat completions".
  const answer = result?.response ?? result?.choices?.[0]?.message?.content;
  return typeof answer === "string" && answer.trim().length > 0 ? answer.trim() : null;
}

// ── Língua da resposta ───────────────────────────────────────────────────────────────────────────
// O modelo, sozinho, tende a responder na língua do conhecimento (português). Por isso a língua da última
// pergunta é detetada aqui e vai como instrução explícita. Só estas 7; qualquer outra responde em português.
export type AssistantLanguage = "pt" | "en" | "es" | "fr" | "ru" | "de" | "ar";

const LANGUAGE_NAME: Record<AssistantLanguage, string> = {
  pt: "português de Portugal", en: "inglês", es: "espanhol", fr: "francês", ru: "russo", de: "alemão", ar: "árabe",
};

// Palavras muito comuns de cada língua (escolhidas para não existirem nas outras).
const STOPWORDS: Record<"pt" | "en" | "es" | "fr" | "de", string[]> = {
  pt: ["não", "como", "quero", "posso", "carro", "minha", "meu", "está", "são", "você", "obrigado", "olá", "palavra-passe", "também", "então", "fazer", "uma", "isso", "esqueci"],
  en: ["the", "how", "what", "my", "is", "can", "do", "i", "you", "forgot", "password", "car", "please", "where", "when", "why", "does", "with", "hello", "hi"],
  es: ["cómo", "qué", "mi", "es", "puedo", "el", "coche", "contraseña", "hola", "gracias", "dónde", "cuándo", "por", "olvidé", "robo", "quiero", "¿cómo", "¿qué"],
  fr: ["comment", "je", "le", "les", "est", "mon", "ma", "voiture", "mot", "passe", "bonjour", "merci", "où", "quand", "pourquoi", "vous", "une", "des", "avec", "puis"],
  de: ["wie", "ich", "der", "die", "das", "ist", "mein", "meine", "auto", "passwort", "hallo", "danke", "wo", "wann", "warum", "nicht", "und", "kann", "auf", "dem"],
};

export function detectLanguage(text: string): AssistantLanguage {
  if (/[\u0600-\u06FF]/.test(text)) return "ar";
  if (/[\u0400-\u04FF]/.test(text)) return "ru";
  const words = text.toLowerCase().split(/[^\p{L}'¿¡-]+/u).filter(Boolean);
  let best: AssistantLanguage = "pt";
  let bestScore = 0;
  for (const lang of Object.keys(STOPWORDS) as Array<keyof typeof STOPWORDS>) {
    const set = new Set(STOPWORDS[lang]);
    const score = words.filter((w) => set.has(w)).length;
    if (score > bestScore) { best = lang; bestScore = score; }
  }
  return best;
}

export function languageInstruction(lang: AssistantLanguage): string {
  if (lang === "pt") return "A pergunta está em português (ou numa língua não suportada): responde só em português de Portugal.";
  return `A pergunta está em ${LANGUAGE_NAME[lang]}. Responde só em ${LANGUAGE_NAME[lang]}, do princípio ao fim, sem frases em português. ` +
    "Os nomes de botões e ecrãs escrevem-se exatamente como estão na aplicação, em português e entre aspas, seguidos da tradução entre parênteses.";
}

export class AssistantService {
  // O pedido só leva o conhecimento e a conversa: nunca dados da conta, do veículo ou da localização.
  async answer(messages: ChatMessage[]): Promise<string> {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const apiToken = process.env.CLOUDFLARE_API_TOKEN;
    if (!accountId || !apiToken) throw new AssistantError("ASSISTANT_NOT_CONFIGURED");

    const model = process.env.CLOUDFLARE_AI_MODEL || DEFAULT_MODEL;
    let response: Response;

    try {
      response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: [
              { role: "system", content: SENTRIX_SYSTEM_PROMPT },
              ...messages.slice(0, -1),
              { role: "system", content: languageInstruction(detectLanguage(messages[messages.length - 1].content)) },
              messages[messages.length - 1],
            ],
            max_tokens: MAX_OUTPUT_TOKENS,
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
    } catch (error) {
      console.error("[SentriX IA] Falha ao contactar a Cloudflare:", error instanceof Error ? error.name : "desconhecido");
      throw new AssistantError("ASSISTANT_UNAVAILABLE");
    }

    if (!response.ok) {
      // Só o estado: a resposta pode repetir o conteúdo da conversa.
      console.error(`[SentriX IA] A Cloudflare respondeu ${response.status}.`);
      throw new AssistantError(response.status === 429 ? "ASSISTANT_QUOTA" : "ASSISTANT_UNAVAILABLE");
    }

    const answer = extractAnswer(await response.json().catch(() => null));
    if (!answer) {
      console.error("[SentriX IA] A Cloudflare devolveu uma resposta sem texto.");
      throw new AssistantError("ASSISTANT_UNAVAILABLE");
    }

    return answer.slice(0, MAX_ANSWER_CHARS);
  }
}

export const assistantService = new AssistantService();
