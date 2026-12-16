/**
 * Thrown by EmailService when sendMail() fails.
 *
 * `uncertain = false` → server definitely rejected the message BEFORE accepting it
 *   (ECONNECTION, EAUTH, EENVELOPE).  The code slot may be safely rolled back.
 *
 * `uncertain = true`  → timeout, connection reset after DATA, or any other case
 *   where we cannot determine whether the server already queued the message.
 *   Rolling back the code in this case would leave the user with a delivered but
 *   unverifiable code.  The code must be kept until it expires naturally.
 */
export class SmtpDeliveryError extends Error {
  constructor(
    message: string,
    public readonly uncertain: boolean,
    public readonly originalCode?: string,
  ) {
    super(message);
    this.name = "SmtpDeliveryError";
  }
}
