// Limiares do watchdog (watchdog.config.ts — provisórios; ajustar após calibração com hardware real)
const COMM_LOST_MS = 45 * 60 * 1000;
const GNSS_LOST_MS = 60 * 60 * 1000;

export interface StatusBadge {
  label: string;
  className: string;
  note?: string;
}

export function getImmobilizerStatus(state?: string | null): StatusBadge {
  switch (state) {
    case "UNLOCKED":
      return { label: "Arranque livre", className: "security-ok" };
    case "LOCK_PENDING":
      return { label: "Bloqueio pedido", className: "security-warn", note: "Liga-se quando o carro estiver parado e desligado" };
    case "LOCKED":
      return { label: "Arranque bloqueado", className: "security-warn", note: "O motor não volta a pegar até desbloquear" };
    case "UNLOCK_PENDING":
      return { label: "Desbloqueio pedido", className: "security-warn", note: "Aplica-se na próxima ligação do dispositivo" };
    case "OFFLINE":
      return { label: "Sem confirmação", className: "security-unknown", note: "O dispositivo ainda não confirmou o estado" };
    case "FAULT":
      return { label: "Falha", className: "security-alert", note: "Requer verificação" };
    default:
      return { label: "Desconhecido", className: "security-unknown" };
  }
}

export function getVerificationStatus(status?: string | null): StatusBadge {
  switch (status) {
    case "VERIFIED":
      return { label: "Documentação válida", className: "security-ok" };
    case "REJECTED":
      return { label: "Documento rejeitado", className: "security-alert" };
    case "UNDER_REVIEW":
      return { label: "Em análise", className: "security-warn" };
    case "DOCUMENT_SUBMITTED":
      return { label: "Documento recebido", className: "security-warn" };
    default:
      return { label: "Verificação pendente", className: "security-unknown" };
  }
}

export function getCommStatus(lastContactAt: string | null | undefined): StatusBadge {
  if (!lastContactAt) return { label: "Desconhecido", className: "security-unknown" };
  const age = Date.now() - new Date(lastContactAt).getTime();
  if (age < COMM_LOST_MS) return { label: "Recente", className: "security-ok" };
  return { label: "Perdida", className: "security-alert", note: "Sem comunicação há mais de 45 min" };
}

export function getGnssStatus(
  lastGnssAt: string | null | undefined,
  lastContactAt: string | null | undefined,
): StatusBadge {
  if (!lastGnssAt) {
    if (!lastContactAt) return { label: "Desconhecido", className: "security-unknown" };
    return { label: "Sem sinal", className: "security-warn", note: "Dispositivo comunica mas sem posição GNSS" };
  }
  const age = Date.now() - new Date(lastGnssAt).getTime();
  if (age < GNSS_LOST_MS) return { label: "Recente", className: "security-ok" };
  return { label: "Desatualizada", className: "security-warn", note: "Última posição GNSS há mais de 60 min" };
}
