import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { buildAssistantHistory, MAX_QUESTION_LENGTH, type AssistantMessage } from "../../lib/assistant";
import { askAssistant, askPublicAssistant } from "../../services/assistant";
import "./sentrix-assistant.css";

const SUGGESTIONS = [
  "Como adiciono um veículo?",
  "O que é o código de associação?",
  "Como declaro um roubo?",
];

const PUBLIC_SUGGESTIONS = [
  "O que é a SentriX?",
  "Como crio uma conta?",
  "Esqueci-me da palavra-passe. O que faço?",
];

interface SentrixAssistantProps {
  // Páginas sem sessão iniciada: usa o endpoint público e sugestões de quem ainda não tem conta.
  publicMode?: boolean;
}

export default function SentrixAssistant({ publicMode = false }: SentrixAssistantProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [lastQuestion, setLastQuestion] = useState("");
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [messages, sending, error]);

  function close() {
    setOpen(false);
    window.setTimeout(() => openerRef.current?.focus());
  }

  async function send(text: string, base: AssistantMessage[] = messages) {
    const question = text.trim();
    if (!question || sending) return;

    const next: AssistantMessage[] = [...base, { role: "user", content: question }];
    setMessages(next);
    setDraft("");
    setError("");
    setLastQuestion(question);
    setSending(true);

    try {
      const answer = await (publicMode ? askPublicAssistant : askAssistant)(buildAssistantHistory(next));
      setMessages([...next, { role: "assistant", content: answer }]);
      setLastQuestion("");
    } catch (err) {
      // Tira a pergunta da conversa: "Tentar novamente" volta a enviá-la.
      setMessages(base);
      setError(err instanceof Error ? err.message : "O SENTRIX IA não conseguiu responder.");
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void send(draft);
  }

  function handleInputKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send(draft);
    }
  }

  function handlePanelKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  }

  if (!open) {
    return (
      <button
        ref={openerRef}
        type="button"
        className="sx-ai-fab"
        onClick={() => setOpen(true)}
        aria-label="Abrir o SENTRIX IA"
        title="SENTRIX IA"
      >
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a8 8 0 0 1-8 8H4l2.4-3.2A8 8 0 1 1 21 12z" />
          <path d="M9 11h.01M13 11h.01M17 11h.01" />
        </svg>
        <span>IA</span>
      </button>
    );
  }

  return (
    <section className="sx-ai-panel" role="dialog" aria-label="SENTRIX IA" onKeyDown={handlePanelKey}>
      <header className="sx-ai-header">
        <div>
          <h2>SENTRIX IA</h2>
          <p>Ajuda sobre a aplicação SentriX</p>
        </div>
        <button type="button" className="sx-ai-close" onClick={close} aria-label="Fechar o SENTRIX IA">×</button>
      </header>

      <div className="sx-ai-log" ref={logRef} aria-live="polite">
        <p className="sx-ai-message sx-ai-assistant">
          {publicMode
            ? "Olá! Sou o SENTRIX IA. Posso explicar o que é a SentriX e ajudar a criar conta ou a entrar."
            : "Olá! Sou o SENTRIX IA. Posso explicar como usar a aplicação, por exemplo como adicionar um veículo."}
        </p>

        {messages.length === 0 && (
          <div className="sx-ai-suggestions">
            {(publicMode ? PUBLIC_SUGGESTIONS : SUGGESTIONS).map((suggestion) => (
              <button type="button" key={suggestion} onClick={() => void send(suggestion)} disabled={sending}>
                {suggestion}
              </button>
            ))}
          </div>
        )}

        {messages.map((message, index) => (
          <p key={index} dir="auto" className={`sx-ai-message sx-ai-${message.role}`}>{message.content}</p>
        ))}

        {sending && (
          <p className="sx-ai-thinking" role="status">
            <span className="sx-ai-spinner" aria-hidden="true" />
            A procurar a resposta...
          </p>
        )}

        {error && (
          <div className="sx-ai-error" role="alert">
            <p>{error}</p>
            {lastQuestion && (
              <button type="button" onClick={() => void send(lastQuestion)} disabled={sending}>Tentar novamente</button>
            )}
          </div>
        )}
      </div>

      <form className="sx-ai-form" onSubmit={handleSubmit}>
        <textarea
          dir="auto"
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleInputKey}
          maxLength={MAX_QUESTION_LENGTH}
          rows={2}
          placeholder="Escreva a sua pergunta..."
          aria-label="A sua pergunta"
        />
        <button type="submit" disabled={sending || draft.trim().length === 0}>Enviar</button>
      </form>

      <p className="sx-ai-note">
        As respostas podem ter erros. Não escreva palavras-passe, PIN nem dados pessoais. Em perigo, ligue 112.
      </p>
    </section>
  );
}
