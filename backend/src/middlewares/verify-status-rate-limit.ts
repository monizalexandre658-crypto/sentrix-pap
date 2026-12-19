import { rateLimit } from "express-rate-limit";
import { redisNamespace } from "../lib/redis-namespace";
import { failClosed, redisStore } from "./redis-rate-limit";

// O ecrã pergunta de 4 em 4 segundos: 15 minutos são cerca de 225 pedidos.
export const verificationStatusRateLimit = failClosed(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 500,
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: false,
    store: redisStore(`${redisNamespace()}:auth_verify_status:`),
    message: { success: false, message: "Demasiados pedidos. Tente novamente mais tarde." },
  }),
  "auth_verify_status",
);
