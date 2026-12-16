import { formatDate } from "../../services/admin";

// Detalhes da auditoria em linguagem simples: cada campo com nome em português e o valor traduzido.
// Campos desconhecidos continuam a aparecer, com o nome derivado do código (nunca se esconde informação).

const FIELD: Record<string, string> = {
  from: "De", to: "Para", version: "Versão do modo", reason: "Motivo", kind: "Tipo", level: "Nível",
  role: "Perfil", via: "Criada por", path: "Endereço pedido", method: "Pedido",
  serial: "Série do dispositivo", days: "Validade do código (dias)", provisioned: "Já preparado",
  reference: "Referência do envio", assigneeId: "Responsável (conta #)", incidentId: "Ocorrência #",
  email: "Email", targetUserId: "Conta #", number: "Número", orderId: "Encomenda #", bookingId: "Marcação #",
  installationId: "Instalação #", installerId: "Instalador (conta #)", code: "Problema", since: "Desde",
  pushed: "Notificações enviadas", emailed: "Email enviado", emails: "Emails enviados", type: "Tipo", keyId: "Chave #",
  silentForMinutes: "Sem comunicar há", codes: "Problemas", visitId: "Visita #", notes: "Notas", phone: "Telefone",
  plate: "Matrícula", preferred: "Período preferido", documentId: "Documento #", severity: "Gravidade",
  warranty: "Garantia", certificate: "Certificado", withPosition: "Com posição", signedBy: "Assinado por",
  signatureSha256: "Assinatura (impressão digital)", fromTask: "A partir de tarefa", pinSet: "PIN definido",
  mime: "Tipo de ficheiro", bytes: "Tamanho", tempC: "Temperatura", alertId: "Alerta #", eventDbId: "Evento #",
  byTemp: "Por temperatura", totalCents: "Total", subscriptionId: "Anuidade #", receipt: "Recibo",
  paymentMethod: "Meio de pagamento", iban: "IBAN", mbwayPhone: "MB WAY", previousIban: "IBAN anterior",
  previousMbwayPhone: "MB WAY anterior", annualCents: "Anuidade", deviceCents: "Dispositivo",
  installationCents: "Instalação", previousAnnualCents: "Anuidade anterior", previousDeviceCents: "Dispositivo anterior",
  previousInstallationCents: "Instalação anterior", platform: "Plataforma", operation: "Operação", route: "Origem",
  paidUntil: "Paga até", recipients: "Destinatários", reportCreated: "Relatório criado", keyIndex: "Chave n.º",
};

const VALUE: Record<string, string> = {
  // modos
  PROTECTED: "Protegido", WORKSHOP: "Oficina", LONG_ABSENCE: "Ausência longa",
  // perfis
  USER: "Cliente", ADMIN: "Administrador", INSTALLER: "Instalador",
  // motivos e tipos
  THEFT: "Roubo declarado", OWNER: "Pedido do dono", SOS: "SOS", LOST: "Comunicação perdida", RECOVERED: "Comunicação recuperada",
  INFO: "Informativo", WARNING: "Aviso", CRITICAL: "Crítico", INTERVENTION: "Intervenção", ENVELOPE: "Envelope cifrado",
  CONTACT_LOST: "Sem contacto com o servidor", MORNING: "Manhã", AFTERNOON: "Tarde", ANY: "Qualquer hora",
  PIN_ALREADY_SET: "PIN já definido",
  // operações protegidas por PIN
  INSTALLATION_ACCEPT: "Aceitar a instalação", IMMOBILIZER_LOCK: "Bloquear o arranque", IMMOBILIZER_UNLOCK: "Desbloquear o arranque",
  THEFT_CLEAR: "Terminar o roubo", PAYMENT_DETAILS: "Dados de pagamento", INSTALLATION_COMPLETE: "Concluir a instalação",
  ADMIN_INCIDENT_RESOLVE: "Fechar ocorrência", ADMIN_SESSION_OPEN: "Abrir a administração", ADMIN_CLAIM_CODE_ISSUE: "Gerar código",
  PHONE_KEY_REVOKE: "Revogar chave do telemóvel", MODE_CHANGE: "Mudar o modo", THEFT_DECLARE: "Declarar roubo",
  // pagamentos e plataformas
  MBWAY: "MB WAY", MB_WAY: "MB WAY", TRANSFER: "Transferência bancária", BANK_TRANSFER: "Transferência bancária",
  MULTIBANCO: "Multibanco", CASH: "Numerário", android: "Android", web: "Browser / iPhone", ios: "iPhone",
};

