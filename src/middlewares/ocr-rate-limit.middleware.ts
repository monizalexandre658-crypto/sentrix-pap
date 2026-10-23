import { rateLimit } from "express-rate-limit";

export const ocrRateLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Demasiados pedidos de verificação. Tente novamente mais tarde.",
  },
});
