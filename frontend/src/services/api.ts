export const API_URL =
  import.meta.env.VITE_API_URL || "http://localhost:3000";

export async function apiFetch(
  endpoint: string,
  options: RequestInit = {},
) {
  const token =
    localStorage.getItem("sentrix_token");

  // No token — session already cleared; stop before making a protected request
  if (!token) {
    window.dispatchEvent(
      new CustomEvent("sentrix:session-expired"),
    );
    throw new Error(
      "A sessão expirou. Por favor, inicie sessão novamente.",
    );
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

  const response = await fetch(
    `${API_URL}${endpoint}`,
    {
      ...options,
      headers,
    },
  );

  const data = await response.json();

  if (response.status === 401) {
    localStorage.removeItem("sentrix_token");
    window.dispatchEvent(
      new CustomEvent("sentrix:session-expired"),
    );
    throw new Error(
      "A sessão expirou. Por favor, inicie sessão novamente.",
    );
  }

  if (!response.ok) {
    throw new Error(
      data.message ||
        "Erro na comunicação com a API.",
    );
  }

  return data;
}