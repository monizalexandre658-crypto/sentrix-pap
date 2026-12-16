import type { EventSource } from "../types/vehicle";

const EVENT_TYPE_LABELS: Record<string, string> = {
  GNSS_LOST: "Sinal GNSS perdido",
  GNSS_RECOVERED: "Sinal GNSS recuperado",
  MOVEMENT_DETECTED: "Movimento detetado",
  IGNITION_ON: "Ignição ligada",
  IGNITION_OFF: "Ignição desligada",
  GEOFENCE_EXIT: "Saída de zona",
  GEOFENCE_ENTRY: "Entrada em zona",
  OWNER_AUTHORIZED: "Proprietário autorizado",
  OWNER_NOT_AUTHORIZED: "Proprietário não autorizado",
  TAMPER_DETECTED: "Adulteração detetada",
  POWER_LOST: "Alimentação perdida",
  POWER_RECOVERED: "Alimentação recuperada",
  COMMUNICATION_LOST: "Comunicação perdida",
  COMMUNICATION_RECOVERED: "Comunicação recuperada",
  BACKUP_ACTIVE: "Bateria de reserva ativa",
  THEFT_BUTTON: "Roubo declarado",
  THEFT_CLEARED: "Declaração de roubo terminada",
  TRUST_STATE_CHANGED: "Estado de confiança alterado",
  JAMMING_SUSPECTED: "Bloqueio de sinal suspeito",
  JAMMING_CLEARED: "Bloqueio de sinal terminado",
  MODE_CHANGED: "Modo alterado",
  ACCESS_SUSPECTED: "Possível abertura do veículo",
  OBD_SESSION_DETECTED: "Diagnóstico pela ficha OBD",
  IGNITION_WITHOUT_KEY: "Ignição sem a chave do telemóvel",
  PHONE_FORGOTTEN: "Telemóvel esquecido no carro",
  PHONE_LEFT_MOVING: "Telemóvel afastou-se em andamento",
  RELAY_SUSPECTED: "Possível retransmissão do sinal da chave",
  MOVING_WITHOUT_KEY: "Em movimento sem a chave do telemóvel",
  OCCUPANT_LEFT_BEHIND: "Alguém ficou dentro do carro",
  OCCUPANT_CLEARED: "Já não há ninguém no carro",
  IMMOBILIZER_REQUESTED: "Bloqueio do arranque pedido",
  IMMOBILIZER_LOCKED: "Arranque bloqueado",
  IMMOBILIZER_UNLOCKED: "Arranque desbloqueado",
};

export const EVENT_SOURCE_LABELS: Record<EventSource, string> = {
  DEVICE: "Dispositivo",
  SERVER: "Servidor",
  USER: "Utilizador",
  SYSTEM: "Sistema",
};

export function getEventLabel(type: string): string {
  return EVENT_TYPE_LABELS[type] ?? type;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Data indisponível";
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" }).format(date);
}
