import type { AuthenticatedDevice } from "../middlewares/device-auth.middleware";

declare global {
  namespace Express {
    interface Request {
      user?: {
        userId: number;
      };
      device?: AuthenticatedDevice;
    }
  }
}

export {};