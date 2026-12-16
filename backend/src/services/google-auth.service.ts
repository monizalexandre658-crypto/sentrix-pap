import { OAuth2Client, TokenPayload } from "google-auth-library";
import { ValidationError } from "../errors/validation-error";

// Lido em cada pedido (e não no arranque do módulo): assim a configuração vale mesmo que o
// módulo seja importado antes de o .env estar carregado, e os testes podem ligá-la e desligá-la.
// O Client ID é público (vai para o browser); não há segredo do Google no SentriX.
export function getGoogleClientId(): string | null {
  const id = process.env.GOOGLE_CLIENT_ID?.trim();
  return id ? id : null;
}

export class GoogleAuthService {
  private client: OAuth2Client;

  constructor() {
    // Client instantiation does not require credentials for token verification
    this.client = new OAuth2Client();
  }

  async verifyIdToken(idToken: string): Promise<TokenPayload> {
    const GOOGLE_CLIENT_ID = getGoogleClientId();
    if (!GOOGLE_CLIENT_ID) {
      throw new ValidationError(
        "A autenticação Google não está configurada. Contacte o administrador.",
      );
    }

    let ticket;
    try {
      ticket = await this.client.verifyIdToken({
        idToken,
        audience: GOOGLE_CLIENT_ID,
      });
    } catch {
      throw new ValidationError("Token Google inválido ou expirado.");
    }

    const payload = ticket.getPayload();

    if (!payload) {
      throw new ValidationError("Token Google inválido.");
    }

    // Explicit checks (google-auth-library already validates issuer, audience, expiry)
    const validIssuers = ["accounts.google.com", "https://accounts.google.com"];
    if (!validIssuers.includes(payload.iss)) {
      throw new ValidationError("Token Google: issuer inválido.");
    }

    if (payload.aud !== GOOGLE_CLIENT_ID) {
      throw new ValidationError("Token Google: audience inválido.");
    }

    if (!payload.email) {
      throw new ValidationError("Token Google não contém email.");
    }

    return payload;
  }
}
