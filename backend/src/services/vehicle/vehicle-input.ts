import { ValidationError } from "../../errors/validation-error";
import { SERIAL_REGEX } from "../../lib/claim-code";

const PLATE_REGEX = /^[A-Z0-9][A-Z0-9 -]{1,14}[A-Z0-9]$/;
const MIN_YEAR = 1900;

export interface VehicleProfileInput {
  brand: string;
  model: string;
  plate: string;
  color?: string | null;
  nickname?: string | null;
  year?: number | null;
  country?: string | null;
}

function requiredText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(`${label} é obrigatório.`);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new ValidationError(`${label} não pode ter mais de ${maxLength} caracteres.`);
  }
  return text;
}

function optionalText(value: unknown, label: string, maxLength: number): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ValidationError(`${label} é inválido.`);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new ValidationError(`${label} não pode ter mais de ${maxLength} caracteres.`);
  }
  return text.length > 0 ? text : null;
}

function parsePlate(value: unknown): string {
  const plate = requiredText(value, "A matrícula", 16).toUpperCase();
  if (!PLATE_REGEX.test(plate)) {
    throw new ValidationError("A matrícula só pode ter letras, números, espaços e hífenes.");
  }
  return plate;
}

function parseYear(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const year = typeof value === "number" ? value : Number(value);
  const maxYear = new Date().getUTCFullYear() + 1;
  if (!Number.isInteger(year) || year < MIN_YEAR || year > maxYear) {
    throw new ValidationError(`O ano deve estar entre ${MIN_YEAR} e ${maxYear}.`);
  }
  return year;
}

export function parseVehicleCreate(body: Record<string, unknown>): VehicleProfileInput {
  return {
    brand: requiredText(body.brand, "A marca", 60),
    model: requiredText(body.model, "O modelo", 60),
    plate: parsePlate(body.plate),
    color: optionalText(body.color, "A cor", 40),
    nickname: optionalText(body.nickname, "A alcunha", 40),
    year: parseYear(body.year),
    country: optionalText(body.country, "O país", 56),
  };
}

// Só os campos presentes no pedido são alterados; o número de série nunca é editável.
export function parseVehicleUpdate(body: Record<string, unknown>): Partial<VehicleProfileInput> {
  const update: Partial<VehicleProfileInput> = {};
  if (body.brand !== undefined) update.brand = requiredText(body.brand, "A marca", 60);
  if (body.model !== undefined) update.model = requiredText(body.model, "O modelo", 60);
  if (body.plate !== undefined) update.plate = parsePlate(body.plate);
  if (body.color !== undefined) update.color = optionalText(body.color, "A cor", 40);
  if (body.nickname !== undefined) update.nickname = optionalText(body.nickname, "A alcunha", 40);
  if (body.year !== undefined) update.year = parseYear(body.year);
  if (body.country !== undefined) update.country = optionalText(body.country, "O país", 56);
  return update;
}

export function parseClaimCredentials(body: Record<string, unknown>): { serial: string; claimCode: string } {
  const serial = typeof body.deviceSerial === "string" ? body.deviceSerial.trim().toUpperCase() : "";
  if (!SERIAL_REGEX.test(serial)) {
    throw new ValidationError("O número de série do dispositivo é obrigatório e tem de ser válido.");
  }
  if (typeof body.claimCode !== "string" || body.claimCode.trim().length === 0) {
    throw new ValidationError("O código de associação é obrigatório.");
  }
  return { serial, claimCode: body.claimCode };
}
