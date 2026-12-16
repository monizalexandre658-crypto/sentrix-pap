export interface AssistantMessage {
  role: "user" | "assistant";
  content: string;
}

export const MAX_QUESTION_LENGTH = 500;
const HISTORY_LIMIT = 6;

// Só as últimas mensagens seguem para o servidor: chegam para manter o contexto e poupam a quota.
export function buildAssistantHistory(messages: AssistantMessage[]): AssistantMessage[] {
  return messages.slice(-HISTORY_LIMIT);
}
