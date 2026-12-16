import { prisma } from "../lib/prisma";
import type { Prisma } from "../generated/prisma/client";

export type AuditAction =
  | "DEVICE_CLAIM"
  | "DEVICE_CLAIM_VALIDATE"
  | "THEFT_DECLARED"
  | "THEFT_CLEARED"
  | "IMMOBILIZER_LOCK_REQUESTED"
  | "IMMOBILIZER_UNLOCK_REQUESTED"
  | "PIN_CHECK"
  | "PIN_CHANGED"
  | "VEHICLE_DELETED"
  | "VEHICLE_DOCUMENT_COMPARED"
  | "EMERGENCY_REPORT"
  | "THEFT_REPORT_SHARED"
  | "PASSWORD_RESET_REQUESTED"
  | "PASSWORD_RESET"
  | "DEVICE_SILENCE_ALERT"
  | "DEVICE_JAMMING_ALERT"
  | "VEHICLE_MODE_CHANGED"
  | "VEHICLE_MODE_ALERT"
  | "DEVICE_SENSOR_ALERT"
  | "PHONE_KEY_REGISTERED"
  | "PHONE_KEY_REVOKED"
  | "GUARDIAN_ADDED"
  | "GUARDIAN_REMOVED"
  | "DURESS_PIN_SET"
  | "DURESS_TRIGGERED"
  | "DURESS_CLEARED"
  | "ALERT_ACKNOWLEDGED"
  | "ALERT_ESCALATED"
  // "Ninguém fica para trás" (ocupante deixado no carro) e notificações push.
  | "OCCUPANT_ALERT_OPENED"
  | "OCCUPANT_ALERT_STEP"
  | "OCCUPANT_ALERT_RESOLVED"
  | "OCCUPANT_ALERT_IGNORED"
  | "OCCUPANT_PROTECTION_CHANGED"
  | "PUSH_TOKEN_REGISTERED"
  | "PUSH_TOKEN_REMOVED"
  // Painel de administração (userId = o administrador que fez a ação).
  | "ADMIN_ACCESS_DENIED"
  | "ADMIN_DEVICE_CREATED"
  | "ADMIN_CLAIM_CODE_ISSUED"
  | "ADMIN_CLAIM_CODE_REVOKED"
  | "ADMIN_USER_SUSPENDED"
  | "ADMIN_USER_REACTIVATED"
  | "ADMIN_USER_EMAIL_VERIFIED"
  | "ADMIN_USER_ROLE_CHANGED"
  | "ADMIN_DEVICE_LOOKUP"
  | "ADMIN_FLEET_VIEWED"
  | "ADMIN_LABEL_PRINTED"
  | "ADMIN_DEVICE_SHIPPED"
  | "ADMIN_DEVICE_RESTOCKED"
  | "ADMIN_LOGIN"
  | "ADMIN_MFA_ENABLED"
  | "INSTALLER_LOGIN"
  | "INSTALLER_LOGOUT"
  | "ADMIN_DEVICE_VIEWED"
  | "ADMIN_DEVICE_DELETED"
  | "ADMIN_VEHICLE_VIEWED"
  | "INSTALLATION_STARTED"
  | "INSTALLATION_TESTED"
  | "INSTALLATION_COMPLETED"
  | "INSTALLATION_CANCELLED"
  | "INSTALLATION_REACTIVATED"
  | "INSTALLATION_CERTIFICATE"
  // Tarefas atribuídas pela administração (Fase 0 do circuito sem papel)
  | "INSTALLATION_ASSIGNED"
  | "INSTALLATION_REASSIGNED"
  | "INSTALLATION_TASK_ACCEPTED"
  | "INSTALLATION_TASK_DECLINED"
  // Circuito sem papel: aceitação pelo cliente e documentos assinados
  | "INSTALLATION_ACCEPTED_BY_CUSTOMER"
  | "INSTALLER_PHOTO_UPDATED"
  | "DOCUMENT_DOWNLOADED"
  | "ORDER_CREATED"
  | "ORDER_PAYMENT_RECORDED"
  | "ORDER_PAID"
  | "ORDER_CANCELLED"
  | "ORDER_DELETED"
  | "PAYMENT_PROOF_UPLOADED"
  | "PRICES_UPDATED"
  | "PAYMENT_DETAILS_UPDATED"
  | "SUBSCRIPTION_STARTED"
  | "SUBSCRIPTION_RENEWED"
  // F7: marcação online
  | "BOOKING_REQUESTED"
  | "BOOKING_CANCELLED"
  | "BOOKING_REMOVED_BY_CUSTOMER"
  | "BOOKING_CONFIRMED"
  | "BOOKING_DECLINED"
  | "ORDER_INVOICE_REFERENCE"
  | "INCIDENT_OPENED"
  | "INCIDENT_ESCALATED"
  | "ADMIN_INCIDENT_NOTE"
  | "ADMIN_INCIDENT_ASSIGNED"
  | "ADMIN_INCIDENT_RESOLVED"
  | "ADMIN_INCIDENT_REOPENED"
  | "ADMIN_LOGOUT"
  | "STAFF_ACCOUNT_CREATED"
  | "STAFF_ACCOUNT_RESET"
  | "ADMIN_INSTALLER_CREATED"
  | "ADMIN_INSTALLER_UPDATED"
  | "ADMIN_INSTALLER_CREDENTIALS_RESET"
  | "INSTALLER_ACCOUNT_SETUP"
  // Fase B: anomalias físicas do dispositivo e visitas de assistência do técnico
  | "DEVICE_ANOMALY_OPENED"
  | "DEVICE_ANOMALY_RESOLVED"
  | "DEVICE_VISIT_REQUESTED"
  | "DEVICE_VISIT_CANCELLED"
  | "DEVICE_VISIT_CONFIRMED"
  | "DEVICE_VISIT_DECLINED"
  | "DEVICE_VISIT_DONE";

export interface AuditEntry {
  action: AuditAction;
  outcome: string;
  userId?: number;
  vehicleId?: number;
  deviceId?: number;
  metadata?: Prisma.InputJsonValue;
}

type AuditClient = Pick<typeof prisma, "auditLog"> | Prisma.TransactionClient;

export async function writeAudit(entry: AuditEntry, client: AuditClient = prisma): Promise<void> {
  await client.auditLog.create({ data: entry });
}

// Para registos fora de uma transação: uma falha na auditoria não pode esconder o resultado da operação.
export async function writeAuditSafely(entry: AuditEntry): Promise<void> {
  try {
    await writeAudit(entry);
  } catch (err) {
    console.error(
      `[SentriX] Falha ao gravar auditoria (${entry.action}):`,
      err instanceof Error ? err.message : String(err),
    );
  }
}
