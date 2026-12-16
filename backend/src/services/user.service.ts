import bcrypt from "bcrypt";
import { UserRepository } from "../repositories/user.repository";
import { createSessionToken } from "../lib/session-tokens";
import { Prisma } from "../generated/prisma/client";
import { ValidationError } from "../errors/validation-error";
import { AccountSuspendedError } from "../errors/account-suspended-error";
import { isInstallerEmail } from "../lib/installer-email";

const NAME_MAX_LENGTH = 200;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_BYTES = 72;

// Accepts Portuguese (+351 9XXXXXXXX) and international (+XXXXXXXXXXX, 7-15 digits)
const PHONE_REGEX = /^\+\d{7,15}$/;

// Palavras-passe que aparecem no topo das listas de fugas de dados (comparadas sem maiúsculas nem espaços).
const COMMON_PASSWORDS = new Set([
  "12345678", "123456789", "1234567890", "87654321", "11111111", "00000000", "12341234", "11223344",
  "password", "password1", "password123", "passw0rd", "qwertyui", "qwerty123", "qwertyuiop", "azertyui",
  "abcdefgh", "abcd1234", "iloveyou", "sunshine", "princess", "football", "benfica1", "sporting",
  "portugal", "portugal1", "palavrapasse", "sentrix1", "sentrix123", "sentrixguard", "admin123", "welcome1",
]);

// Regras da palavra-passe (registo, recuperação de conta e instaladores): 8 a 72 bytes, sem as óbvias e sem
// repetir o email. Sem regras de "uma maiúscula e um símbolo": tamanho e originalidade protegem mais.
export function validateNewPassword(password: unknown, email?: string): string {
  if (typeof password !== "string" || password.length === 0) {
    throw new ValidationError("A palavra-passe é obrigatória.");
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new ValidationError(`A palavra-passe deve ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`);
  }
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) {
    throw new ValidationError("A palavra-passe é demasiado longa.");
  }
  const plain = password.toLowerCase().replace(/\s+/g, "");
  const local = (email ?? "").toLowerCase().split("@")[0] ?? "";
  if (COMMON_PASSWORDS.has(plain) || /^(.)\1+$/.test(plain) || (local.length >= 4 && plain.includes(local))) {
    throw new ValidationError("Essa palavra-passe é fácil de adivinhar. Escolha outra, por exemplo três palavras soltas.");
  }
  return password;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX_LENGTH = 254;

/**
 * Email do contacto de emergência: obrigatório, formato válido e diferente do email da conta (o relatório de
 * roubo tem de chegar a outra pessoa). Devolve-o em minúsculas e sem espaços.
 */
export function validateEmergencyEmail(value: unknown, accountEmail: string): string {
  if (!isNonEmptyString(value)) {
    throw new ValidationError("O email de emergência é obrigatório.");
  }
  const email = value.trim().toLowerCase();
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_REGEX.test(email)) {
    throw new ValidationError("O formato do email de emergência é inválido.");
  }
  if (email === accountEmail.trim().toLowerCase()) {
    throw new ValidationError("O email de emergência tem de ser de outra pessoa (diferente do email da conta).");
  }
  return email;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validatePhone(value: unknown, fieldLabel: string): string {
  if (!isNonEmptyString(value)) {
    throw new ValidationError(`O ${fieldLabel} é obrigatório.`);
  }
  const phone = (value as string).trim();
  if (!PHONE_REGEX.test(phone)) {
    throw new ValidationError(
      `O ${fieldLabel} deve estar no formato internacional (+351XXXXXXXXX).`,
    );
  }
  return phone;
}

export class UserService {
  private userRepository: UserRepository;

  constructor() {
    this.userRepository = new UserRepository();
  }

