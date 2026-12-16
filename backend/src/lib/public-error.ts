// Mensagem de erro que pode ir para o ecrã do utilizador. As mensagens dos serviços da SentriX são frases para o
// utilizador ("Veículo não encontrado."); erros técnicos (base de dados, ligações, falhas de código) nunca saem: o
// utilizador vê a frase genérica e o detalhe fica só no registo do servidor.
const TECHNICAL = /prisma|invalid `|unique constraint|foreign key|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|\bSQL\b|stack|is not a function|cannot read propert|undefined|null/i;

export function publicMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const technical =
    error.name.startsWith("Prisma") ||
    error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError ||
    error.message.length > 300 || TECHNICAL.test(error.message);
  if (technical) {
    console.error("[SentriX] Erro técnico (não mostrado ao utilizador):", error.name, error.message.slice(0, 500));
    return fallback;
  }
  return error.message;
}
