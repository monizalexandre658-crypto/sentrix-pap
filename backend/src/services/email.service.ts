import nodemailer from "nodemailer";
import { ValidationError } from "../errors/validation-error";
import { SmtpDeliveryError } from "../errors/smtp-delivery-error";

// Nodemailer error codes that mean the server rejected the envelope BEFORE the
// DATA phase — i.e., the message was never queued on the remote server.
// Rolling back the code is safe for these codes only.
//
// ECONNECTION  – TCP/TLS layer could not connect (pre-acceptance)
// EAUTH        – SMTP authentication rejected (pre-acceptance)
// EENVELOPE    – MAIL FROM or RCPT TO rejected (pre-acceptance)
//
// EMESSAGE / ETIMEDOUT / ECONNRESET / unknown → uncertain: the DATA stream may
// already have been accepted.  We keep the code and let it expire in 10 minutes.
const PRE_ACCEPTANCE_CODES = new Set(["ECONNECTION", "EAUTH", "EENVELOPE"]);

function classifySmtpError(raw: unknown): SmtpDeliveryError {
  const code = (raw as { code?: string })?.code ?? "";
  const preAcceptance = PRE_ACCEPTANCE_CODES.has(code);
  return new SmtpDeliveryError(
    preAcceptance
      ? `Servidor SMTP rejeitou a mensagem antes de a aceitar (${code || "sem código"}).`
      : `Resultado do envio incerto — o servidor pode ter aceite a mensagem (${code || "sem código"}).`,
    !preAcceptance,
    code || undefined,
  );
}

/** Anexo de um email (nodemailer): o PDF dos relatórios. */
export interface EmailAttachment { filename: string; contentType: string; content: Buffer }

// Minimal interface satisfied by nodemailer's Transporter AND by test mocks.
export interface SendMailTransport {
  sendMail(options: object): Promise<{ messageId?: string }>;
}

/**
 * Validates SMTP configuration at call-time. Throws ValidationError (HTTP 503
 * in controller) if required variables are absent. Never exposes values.
 * Called once per request — transporter is not cached so config changes apply
 * immediately without restart.
 *
 * Environment variables:
 *   SMTP_HOST                  – hostname of the SMTP server (required)
 *   SMTP_PORT                  – port, default 587
 *   SMTP_SECURE                – "true" for TLS on connect (port 465), default false
 *   SMTP_USER                  – SMTP authentication user (required)
 *   SMTP_PASS                  – SMTP authentication password (required, never logged)
 *   SMTP_FROM                  – envelope/header From address
 *   SMTP_SOCKET_TIMEOUT_MS     – socket inactivity timeout (ms), default 30 000
 *   SMTP_CONNECTION_TIMEOUT_MS – TCP connect timeout (ms), default 10 000
 *   SMTP_GREETING_TIMEOUT_MS   – EHLO/greeting timeout (ms), default 15 000
 */
function getTransporter(): SendMailTransport {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT ?? 587);
  const secure = process.env.SMTP_SECURE === "true";
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host || !user || !pass) {
    throw new ValidationError(
      "O serviço de email não está configurado. Contacte o administrador.",
    );
  }

  const socketTimeout = Number(process.env.SMTP_SOCKET_TIMEOUT_MS ?? 30_000);
  const connectionTimeout = Number(process.env.SMTP_CONNECTION_TIMEOUT_MS ?? 10_000);
  const greetingTimeout = Number(process.env.SMTP_GREETING_TIMEOUT_MS ?? 15_000);

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    socketTimeout,
    connectionTimeout,
    greetingTimeout,
    // TLS certificate validation must never be disabled in production.
    // Do not set tls: { rejectUnauthorized: false } here.
  });
}

/**
 * Validates SMTP configuration and attempts a VERIFY command to confirm
 * connectivity and authentication. Does NOT send any message.
 * Returns { ok: true } on success, { ok: false, reason: string } on failure.
 * Never exposes credentials in the returned reason string.
 */
