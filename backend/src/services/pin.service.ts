import bcrypt from "bcrypt";
import { prisma } from "../lib/prisma";
import { ValidationError } from "../errors/validation-error";
import {
  PinAttemptStoreUnavailableError,
  releasePinAttempt,
  reservePinAttempt,
} from "../lib/pin-attempts";

export const PIN_SALT_ROUNDS = 12;
const PIN_REGEX = /^\d{6}$/;

// As tentativas ficam no Redis (lib/pin-attempts.ts), partilhadas por todas as instâncias
// e preservadas quando o servidor reinicia. Sem Redis, a verificação é recusada (falha fechada).
export { PinAttemptStoreUnavailableError as PinCheckUnavailableError };

// Reserva uma tentativa antes do bcrypt; só um PIN certo liberta a reserva deste pedido.
// Devolve o hash verificado, para quem precisar de o comparar ao gravar.
async function verifyWithReservation(
  userId: number,
  pin: string,
  rejected: (message: string) => Error,
): Promise<string> {
  const reservation = await reservePinAttempt(userId);
  if (!reservation.allowed) {
    const minutes = Math.max(1, Math.ceil(reservation.retryAfterMs / 60_000));
    throw rejected(`Demasiadas tentativas. Tente novamente em ${minutes} minuto(s).`);
  }

  let user: { pinHash: string | null } | null;
  try {
    user = await prisma.user.findUnique({ where: { id: userId }, select: { pinHash: true } });
  } catch (error) {
    // Nenhum PIN foi comparado: a reserva não deve gastar uma tentativa.
    await releasePinAttempt(userId, reservation.id);
    throw error;
  }

  if (!user || !user.pinHash) {
    await releasePinAttempt(userId, reservation.id);
    throw new ValidationError("PIN não definido.");
  }

  const valid = await bcrypt.compare(pin, user.pinHash);
  if (!valid) {
    // A reserva fica: conta como tentativa errada até sair da janela.
    throw rejected("PIN incorrecto.");
  }

  await releasePinAttempt(userId, reservation.id);
  return user.pinHash;
}

// A conta já tem PIN: a configuração inicial não o pode substituir (use a alteração do PIN).
export class PinAlreadySetError extends Error {
  constructor() {
    super("O PIN já está definido. Para o alterar, indique o PIN atual.");
    this.name = "PinAlreadySetError";
  }
}

// O PIN atual foi recusado: errado, ou bloqueado por demasiadas tentativas.
export class PinRejectedError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = "PinRejectedError";
  }
}

// Outro pedido alterou o PIN entre a verificação e a gravação: nada foi gravado.
export class PinChangedConcurrentlyError extends Error {
  constructor() {
    super("O PIN foi alterado entretanto. Tente novamente com o PIN atual.");
    this.name = "PinChangedConcurrentlyError";
  }
}

export function validateNewPin(pin: unknown): asserts pin is string {
  if (typeof pin !== "string" || !PIN_REGEX.test(pin)) {
    throw new ValidationError("O PIN deve ter exactamente 6 dígitos.");
  }

  // Reject trivially weak PINs (all same digit)
  if (/^(\d)\1{5}$/.test(pin)) {
    throw new ValidationError("O PIN não pode ser composto por dígitos repetidos.");
  }
}

export class PinService {
  // Só configura o primeiro PIN. A escrita é condicional (pinHash ainda nulo):
  // dois pedidos simultâneos nunca se sobrepõem, e um PIN existente nunca é substituído aqui.
  async setPin(userId: number, pin: string): Promise<void> {
    validateNewPin(pin);

    if (await this.hasPin(userId)) {
      throw new PinAlreadySetError();
    }

    const pinHash = await bcrypt.hash(pin, PIN_SALT_ROUNDS);

    const { count } = await prisma.user.updateMany({
      where: { id: userId, pinHash: null },
      data: { pinHash },
    });

    if (count === 0) {
      throw new PinAlreadySetError();
    }
  }

  // Altera um PIN existente. O PIN atual conta para o mesmo limite de tentativas do resto da aplicação,
  // e a gravação só acontece se o PIN não tiver mudado desde a verificação.
  async changePin(userId: number, currentPin: unknown, newPin: unknown): Promise<void> {
    if (typeof currentPin !== "string" || !PIN_REGEX.test(currentPin)) {
      throw new ValidationError("Indique o PIN atual, com 6 dígitos.");
    }
    validateNewPin(newPin);

    const currentHash = await verifyWithReservation(userId, currentPin, (message) => new PinRejectedError(message));

    if (await bcrypt.compare(newPin, currentHash)) {
      throw new ValidationError("O novo PIN tem de ser diferente do atual.");
    }
    const duress = await prisma.user.findUnique({ where: { id: userId }, select: { duressPinHash: true } });
    if (duress?.duressPinHash && await bcrypt.compare(newPin, duress.duressPinHash)) {
      throw new ValidationError("O novo PIN tem de ser diferente do PIN de coação.");
    }

    const pinHash = await bcrypt.hash(newPin, PIN_SALT_ROUNDS);

    const { count } = await prisma.user.updateMany({
      where: { id: userId, pinHash: currentHash },
      data: { pinHash },
    });

    if (count === 0) {
      throw new PinChangedConcurrentlyError();
    }
  }

  async verifyPin(userId: number, pin: string): Promise<void> {
    if (!PIN_REGEX.test(pin)) {
      throw new ValidationError("PIN inválido.");
    }

    await verifyWithReservation(userId, pin, (message) => new ValidationError(message));
  }

  // PIN de coação: define-o (ou substitui-o) com o PIN normal. Tem de ser diferente do PIN normal.
  async setDuressPin(userId: number, currentPin: unknown, duressPin: unknown): Promise<void> {
    if (typeof currentPin !== "string" || !PIN_REGEX.test(currentPin)) {
      throw new ValidationError("Indique o PIN atual, com 6 dígitos.");
    }
    validateNewPin(duressPin);
    const currentHash = await verifyWithReservation(userId, currentPin, (message) => new PinRejectedError(message));
    if (await bcrypt.compare(duressPin, currentHash)) {
      throw new ValidationError("O PIN de coação tem de ser diferente do PIN normal.");
    }
    const duressPinHash = await bcrypt.hash(duressPin, PIN_SALT_ROUNDS);
    const { count } = await prisma.user.updateMany({ where: { id: userId, pinHash: currentHash }, data: { duressPinHash } });
    if (count === 0) throw new PinChangedConcurrentlyError();
  }

  // É o PIN de coação? Não gasta tentativas: um PIN errado segue para verifyPin, que as conta.
  async isDuressPin(userId: number, pin: unknown): Promise<boolean> {
    if (typeof pin !== "string" || !PIN_REGEX.test(pin)) return false;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { duressPinHash: true } });
    if (!user?.duressPinHash) return false;
    return bcrypt.compare(pin, user.duressPinHash);
  }

  async hasDuressPin(userId: number): Promise<boolean> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { duressPinHash: true } });
    return !!user?.duressPinHash;
  }

  async hasPin(userId: number): Promise<boolean> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { pinHash: true },
    });
    return !!user?.pinHash;
  }
}
