// Conta da equipa (administrador ou instalador): não usa a app de cliente, só o /admin.
// Como a suspensão, só se revela depois de a palavra-passe (ou o Google) ser validada.
export class StaffAccountError extends Error {
  readonly code = "STAFF_ACCOUNT";

  constructor() {
    super("Esta é uma conta da equipa SentriX. Entre na área de administração (/admin).");
    this.name = "StaffAccountError";
  }
}
