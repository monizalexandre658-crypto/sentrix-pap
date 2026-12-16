import type { AuthenticatedDevice } from "../middlewares/device-auth.middleware";

declare global {
  namespace Express {
    interface Request {
      user?: {
        userId: number;
        // Preenchido pelo authMiddleware a partir da base de dados (nunca do token).
        role?: "USER" | "INSTALLER" | "ADMIN";
        // Instalador com a palavra-passe gerada pela administração: só pode configurar a conta.
        setupRequired?: boolean;
        // Administrador sem dois fatores ativos: só pode ativá-los (ver requireMfaDone).
        mfaSetupRequired?: boolean;
      };
      device?: AuthenticatedDevice;
    }
  }
}

export {};