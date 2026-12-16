// Prefixo das chaves Redis por ambiente. O desenvolvimento e os testes usam o mesmo servidor Redis:
// sem prefixo, o utilizador 5 de `sentrix` e o utilizador 5 de `sentrix_test` partilhariam contadores.
//
// Lista fechada: uma base de dados que não esteja aqui impede o arranque, em vez de usar um prefixo errado.
const AUTHORIZED_DATABASES: Readonly<Record<string, string>> = {
  sentrix: "sentrix",
  sentrix_test: "sentrix_test",
};

export class UnknownEnvironmentError extends Error {
  constructor(message: string) {
    super(`[SentriX] Ambiente desconhecido: ${message}`);
    this.name = "UnknownEnvironmentError";
  }
}

export function databaseNameFromUrl(databaseUrl: string | undefined): string {
  if (typeof databaseUrl !== "string" || databaseUrl.length === 0) {
    throw new UnknownEnvironmentError("DATABASE_URL não está definida.");
  }

  let name: string;
  try {
    name = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
  } catch {
    throw new UnknownEnvironmentError("DATABASE_URL não é um URL válido.");
  }

  if (!Object.prototype.hasOwnProperty.call(AUTHORIZED_DATABASES, name)) {
    throw new UnknownEnvironmentError(`a base de dados "${name}" não está na lista autorizada.`);
  }
  return name;
}

// "sentrix" ou "sentrix_test", sem os dois pontos.
export function redisNamespace(databaseUrl: string | undefined = process.env.DATABASE_URL): string {
  return AUTHORIZED_DATABASES[databaseNameFromUrl(databaseUrl)];
}

// Confirma, na base real, que o DATABASE_URL corresponde ao nome usado no prefixo.
// Recebe a consulta para não criar aqui uma segunda ligação à base de dados.
export async function verifyRuntimeEnvironment(
  currentDatabase: () => Promise<string>,
  databaseUrl: string | undefined = process.env.DATABASE_URL,
): Promise<string> {
  const expected = databaseNameFromUrl(databaseUrl);
  const actual = await currentDatabase();
  if (actual !== expected) {
    throw new UnknownEnvironmentError(
      `o DATABASE_URL indica "${expected}", mas a base ligada é "${actual}".`,
    );
  }
  return AUTHORIZED_DATABASES[expected];
}
