import { rateLimit, type Options } from "express-rate-limit";
import { redisNamespace } from "../lib/redis-namespace";
import { failClosed, redisStore } from "./redis-rate-limit";

// Limites por IP da autenticação, guardados no Redis: são partilhados por todas as instâncias e
// sobrevivem a um reinício. Cada um tem um prefixo próprio, dentro do prefixo do ambiente
// (por exemplo "sentrix:auth_login:"). Base de dados desconhecida: o import falha e o servidor não arranca.
const namespace = redisNamespace();

function authLimit(name: string, options: Pick<Options, "windowMs" | "limit"> & { message: string }) {
  return failClosed(
    rateLimit({
      windowMs: options.windowMs,
      limit: options.limit,
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: false,
      store: redisStore(`${namespace}:${name}:`),
      message: { success: false, message: options.message },
    }),
    name,
  );
}

export const loginRateLimit = authLimit("auth_login", {
  windowMs: 15 * 60 * 1000,
  limit: 14,
  message: "Demasiadas tentativas de autenticação. Tente novamente mais tarde.",
});

// Entrada na administração: mais apertado do que o login da app.
export const adminLoginRateLimit = authLimit("admin_login", {
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: "Demasiadas tentativas de entrada. Tente novamente mais tarde.",
});

// Segundo passo da entrada do /admin (código da app autenticadora): limite próprio, para não gastar o da palavra-passe.
// Cada bilhete aceita no máximo 5 códigos (admin-mfa.service).
export const adminMfaRateLimit = authLimit("admin_mfa_limit", {
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: "Demasiadas tentativas. Aguarde alguns minutos e tente novamente.",
});

export const installerLoginRateLimit = authLimit("installer_login", {
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: "Demasiadas tentativas de entrada. Tente novamente mais tarde.",
});

export const registerRateLimit = authLimit("auth_register", {
  windowMs: 60 * 60 * 1000,
  limit: 12,
  message: "Demasiados pedidos de registo. Tente novamente mais tarde.",
});

export const verifyEmailRateLimit = authLimit("auth_verify_email", {
  windowMs: 15 * 60 * 1000,
  limit: 20,
  message: "Demasiadas tentativas de verificação. Tente novamente mais tarde.",
});

export const resendVerificationRateLimit = authLimit("auth_resend", {
  windowMs: 60 * 60 * 1000,
  limit: 10, // IP limit: above the per-user limit of 7 (6 resends + 1 registration slot)
  message: "Demasiados pedidos de reenvio. Tente novamente mais tarde.",
});

export const googleAuthRateLimit = authLimit("auth_google", {
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: "Demasiadas tentativas de autenticação. Tente novamente mais tarde.",
});

export const unlockRateLimit = authLimit("auth_unlock", {
  windowMs: 15 * 60 * 1000,
  limit: () => Number(process.env.UNLOCK_RATE_LIMIT ?? 10),
  message: "Demasiadas tentativas. Tente novamente mais tarde.",
});

// Recuperação de conta: poucos pedidos de código por IP; mais margem para confirmar (erros de digitação).
export const passwordResetRequestRateLimit = authLimit("auth_pwreset_request", {
  windowMs: 15 * 60 * 1000,
  limit: () => Number(process.env.PWRESET_REQUEST_RATE_LIMIT ?? 5),
  message: "Demasiados pedidos de recuperação. Tente novamente mais tarde.",
});

export const passwordResetConfirmRateLimit = authLimit("auth_pwreset_confirm", {
  windowMs: 15 * 60 * 1000,
  limit: () => Number(process.env.PWRESET_CONFIRM_RATE_LIMIT ?? 15),
  message: "Demasiadas tentativas. Tente novamente mais tarde.",
});

// Limite por IP para a alteração do PIN, independente do limite de tentativas por utilizador.
export const pinChangeRateLimit = authLimit("auth_pin_change", {
  windowMs: 15 * 60 * 1000,
  limit: () => Number(process.env.PIN_CHANGE_RATE_LIMIT ?? 10),
  message: "Demasiadas tentativas de alteração do PIN. Tente novamente mais tarde.",
});
