// Conta suspensa por um administrador. Só se revela depois de a palavra-passe (ou o Google) ser validada,
// para não dizer a terceiros que conta existe.
export class AccountSuspendedError extends Error {
  readonly code = "ACCOUNT_SUSPENDED";

  constructor() {
    super("Esta conta está suspensa. Contacte o suporte da SentriX.");
    this.name = "AccountSuspendedError";
  }
}
