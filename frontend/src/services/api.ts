export const API_URL =
  import.meta.env.VITE_API_URL ?? "http://localhost:3000";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly rows?: unknown;

  constructor(message: string, status: number, code?: string, rows?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.rows = rows;
  }
}

export const TOKEN_KEY = "sentrix_token";
// Guarda o token expirado só para o servidor confirmar, com o PIN, que a sessão é deste utilizador.
export const EXPIRED_TOKEN_KEY = "sentrix_expired_token";

// Enquanto a sessão está bloqueada, os pedidos ficam à espera do PIN e depois são repetidos:
// o utilizador continua exatamente onde estava, sem perder o que tinha aberto.
let locked = false;
let waiters: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];

export function isSessionLocked(): boolean {
  return locked;
}

function lockSession() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) localStorage.setItem(EXPIRED_TOKEN_KEY, token);
  localStorage.removeItem(TOKEN_KEY);
  if (locked) return;
  locked = true;
  window.dispatchEvent(new CustomEvent("sentrix:session-expired", { detail: { reason: "expired" } }));
}

function waitForUnlock(): Promise<void> {
  return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
}

// O PIN foi aceite: os pedidos em espera continuam com o token novo.
export function sessionUnlocked() {
  locked = false;
  const pending = waiters;
  waiters = [];
  pending.forEach((waiter) => waiter.resolve());
}

// O utilizador vai entrar com email e palavra-passe, ou saiu: os pedidos em espera terminam.
export function sessionClosed() {
  locked = false;
  const pending = waiters;
  waiters = [];
  const error = new ApiError("A sessão expirou. Por favor, inicie sessão novamente.", 401);
  pending.forEach((waiter) => waiter.reject(error));
}

function expireSession(): never {
  localStorage.removeItem(TOKEN_KEY);
  window.dispatchEvent(
    new CustomEvent("sentrix:session-expired", { detail: { reason: "expired" } }),
  );
  throw new ApiError(
    "A sessão expirou. Por favor, inicie sessão novamente.",
    401,
  );
}

export async function apiFetch(
  endpoint: string,
  options: RequestInit = {},
): Promise<any> {
  let token =
    localStorage.getItem(TOKEN_KEY);

  if (!token) {
    // Sem sessão nenhuma: não faz o pedido.
    if (!localStorage.getItem(EXPIRED_TOKEN_KEY)) expireSession();
    // Sessão expirada: espera que o utilizador escreva o PIN.
    lockSession();
    await waitForUnlock();
    token = localStorage.getItem(TOKEN_KEY);
    if (!token) expireSession();
  }

  const headers =
    new Headers(options.headers);

  headers.set(
    "Content-Type",
    "application/json",
  );

  headers.set(
    "Authorization",
    `Bearer ${token}`,
  );

  let response: Response;
  try {
    response = await fetch(
      `${API_URL}${endpoint}`,
      {
        ...options,
        headers,
      },
    );
  } catch {
    throw new ApiError(
      "Não foi possível contactar o servidor. Verifique a ligação à rede ou tente novamente.",
      0,
      "NETWORK_ERROR",
    );
  }

  if (response.status === 401) {
    lockSession();
    await waitForUnlock();
    return apiFetch(endpoint, options);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new ApiError(
      `Erro de comunicação com a API (${response.status}). Tente novamente mais tarde.`,
      response.status,
    );
  }

  const data = await response.json();

  if (!response.ok) {
    throw toApiError(response.status, data);
  }

  return data;
}

function toApiError(status: number, data: { code?: string; message?: string; rows?: unknown }): ApiError {
  // Conta suspensa por um administrador: a sessão termina já e volta ao início.
  // Conta suspensa, ou conta da equipa (só entra no /admin): a sessão da app termina já.
  if (data.code === "ACCOUNT_SUSPENDED" || data.code === "STAFF_ACCOUNT") {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(EXPIRED_TOKEN_KEY);
    sessionClosed();
    window.dispatchEvent(new CustomEvent("sentrix:session-expired", { detail: {} }));
  }

  // A conta existe mas falta concluir o registo: a aplicação encaminha para o passo em falta.
  if (data.code === "EMAIL_NOT_VERIFIED" || data.code === "PIN_NOT_SET") {
    window.dispatchEvent(
      new CustomEvent("sentrix:account-incomplete", { detail: { code: data.code } }),
    );
  }

  return new ApiError(
    data.message || "Erro na comunicação com a API.",
    status,
    data.code,
    data.rows,
  );
}

interface UploadOptions {
  signal?: AbortSignal;
  // Chamado quando o ficheiro acabou de chegar ao servidor. Só o XMLHttpRequest permite saber isto.
  onUploaded?: () => void;
}

export function apiUpload(
  endpoint: string,
  form: FormData,
  { signal, onUploaded }: UploadOptions = {},
) {
  return new Promise<any>((resolve, reject) => {
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) {
      if (localStorage.getItem(EXPIRED_TOKEN_KEY)) {
        lockSession();
        reject(new ApiError("A sessão expirou. Coloque o PIN e volte a enviar o ficheiro.", 401));
        return;
      }
      expireSession();
    }

    const request = new XMLHttpRequest();
    request.open("POST", `${API_URL}${endpoint}`);
    request.setRequestHeader("Authorization", `Bearer ${token}`);

    request.upload.onload = () => onUploaded?.();

    request.onload = () => {
      try {
        if (request.status === 401) {
          // Um envio de ficheiro não é repetido sozinho: depois do PIN, o utilizador volta a enviar.
          lockSession();
          throw new ApiError("A sessão expirou. Coloque o PIN e volte a enviar o ficheiro.", 401);
        }

        let data: { code?: string; message?: string };
        try {
          data = JSON.parse(request.responseText);
        } catch {
          throw new ApiError(
            `Erro de comunicação com a API (${request.status}). Tente novamente mais tarde.`,
            request.status,
          );
        }

        if (request.status < 200 || request.status >= 300) {
          throw toApiError(request.status, data);
        }
        resolve(data);
      } catch (error) {
        reject(error);
      }
    };

    request.onerror = () => reject(new ApiError(
      "Não foi possível contactar o servidor. Verifique a ligação à rede ou tente novamente.",
      0,
      "NETWORK_ERROR",
    ));
    request.onabort = () => reject(new ApiError("Leitura cancelada.", 0, "ABORTED"));

    signal?.addEventListener("abort", () => request.abort(), { once: true });
    request.send(form);
  });
}
