export type DeviceClaimErrorCode =
  | "CLAIM_INVALID"
  | "CLAIM_USED"
  | "CLAIM_EXPIRED"
  | "DEVICE_ALREADY_ASSOCIATED"
  | "PLATE_TAKEN";

const DETAILS: Record<DeviceClaimErrorCode, { status: number; message: string }> = {
  // A mesma resposta para série inexistente e código errado: não revela que dispositivos existem.
  CLAIM_INVALID: { status: 403, message: "Número de série ou código de associação inválidos." },
  // Os restantes só são devolvidos a quem já provou conhecer o código correto.
  CLAIM_USED: { status: 409, message: "Este código de associação já foi utilizado." },
  CLAIM_EXPIRED: { status: 403, message: "Este código de associação expirou." },
  DEVICE_ALREADY_ASSOCIATED: { status: 409, message: "Este dispositivo já está associado a um veículo." },
  PLATE_TAKEN: { status: 409, message: "Já existe um veículo registado com esta matrícula." },
};

export class DeviceClaimError extends Error {
  readonly status: number;

  constructor(readonly code: DeviceClaimErrorCode) {
    super(DETAILS[code].message);
    this.name = "DeviceClaimError";
    this.status = DETAILS[code].status;
  }
}