  async register(
    name: string,
    email: string,
    password: string,
    phone: string,
    phoneEmergency: string,
    // Opcional só no tipo (scripts antigos): sem ele, validateEmergencyEmail recusa o registo.
    emergencyEmail?: unknown,
  ) {
    if (!isNonEmptyString(name)) {
      throw new ValidationError("O nome é obrigatório.");
    }
    const trimmedName = name.trim();
    if (trimmedName.length > NAME_MAX_LENGTH) {
      throw new ValidationError(`O nome não pode ter mais de ${NAME_MAX_LENGTH} caracteres.`);
    }

    if (!isNonEmptyString(email)) {
      throw new ValidationError("O email é obrigatório.");
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      throw new ValidationError("O formato do email é inválido.");
    }
    // Domínio reservado às contas de instalador (criadas pela administração).
    if (isInstallerEmail(normalizedEmail)) {
      throw new ValidationError("Este email está reservado. Use o seu email pessoal.");
    }

    validateNewPassword(password, normalizedEmail);

    const validatedPhone = validatePhone(phone, "telefone do proprietário");
    const validatedPhoneEmergency = validatePhone(phoneEmergency, "telefone de emergência");
    const validatedEmergencyEmail = validateEmergencyEmail(emergencyEmail, normalizedEmail);

    const existingUser = await this.userRepository.findByEmail(normalizedEmail);
    if (existingUser) {
      // Generic message to avoid email enumeration
      throw new ValidationError("Não foi possível criar a conta. Verifique os dados e tente novamente.");
    }

    const passwordHash = await bcrypt.hash(password, 12);

    try {
      const user = await this.userRepository.create({
        name: trimmedName,
        email: normalizedEmail,
        passwordHash,
        phone: validatedPhone,
        phoneEmergency: validatedPhoneEmergency,
        emergencyEmail: validatedEmergencyEmail,
        authProvider: "email",
      });
      return user;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ValidationError("Não foi possível criar a conta. Verifique os dados e tente novamente.");
      }
      throw error;
    }
  }

  async registerGoogleUser(data: {
    name: string;
    email: string;
    googleId: string;
    phone: string;
    phoneEmergency: string;
    emergencyEmail: unknown;
  }) {
    const validatedPhone = validatePhone(data.phone, "telefone do proprietário");
    const validatedPhoneEmergency = validatePhone(data.phoneEmergency, "telefone de emergência");
    if (isInstallerEmail(data.email)) {
      throw new ValidationError("Este email está reservado. Use o seu email pessoal.");
    }
    const validatedEmergencyEmail = validateEmergencyEmail(data.emergencyEmail, data.email);

    try {
      return await this.userRepository.create({
        name: data.name.trim(),
        email: data.email.trim().toLowerCase(),
        googleId: data.googleId,
        phone: validatedPhone,
        phoneEmergency: validatedPhoneEmergency,
        emergencyEmail: validatedEmergencyEmail,
        authProvider: "google",
        // emailVerified set to true for Google accounts (Google already verified)
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ValidationError("Não foi possível criar a conta. Verifique os dados e tente novamente.");
      }
      throw error;
    }
  }

  async login(email: string, password: string) {
    if (!isNonEmptyString(email)) {
      throw new ValidationError("Email ou palavra-passe inválidos.");
    }
    if (typeof password !== "string" || password.length === 0) {
      throw new ValidationError("Email ou palavra-passe inválidos.");
    }

    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.userRepository.findByEmail(normalizedEmail);

    if (!user) {
      throw new ValidationError("Email ou palavra-passe inválidos.");
    }

    if (!user.passwordHash) {
      // Google-only account: no password set
      throw new ValidationError("Email ou palavra-passe inválidos.");
    }

    const passwordIsValid = await bcrypt.compare(password, user.passwordHash);
    if (!passwordIsValid) {
      throw new ValidationError("Email ou palavra-passe inválidos.");
    }

    if (user.suspendedAt) {
      throw new AccountSuspendedError();
    }

    // Contas da equipa não entram na app de cliente. A resposta é igual à de uma palavra-passe errada:
    // quem tenha a palavra-passe não fica a saber que a conta existe nem que é da equipa.
    if (user.role !== "USER") {
      throw new ValidationError("Email ou palavra-passe inválidos.");
    }

    // Login real: cria a sessão (prazo absoluto de 7 dias) e o primeiro token.
    const token = await createSessionToken(user.id);
    return { user, token };
  }

  async getUserById(id: number) {
    const user = await this.userRepository.findById(id);
    if (!user) {
      throw new ValidationError("Utilizador não encontrado.");
    }
    return user;
  }

  async completeProfile(
    userId: number,
    phone: string,
    phoneEmergency: string,
  ) {
    const validatedPhone = validatePhone(phone, "telefone do proprietário");
    const validatedPhoneEmergency = validatePhone(phoneEmergency, "telefone de emergência");
    return this.userRepository.updateById(userId, {
      phone: validatedPhone,
      phoneEmergency: validatedPhoneEmergency,
    });
  }

  /** Define ou muda o email do contacto de emergência (contas antigas: pedido no próximo login). */
  async setEmergencyEmail(userId: number, emergencyEmail: unknown) {
    const user = await this.getUserById(userId);
    const validated = validateEmergencyEmail(emergencyEmail, user.email);
    return this.userRepository.updateById(userId, { emergencyEmail: validated });
  }
}