const label = (k: string) => FIELD[k] ?? k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

function euros(cents: number) {
  return (cents / 100).toLocaleString("pt-PT", { style: "currency", currency: "EUR" });
}

export function formatValue(key: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Sim" : "Não";
  if (Array.isArray(v)) return v.length ? v.map((x) => formatValue(key, x)).join(", ") : "—";
  if (typeof v === "number") {
    if (key.endsWith("Cents")) return euros(v);
    if (key === "bytes") return v >= 1024 * 1024 ? `${(v / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`;
    if (key === "tempC") return `${v.toLocaleString("pt-PT")} °C`;
    if (key === "silentForMinutes") return v >= 60 ? `${Math.floor(v / 60)} h ${v % 60} min` : `${v} min`;
    return v.toLocaleString("pt-PT");
  }
  if (typeof v === "string") {
    if (VALUE[v]) return VALUE[v];
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return formatDate(v);
    if (/^[0-9a-f]{40,}$/i.test(v)) return `${v.slice(0, 12)}…`;
    return v;
  }
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Frase curta para as ações mais comuns (o que aconteceu, numa linha). */
export function auditSummary(action: string, m: Record<string, unknown>): string | null {
  const f = (k: string) => formatValue(k, m[k]);
  switch (action) {
    case "VEHICLE_MODE_CHANGED": return `O modo passou de ${f("from")} para ${f("to")}.`;
    case "ADMIN_USER_ROLE_CHANGED": return `O perfil passou de ${f("from")} para ${f("to")}.`;
    case "IMMOBILIZER_LOCK_REQUESTED": return `Pedido de bloqueio do arranque (${f("reason").toLowerCase()}).`;
    case "IMMOBILIZER_UNLOCK_REQUESTED": return `Pedido de desbloqueio do arranque (${f("reason").toLowerCase()}).`;
    case "PIN_CHECK": return m.operation ? `PIN pedido para: ${f("operation").toLowerCase()}.` : null;
    case "DEVICE_SILENCE_ALERT": return m.kind ? `${f("kind")}.` : null;
    case "EMERGENCY_REPORT": return m.kind ? `Relatório de ${f("kind") === "SOS" ? "SOS" : "roubo"}.` : null;
    case "PRICES_UPDATED": return `Preços: dispositivo ${f("deviceCents")}, instalação ${f("installationCents")}, anuidade ${f("annualCents")}.`;
    case "ORDER_PAID": return `Encomenda ${f("number")} paga por ${f("paymentMethod")}.`;
    default: return null;
  }
}

/** Campos a mostrar, pela ordem do registo. */
// "De" vem sempre antes de "Para", e os valores anteriores antes dos novos; o resto mantém a ordem do registo.
const FIRST = ["from", "to"];
export function auditFields(m: Record<string, unknown>): { key: string; label: string; value: string }[] {
  const entries = Object.entries(m).sort(([a], [b]) => {
    const ia = FIRST.indexOf(a), ib = FIRST.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    const pa = a.startsWith("previous") ? 0 : 1, pb = b.startsWith("previous") ? 0 : 1;
    return pa - pb;
  });
  return entries.map(([k, v]) => ({
    key: k,
    label: k === "email" && typeof v === "boolean" ? "Email enviado" : label(k),
    value: formatValue(k, v),
  }));
}
