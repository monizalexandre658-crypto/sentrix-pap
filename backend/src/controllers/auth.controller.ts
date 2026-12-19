import { Request, Response } from "express";
import { UserService } from "../services/user.service";
import { EmailVerificationService } from "../services/email-verification.service";
import { EmailService } from "../services/email.service";
import {
  PinService,
  PinAlreadySetError,
  PinRejectedError,
  PinChangedConcurrentlyError,
  PinCheckUnavailableError,
} from "../services/pin.service";
import { writeAuditSafely } from "../services/audit.service";
import { GoogleAuthService } from "../services/google-auth.service";
import { buildPasswordChangedEmail, PasswordResetService, PasswordResetUnavailableError } from "../services/password-reset.service";
import { OutboxService } from "../services/outbox.service";
import { publicAppOrigin } from "../services/report/theft-share.service";
import { ValidationError } from "../errors/validation-error";
import { AccountSuspendedError } from "../errors/account-suspended-error";
import { StaffAccountError } from "../errors/staff-account-error";
import { TransientError } from "../errors/transient-error";
import { SmtpDeliveryError } from "../errors/smtp-delivery-error";
import { readTokenForUnlock, SessionUnlockUnavailableError } from "../lib/jwt";
import {
  createSessionToken,
  peekSession,
  prepareUnlockToken,
  rotateSessionJti,
  SessionStoreUnavailableError,
} from "../lib/session-tokens";
import { createVerifyWaitToken, readVerifyWaitToken } from "../lib/verify-wait";

function safeUser(user: Record<string, unknown>) {
  // O hash do PIN de coação também nunca sai do servidor (antes saía em /me, no login e no Google).
  const { passwordHash, pinHash, duressPinHash, ...safe } = user;
  void passwordHash; void pinHash; void duressPinHash;
  return safe;
}

// Link do botão do email. Vai a seguir ao # para o código nunca chegar aos registos dos servidores.
function confirmUrl(userId: number, code: string): string {
  return `${publicAppOrigin()}/#confirmar=${userId}.${code}`;
}

export class AuthController {
  private userService = new UserService();
  private emailVerificationService = new EmailVerificationService();
  private emailService = new EmailService();
  private pinService = new PinService();
  private googleAuthService = new GoogleAuthService();
  private passwordResetService = new PasswordResetService();

