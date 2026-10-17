const API_URL = "http://localhost:3000";

export async function apiFetch(
  endpoint: string,
  options: RequestInit = {},
) {
  const token =
    localStorage.getItem("sentrix_token");

  const headers =
    new Headers(options.headers);

  headers.set(
    "Content-Type",
    "application/json",
  );

  if (token) {
    headers.set(
      "Authorization",
      `Bearer ${token}`,
    );
  }

  const response = await fetch(
    `${API_URL}${endpoint}`,
    {
      ...options,
      headers,
    },
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.message ||
        "Erro na comunicação com a API.",
    );
  }

  return data;
}