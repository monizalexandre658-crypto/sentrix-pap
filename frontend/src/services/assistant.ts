import type { AssistantMessage } from "../lib/assistant";
import { API_URL, ApiError, apiFetch } from "./api";

export async function askAssistant(messages: AssistantMessage[]): Promise<string> {
  const data = await apiFetch("/api/assistant/chat", {
    method: "POST",
    body: JSON.stringify({ messages }),
  });
  return data.answer;
}

// Páginas sem sessão (inicial, entrar, criar conta): não envia token nem pede o PIN.
export async function askPublicAssistant(messages: AssistantMessage[]): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}/api/assistant/public-chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages }),
    });
  } catch {
    throw new ApiError("Não foi possível contactar o servidor. Verifique a ligação à rede ou tente novamente.", 0, "NETWORK_ERROR");
  }

  const data = (response.headers.get("content-type") ?? "").includes("application/json")
    ? await response.json()
    : {};
  if (!response.ok || typeof data.answer !== "string") {
    throw new ApiError(data.message || "O SENTRIX IA não conseguiu responder.", response.status, data.code);
  }
  return data.answer;
}
