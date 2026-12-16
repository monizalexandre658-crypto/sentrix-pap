import { useState, type FormEvent } from "react";
import Dialog from "../common/Dialog";
import { saveEmergencyEmail } from "../../services/account";

interface EmergencyEmailDialogProps {
  accountEmail: string;
  onSaved: (emergencyEmail: string) => void;
  onLogout: () => void;
}

// Contas criadas antes de o email de emergência ser obrigatório: pedido uma vez, antes de usar a aplicação.
export default function EmergencyEmailDialog({ accountEmail, onSaved, onLogout }: EmergencyEmailDialogProps) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (email.trim().toLowerCase() === accountEmail.trim().toLowerCase()) {
      setError("Indique o email de outra pessoa (diferente do seu).");
      return;
    }
    setBusy(true);
    try {
      onSaved(await saveEmergencyEmail(email));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível guardar o email.");
      setBusy(false);
    }
  }

  return (
    <Dialog title="Falta o email de emergência" onClose={() => undefined} busy={busy} dismissible={false}>
      <form className="cc-dialog-body" onSubmit={handleSubmit}>
        <p className="cc-dialog-lead">
          Se declarar um roubo, o SentriX pode enviar os relatórios em PDF (o de roubo e o verificável, com QR) a uma
          pessoa de confiança. Indique o email dela para continuar.
        </p>
        <label className="cc-field">
          <span>Email de emergência</span>
          <input
            type="email"
            required
            autoFocus
            autoComplete="off"
            placeholder="email de um familiar ou amigo"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={busy}
          />
        </label>
        {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
        <div className="cc-dialog-actions">
          <button type="button" className="cc-button" onClick={onLogout} disabled={busy}>Sair</button>
          <button type="submit" className="cc-primary-button" disabled={busy || !email.trim()}>
            {busy ? "A guardar..." : "Guardar e continuar"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