export async function testSmtpConnection(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const transporter = getTransporter() as ReturnType<typeof nodemailer.createTransport>;
    await transporter.verify();
    return { ok: true };
  } catch (raw) {
    const err = raw as { code?: string; message?: string };
    const code = err.code ?? "UNKNOWN";
    // Return the error code but never the message (may contain credentials or hostnames).
    return { ok: false, reason: `SMTP connection failed (${code})` };
  }
}

const FROM = process.env.SMTP_FROM ?? "SentriX <noreply@sentrix.app>";

const HTML_WRAPPER = (body: string) => `
<!DOCTYPE html>
<html lang="pt">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>SentriX</title>
</head>
<body style="margin:0;padding:0;background:#0f1117;font-family:'Segoe UI',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0f1117;padding:40px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0"
             style="background:#1a1d27;border-radius:12px;overflow:hidden;max-width:560px;width:100%;">
        <tr>
          <td style="background:#151823;padding:28px 40px;border-bottom:1px solid #2a2d3e;">
            <span style="font-size:22px;font-weight:700;color:#4f9cf9;letter-spacing:1px;">SENTRIX</span>
            <span style="font-size:13px;color:#6b7280;margin-left:10px;">Segurança do veículo</span>
          </td>
        </tr>
        <tr>
          <td style="padding:36px 40px 40px;">
            ${body}
          </td>
        </tr>
        <tr>
          <td style="background:#151823;padding:20px 40px;border-top:1px solid #2a2d3e;
                     font-size:12px;color:#4b5563;text-align:center;">
            Este email foi gerado automaticamente. Não responda a esta mensagem.<br/>
            © ${new Date().getFullYear()} SentriX · Todos os direitos reservados
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

export class EmailService {
  // Injected by useTransport() in tests; null means "use real SMTP".
  private _mockTransport: SendMailTransport | null = null;

  /**
   * Send a pre-built HTML email. Returns the provider-assigned message ID
   * (from Nodemailer info.messageId, angle brackets stripped) so the caller
   * can store it in OutboxEmail.providerMessageId for webhook correlation.
   *
   * Brevo webhook field: `message-id` — matches this value after stripping `<>`.
   * NOTE: correspondence with Brevo's `message-id` has not yet been validated
   * with a real send. Mark as hypothesis until a real Brevo test is executed.
   */
  async sendRawHtml(to: string, subject: string, html: string, attachments: EmailAttachment[] = []): Promise<{ messageId: string }> {
    const transporter = this.resolveTransport();
    try {
      const info = await transporter.sendMail({
        from: FROM, to, subject, html,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      // Strip angle brackets: "<abc@relay>" → "abc@relay"
      const raw = info.messageId ?? "";
      const messageId = raw.replace(/^<|>$/g, "");
      return { messageId };
    } catch (raw) {
      throw classifySmtpError(raw);
    }
  }

  hasTransportOverride(): boolean {
    return this._mockTransport !== null;
  }

  /** For tests only — inject a deterministic mock transport. */
  useTransport(t: SendMailTransport): this {
    this._mockTransport = t;
    return this;
  }

  private resolveTransport(): SendMailTransport {
    if (this._mockTransport) return this._mockTransport;
    return getTransporter();
  }

  async sendVerificationCode(
    to: string,
    name: string,
    code: string,
    confirmUrl?: string,
  ): Promise<void> {
    const transporter = this.resolveTransport();

    const html = HTML_WRAPPER(`
      <p style="margin:0 0 8px;font-size:16px;color:#e5e7eb;">Olá, <strong>${escapeHtml(name)}</strong></p>
      <p style="margin:0 0 28px;font-size:14px;color:#9ca3af;line-height:1.6;">
        Recebemos um pedido de verificação da sua conta SentriX.<br/>
        ${confirmUrl
          ? "Toque no botão para confirmar o seu email. A aplicação continua sozinha."
          : "Introduza o código abaixo para confirmar o seu endereço de email."}
      </p>
      ${confirmUrl ? `<div style="text-align:center;margin:0 0 24px;">
        <a href="${escapeHtml(confirmUrl)}" style="display:inline-block;background:#1e6bff;color:#ffffff;text-decoration:none;
           font-size:16px;font-weight:700;border-radius:999px;padding:14px 34px;">Confirmar a conta</a>
      </div>
      <p style="margin:0 0 12px;font-size:13px;color:#9ca3af;text-align:center;">Ou escreva este código na aplicação:</p>` : ""}
      <div style="text-align:center;margin:0 0 28px;">
        <div style="display:inline-block;background:#0f1117;border:2px solid #4f9cf9;
                    border-radius:10px;padding:18px 40px;">
          <span style="font-size:36px;font-weight:700;letter-spacing:10px;color:#4f9cf9;
                       font-family:'Courier New',monospace;">${escapeHtml(code)}</span>
        </div>
      </div>
      <p style="margin:0 0 8px;font-size:13px;color:#6b7280;text-align:center;">
        Este código expira em <strong style="color:#9ca3af;">10 minutos</strong>.
      </p>
      <p style="margin:0;font-size:12px;color:#4b5563;text-align:center;">
        Se não solicitou este código, ignore este email. A sua conta permanece segura.
      </p>
    `);

    try {
      await transporter.sendMail({
        from: FROM,
        to,
        subject: "SentriX — Código de verificação",
        html,
      });
    } catch (raw) {
      throw classifySmtpError(raw);
    }
  }

  async sendPasswordResetCode(to: string, name: string, code: string): Promise<void> {
    const transporter = this.resolveTransport();

    const html = HTML_WRAPPER(`
      <p style="margin:0 0 8px;font-size:16px;color:#e5e7eb;">Olá, <strong>${escapeHtml(name)}</strong></p>
      <p style="margin:0 0 28px;font-size:14px;color:#9ca3af;line-height:1.6;">
        Recebemos um pedido para recuperar o acesso à sua conta SentriX.<br/>
        Introduza o código abaixo para definir uma nova palavra-passe.
      </p>
      <div style="text-align:center;margin:0 0 28px;">
        <div style="display:inline-block;background:#0f1117;border:2px solid #4f9cf9;
                    border-radius:10px;padding:18px 40px;">
          <span style="font-size:36px;font-weight:700;letter-spacing:10px;color:#4f9cf9;
                       font-family:'Courier New',monospace;">${escapeHtml(code)}</span>
        </div>
      </div>
      <p style="margin:0 0 8px;font-size:13px;color:#6b7280;text-align:center;">
        Este código expira em <strong style="color:#9ca3af;">15 minutos</strong>.
      </p>
      <p style="margin:0;font-size:12px;color:#4b5563;text-align:center;">
        Se não pediu para recuperar a conta, ignore este email: a sua palavra-passe não muda.
      </p>
    `);

    try {
      await transporter.sendMail({ from: FROM, to, subject: "SentriX — Recuperação de conta", html });
    } catch (raw) {
      throw classifySmtpError(raw);
    }
  }

  async sendAccountConfirmed(to: string, name: string): Promise<void> {
    const transporter = this.resolveTransport();

    const html = HTML_WRAPPER(`
      <p style="margin:0 0 8px;font-size:16px;color:#e5e7eb;">Olá, <strong>${escapeHtml(name)}</strong></p>
      <p style="margin:0 0 28px;font-size:14px;color:#9ca3af;line-height:1.6;">
        O seu endereço de email foi verificado com sucesso.
      </p>
      <div style="text-align:center;margin:0 0 28px;">
        <div style="display:inline-block;background:#0f1117;border:2px solid #22c55e;
                    border-radius:10px;padding:16px 32px;">
          <span style="font-size:20px;color:#22c55e;font-weight:600;">✓ Conta confirmada</span>
        </div>
      </div>
      <p style="margin:0;font-size:13px;color:#6b7280;text-align:center;">
        Pode agora definir o seu PIN e aceder à plataforma SentriX.
      </p>
    `);

    try {
      await transporter.sendMail({
        from: FROM,
        to,
        subject: "SentriX — Conta confirmada",
        html,
      });
    } catch (raw) {
      throw classifySmtpError(raw);
    }
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