  // POST /api/auth/register
  async register(req: Request, res: Response) {
    try {
      const { name, email, password, phone, phoneEmergency, emergencyEmail } = req.body;

      const user = await this.userService.register(
        name, email, password, phone, phoneEmergency, emergencyEmail,
      );

      // Generate and send verification code
      const { code, codeId } = await this.emailVerificationService.createCode(user.id);

      // Step 1: Send the email.  The outcome is classified by EmailService.
      let smtpErr: SmtpDeliveryError | null = null;
      try {
        await this.emailService.sendVerificationCode(user.email, user.name, code, confirmUrl(user.id, code));
      } catch (raw) {
        smtpErr = raw instanceof SmtpDeliveryError
          ? raw
          : new SmtpDeliveryError("Erro desconhecido no envio.", true);
      }

      if (smtpErr !== null) {
        if (!smtpErr.uncertain) {
          // Definitive pre-acceptance failure — safe to remove the code slot.
          await this.emailVerificationService.rollbackCode(codeId).catch((rollbackErr: unknown) => {
            console.error(
              "[rollbackCode] codeId=%d não removido após falha SMTP definitiva (%s): %s",
              codeId, smtpErr!.originalCode ?? "?",
              rollbackErr instanceof Error ? rollbackErr.message : rollbackErr,
            );
          });
        } else {
          // Uncertain: the server may have accepted the message.  Keep the code
          // so the user can verify if the email arrives.  It expires in 10 min.
          console.error(
            "[smtp-uncertain] codeId=%d código mantido (expiração em 10 min): %s",
            codeId, smtpErr.message,
          );
        }
        return res.status(201).json({
          success: true,
          requiresVerification: true,
          emailSent: false,
          uncertain: smtpErr.uncertain,
          message: smtpErr.uncertain
            ? "Conta criada. Não foi possível confirmar se o email foi enviado. " +
              "O código permanece activo por 10 minutos — tente verificar ou reenvie."
            : "Conta criada. Não foi possível enviar o email de verificação. " +
              "Utilize a opção de reenvio para tentar novamente.",
          userId: user.id,
          waitToken: createVerifyWaitToken(user.id),
        });
      }

      // Step 2: SMTP accepted — invalidate previous codes (best-effort).
      // A DB failure here must NOT roll back the sent code: the user already
      // received the email.  Previous codes remain valid but expire in ≤10 min.
      try {
        await this.emailVerificationService.invalidatePreviousCodes(user.id, codeId);
      } catch (dbErr: unknown) {
        console.error(
          "[invalidatePreviousCodes] userId=%d codeId=%d falhou após SMTP aceite: %s",
          user.id, codeId, dbErr instanceof Error ? dbErr.message : dbErr,
        );
      }

      return res.status(201).json({
        success: true,
        requiresVerification: true,
        emailSent: true,
        message: "Conta criada. Verifique o seu email para activar a conta.",
        userId: user.id,
        waitToken: createVerifyWaitToken(user.id),
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      if (error instanceof TransientError) {
        return res.status(503).json({ success: false, message: error.message });
      }
      console.error("Erro no registo:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/verify-email
  async verifyEmail(req: Request, res: Response) {
    try {
      const { userId, code } = req.body;

      if (!userId || typeof userId !== "number") {
        return res.status(400).json({ success: false, message: "userId inválido." });
      }

      await this.emailVerificationService.verifyCode(userId, code);

      // Send confirmation email (best-effort — don't fail the response if it errors)
      const user = await this.userService.getUserById(userId);
      this.emailService.sendAccountConfirmed(user.email, user.name).catch(() => {});

      return res.status(200).json({
        success: true,
        requiresPin: !user.pinHash,
        message: "Email verificado com sucesso.",
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      if (error instanceof TransientError) {
        return res.status(503).json({ success: false, message: error.message });
      }
      console.error("Erro na verificação de email:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/verification-status
  // O ecrã de espera pergunta se o email já foi confirmado (por exemplo, pelo botão do email noutro aparelho).
  async verificationStatus(req: Request, res: Response) {
    const userId = readVerifyWaitToken(req.body?.waitToken);
    if (userId === null) {
      return res.status(400).json({ success: false, message: "Pedido inválido ou expirado." });
    }
    try {
      const user = await this.userService.getUserById(userId);
      return res.status(200).json({ success: true, verified: user.emailVerified === true });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: "Pedido inválido ou expirado." });
      }
      console.error("Erro no estado da verificação:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/resend-verification
  // Accepts optional header X-Idempotency-Key to prevent duplicate sends.
  // If the same key is received within 10 minutes for the same user, the
  // existing active code is preserved and no new slot is consumed.
  async resendVerification(req: Request, res: Response) {
    try {
      const { userId } = req.body;

      if (!userId || typeof userId !== "number") {
        return res.status(400).json({ success: false, message: "userId inválido." });
      }

      const user = await this.userService.getUserById(userId);

      if (user.emailVerified) {
        return res.status(400).json({ success: false, message: "O email já foi verificado." });
      }

      // Idempotency key: supplied by client or generated per request.
      // Must be scoped to this userId — never reused across users.
      const rawKey = req.headers["x-idempotency-key"];
      const idempotencyKey = (typeof rawKey === "string" && rawKey.length > 0)
        ? `${userId}:${rawKey.slice(0, 128)}`
        : `${userId}:${Date.now()}`;

      const { code, codeId, wasIdempotent } =
        await this.emailVerificationService.createResendCode(userId, idempotencyKey);

      if (wasIdempotent) {
        // Repeated request within the idempotency window — no new code was created.
        return res.status(200).json({
          success: true,
          idempotent: true,
          message: "Pedido já registado. O código anterior permanece activo.",
        });
      }

      // Step 1: Send the email — classify the SMTP outcome.
      let smtpErr: SmtpDeliveryError | null = null;
      try {
        await this.emailService.sendVerificationCode(user.email, user.name, code, confirmUrl(user.id, code));
      } catch (raw) {
        smtpErr = raw instanceof SmtpDeliveryError
          ? raw
          : new SmtpDeliveryError("Erro desconhecido no envio.", true);
      }

      if (smtpErr !== null) {
        if (!smtpErr.uncertain) {
          // Definitive failure — safe to free the slot so the user can retry.
          await this.emailVerificationService.rollbackCode(codeId).catch((rollbackErr: unknown) => {
            console.error(
              "[rollbackCode] codeId=%d não removido após falha SMTP definitiva no reenvio (%s): %s",
              codeId, smtpErr!.originalCode ?? "?",
              rollbackErr instanceof Error ? rollbackErr.message : rollbackErr,
            );
          });
        } else {
          // Uncertain — code stays active; user can verify if email arrives.
          console.error(
            "[smtp-uncertain] reenvio codeId=%d código mantido (expiração em 10 min): %s",
            codeId, smtpErr.message,
          );
        }
        return res.status(503).json({
          success: false,
          uncertain: smtpErr.uncertain,
          message: smtpErr.uncertain
            ? "Não foi possível confirmar se o email foi enviado. O código permanece activo por 10 minutos."
            : "O serviço de email não está disponível. Tente novamente mais tarde.",
        });
      }

      // Step 2: SMTP accepted — best-effort invalidation of previous codes.
      try {
        await this.emailVerificationService.invalidatePreviousCodes(userId, codeId);
      } catch (dbErr: unknown) {
        console.error(
          "[invalidatePreviousCodes] userId=%d codeId=%d (reenvio) falhou após SMTP aceite: %s",
          userId, codeId, dbErr instanceof Error ? dbErr.message : dbErr,
        );
      }

      return res.status(200).json({ success: true, message: "Código de verificação reenviado." });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      if (error instanceof TransientError) {
        return res.status(503).json({ success: false, message: error.message });
      }
      console.error("Erro no reenvio:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/unlock: a sessão expirou há pouco e o utilizador continua com o PIN.
  async unlock(req: Request, res: Response) {
    try {
      const [type, token] = (req.headers.authorization ?? "").split(" ");
      if (type !== "Bearer" || !token) throw new SessionUnlockUnavailableError();

      // 1-2. Assinatura HS256, token já expirado e com todos os campos de sessão.
      const claims = readTokenForUnlock(token);
      const userId = claims.userId;

      // 3. Leitura prévia (sem escrita): um token inválido não chega a gastar tentativas de PIN.
      const check = await peekSession(claims);
      if (!check.ok) throw new SessionUnlockUnavailableError(check.reason);

      // 4. A conta tem de continuar ativa e com PIN.
      const user = await this.userService.getUserById(userId).catch(() => null);
      if (!user || !user.emailVerified || user.suspendedAt || user.role !== "USER" || !(await this.pinService.hasPin(userId))) {
        throw new SessionUnlockUnavailableError("ACCOUNT_NOT_ELIGIBLE");
      }

      // 5. PIN (reservas da V2). O token ainda não foi consumido: um PIN errado não o gasta.
      const { pin } = req.body ?? {};
      await this.pinService.verifyPin(userId, typeof pin === "string" ? pin : "");

      // 6. O token novo é assinado ANTES da troca: depois dela, só a entrega pode falhar.
      const prepared = prepareUnlockToken(claims, check);
      if (!prepared) throw new SessionUnlockUnavailableError("SESSION_ENDING");

      // 7. Troca atómica do currentJti. Só um pedido por token a consegue fazer.
      //    Se a resposta se perder depois disto, o token anterior já não serve (sem reversão).
      const rotation = await rotateSessionJti(claims, prepared.jti, prepared.expMs);
      if (rotation !== "OK") throw new SessionUnlockUnavailableError(rotation);

      return res.status(200).json({ success: true, token: prepared.token });
    } catch (error) {
      if (error instanceof SessionUnlockUnavailableError) {
        // Só o motivo (código) vai para o log; nunca o token nem o PIN.
        console.warn(`[SentriX] Desbloqueio recusado: ${error.reason}`);
        return res.status(401).json({ success: false, code: "UNLOCK_UNAVAILABLE", message: error.message });
      }
      if (error instanceof SessionStoreUnavailableError) {
        return res.status(503).json({ success: false, code: "SESSION_STORE_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      }
      // Sem Redis não há contador de tentativas: o PIN não é verificado e não se emite token.
      if (error instanceof PinCheckUnavailableError) {
        return res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      }
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      console.error("Erro ao continuar a sessão:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/set-pin  (requires authMiddleware)
  async setPin(req: Request, res: Response) {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return res.status(401).json({ success: false, message: "Não autenticado." });
      }

      const user = await this.userService.getUserById(userId);
      if (!user.emailVerified) {
        return res.status(403).json({
          success: false,
          message: "O email deve ser verificado antes de definir o PIN.",
        });
      }

      const { pin } = req.body ?? {};
      try {
        await this.pinService.setPin(userId, pin);
      } catch (error) {
        if (error instanceof PinAlreadySetError) {
          // Tentativa de substituir um PIN existente pelo caminho da configuração inicial.
          await writeAuditSafely({
            action: "PIN_CHANGED",
            outcome: "REJECTED",
            userId,
            metadata: { route: "set-pin", reason: "PIN_ALREADY_SET" },
          });
          return res.status(409).json({ success: false, code: "PIN_ALREADY_SET", message: error.message });
        }
        throw error;
      }

      return res.status(200).json({ success: true, message: "PIN definido com sucesso." });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      console.error("Erro ao definir PIN:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/change-pin  (requires authMiddleware; conta verificada e com PIN)
  async changePin(req: Request, res: Response) {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ success: false, message: "Não autenticado." });
    }

    const { currentPin, newPin } = req.body ?? {};

    try {
      await this.pinService.changePin(userId, currentPin, newPin);
      await writeAuditSafely({ action: "PIN_CHANGED", outcome: "OK", userId, metadata: { route: "change-pin" } });
      return res.status(200).json({ success: true, message: "PIN alterado com sucesso." });
    } catch (error) {
      if (error instanceof PinRejectedError) {
        await writeAuditSafely({
          action: "PIN_CHANGED",
          outcome: "REJECTED",
          userId,
          metadata: { route: "change-pin", reason: error.message.startsWith("Demasiadas") ? "LOCKED" : "WRONG_CURRENT_PIN" },
        });
        return res.status(403).json({ success: false, code: "PIN_REJECTED", message: error.message });
      }
      if (error instanceof PinCheckUnavailableError) {
        return res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      }
      if (error instanceof PinChangedConcurrentlyError) {
        await writeAuditSafely({
          action: "PIN_CHANGED",
          outcome: "REJECTED",
          userId,
          metadata: { route: "change-pin", reason: "CHANGED_CONCURRENTLY" },
        });
        return res.status(409).json({ success: false, code: "PIN_CHANGED_CONCURRENTLY", message: error.message });
      }
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      console.error("Erro ao alterar PIN:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/complete-profile  (requires authMiddleware)
  async completeProfile(req: Request, res: Response) {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return res.status(401).json({ success: false, message: "Não autenticado." });
      }

      const { phone, phoneEmergency } = req.body;
      const user = await this.userService.completeProfile(userId, phone, phoneEmergency);

      return res.status(200).json({
        success: true,
        message: "Perfil actualizado.",
        user: safeUser(user as unknown as Record<string, unknown>),
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      console.error("Erro ao completar perfil:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/emergency-email  (requires authMiddleware)
  async setEmergencyEmail(req: Request, res: Response) {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return res.status(401).json({ success: false, message: "Não autenticado." });
      }
      const user = await this.userService.setEmergencyEmail(userId, (req.body ?? {}).emergencyEmail);
      return res.status(200).json({
        success: true,
        message: "Email de emergência guardado.",
        user: safeUser(user as unknown as Record<string, unknown>),
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      console.error("Erro ao guardar o email de emergência:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/login
  async login(req: Request, res: Response) {
    try {
      const { email, password } = req.body;
      const result = await this.userService.login(email, password);

      const safeUserData = safeUser(result.user as unknown as Record<string, unknown>);

      return res.status(200).json({
        success: true,
        message: "Login realizado com sucesso.",
        token: result.token,
        user: safeUserData,
        requiresVerification: !result.user.emailVerified,
        requiresPin: !result.user.pinHash,
      });
    } catch (error) {
      if (error instanceof AccountSuspendedError || error instanceof StaffAccountError) {
        return res.status(403).json({ success: false, code: error.code, message: error.message });
      }
      if (error instanceof ValidationError) {
        return res.status(401).json({ success: false, message: error.message });
      }
      if (error instanceof SessionStoreUnavailableError) {
        return res.status(503).json({ success: false, code: "SESSION_STORE_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      }
      console.error("Erro no login:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/google
  async googleAuth(req: Request, res: Response) {
    try {
      const { idToken, phone, phoneEmergency, emergencyEmail } = req.body;

      if (!idToken || typeof idToken !== "string") {
        return res.status(400).json({ success: false, message: "ID token inválido." });
      }

      const payload = await this.googleAuthService.verifyIdToken(idToken);

      const { sub: googleId, email, name, email_verified } = payload;

      if (!email_verified) {
        return res.status(400).json({
          success: false,
          message: "O email Google não está verificado.",
        });
      }

      // Look for existing account
      let user = await this.userService["userRepository"].findByGoogleId(googleId!);

      if (!user) {
        // Check if email already registered via password
        const existing = await this.userService["userRepository"].findByEmail(email!.toLowerCase());
        if (existing) {
          return res.status(409).json({
            success: false,
            message: "Já existe uma conta com este email. Inicie sessão com palavra-passe.",
          });
        }

        // New Google user — requires phone numbers and the emergency contact's email
        if (!phone || !phoneEmergency || !emergencyEmail) {
          return res.status(200).json({
            success: true,
            requiresProfile: true,
            message: "Complete o seu perfil para continuar.",
            googleId,
            email,
            name,
          });
        }

        user = await this.userService.registerGoogleUser({
          name: name ?? email!.split("@")[0],
          email: email!,
          googleId: googleId!,
          phone,
          phoneEmergency,
          emergencyEmail,
        });

        // Mark as email-verified (Google already verified it)
        await this.userService["userRepository"].updateById(user.id, { emailVerified: true });
        user = await this.userService.getUserById(user.id);
      }

      if (user.suspendedAt) throw new AccountSuspendedError();
      // Conta da equipa: recusada sem dizer porquê (não revela que a conta é da equipa).
      if (user.role !== "USER") throw new ValidationError("Não foi possível entrar com esta conta Google.");

      // Login real: cria a sessão (prazo absoluto de 7 dias) e o primeiro token.
      const token = await createSessionToken(user.id);
      const safeUserData = safeUser(user as unknown as Record<string, unknown>);

      return res.status(200).json({
        success: true,
        token,
        user: safeUserData,
        requiresPin: !user.pinHash,
        requiresProfile: !user.phone,
      });
    } catch (error) {
      if (error instanceof AccountSuspendedError || error instanceof StaffAccountError) {
        return res.status(403).json({ success: false, code: error.code, message: error.message });
      }
      if (error instanceof ValidationError) {
        return res.status(400).json({ success: false, message: error.message });
      }
      if (error instanceof SessionStoreUnavailableError) {
        return res.status(503).json({ success: false, code: "SESSION_STORE_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      }
      console.error("Erro no Google auth:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/password-reset/request
  // Resposta sempre igual quando o pedido é válido: não revela se o email tem conta.
  async requestPasswordReset(req: Request, res: Response) {
    const generic = {
      success: true,
      message: "Se existir uma conta SentriX com este email, vai receber um código para definir uma nova palavra-passe.",
    };
    try {
      // Sem SMTP configurado a resposta é a mesma para todos os emails (não revela contas).
      const smtpConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
      if (!smtpConfigured && !this.emailService.hasTransportOverride()) {
        return res.status(503).json({ success: false, message: "O serviço de email não está disponível. Tente novamente mais tarde." });
      }
      const issued = await this.passwordResetService.issue(req.body?.email);
      if (!issued) return res.status(200).json(generic);
      try {
        await this.emailService.sendPasswordResetCode(issued.email, issued.name, issued.code);
      } catch (raw) {
        const err = raw instanceof SmtpDeliveryError ? raw : new SmtpDeliveryError("Erro desconhecido no envio.", true);
        if (!err.uncertain) await this.passwordResetService.discard(issued.userId);
        console.error("[password-reset] envio falhou userId=%d (%s)", issued.userId, err.originalCode ?? "?");
        return res.status(503).json({ success: false, message: "O serviço de email não está disponível. Tente novamente mais tarde." });
      }
      await writeAuditSafely({ action: "PASSWORD_RESET_REQUESTED", outcome: "CODE_SENT", userId: issued.userId });
      return res.status(200).json(generic);
    } catch (error) {
      if (error instanceof ValidationError) return res.status(400).json({ success: false, message: error.message });
      if (error instanceof TransientError) return res.status(503).json({ success: false, message: error.message });
      console.error("Erro no pedido de recuperação:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // POST /api/auth/password-reset/confirm
  async confirmPasswordReset(req: Request, res: Response) {
    try {
      const { email, code, newPassword } = req.body ?? {};
      const changed = await this.passwordResetService.confirm(email, code, newPassword);
      const { userId, sessionsRevoked } = changed;
      await writeAuditSafely({ action: "PASSWORD_RESET", outcome: "SUCCESS", userId, metadata: { sessionsRevoked } });
      // Avisa sempre o dono da conta. Uma falha aqui não desfaz a alteração (fica registada).
      try {
        const mail = buildPasswordChangedEmail(changed.name, new Date(), publicAppOrigin());
        await new OutboxService().enqueue(userId, null, changed.email, mail.subject, mail.html);
      } catch (mailError) {
        console.error("[password-reset] aviso de alteração não enviado userId=%d: %s", userId, mailError instanceof Error ? mailError.message : String(mailError));
      }
      return res.status(200).json({ success: true, message: "Palavra-passe alterada. Já pode iniciar sessão." });
    } catch (error) {
      if (error instanceof ValidationError) return res.status(400).json({ success: false, message: error.message });
      if (error instanceof PasswordResetUnavailableError || error instanceof TransientError) {
        return res.status(503).json({ success: false, message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      }
      console.error("Erro na recuperação de conta:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }

  // GET /api/auth/me  (requires authMiddleware)
  async me(req: Request, res: Response) {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return res.status(401).json({ success: false, message: "Utilizador não autenticado." });
      }

      const user = await this.userService.getUserById(userId);
      const safeUserData = safeUser(user as unknown as Record<string, unknown>);

      return res.status(200).json({
        success: true,
        user: safeUserData,
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        return res.status(401).json({ success: false, message: error.message });
      }
      console.error("Erro em /me:", error instanceof Error ? error.message : error);
      return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
    }
  }
}
